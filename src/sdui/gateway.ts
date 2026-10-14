// src/sdui/gateway.ts — función pura del gateway SDUI (ADR-0182 §P1):
// dado un envelope + el perfil declarado del cliente, decide el modo de
// servicio y produce el payload del wire. Sin IO, sin red — el servidor
// que la use la envuelve; aquí vive la política.
//
// Reglas honestas del contrato:
// - live  (profile.sdui === SDUI_VERSION): el envelope (ya con los
//   fallbacks de plataforma aplicados) viaja tal cual; el cliente baja
//   el dialecto en `mountEnvelope`.
// - static (profile.ir === IR_VERSION sin sdui): el gateway baja a IR
//   plano — condicionales y exprs evaluados una vez con las signals
//   iniciales del envelope. Los `do`-blocks NO pueden servirse: las
//   closures materializadas no serializan y `HandlerDescriptor` no
//   lleva payload (IR estricto — campo aditivo exige ADR+bump). Un doc
//   con intents en modo static → rechazo `sdui.gateway.intents`, nunca
//   enviar interactividad muda. Eventos `{handler:"name"}` pasan —
//   resuelven en el registry del cliente como siempre.
// - ir < IR_VERSION → static + cadena de downlevelers (downlevel.ts):
//   el documento ya bajado a IR plano se transforma por escalones
//   (10→9: bake de herencia tipográfica + flex, ADR-0127). Escalón
//   ausente → rechazo — nunca un documento a medio bajar.
// - ir > IR_VERSION (futuro) → rechazo `sdui.gateway.version` — un
//   lector más nuevo que el wire es caso de upgrade del servidor, no
//   de downlevel.
// - `fallback` por nodo: el agente declara `fallback: RichNode`; el
//   gateway sustituye el sub-árbol cuando el type no tiene
//   materialización en la plataforma del perfil (ELEMENT_CATALOG `—`).

import {
    ELEMENT_CATALOG,
} from "../ir/catalog";
import {
    IR_VERSION, type CapabilityPlatform, type IRDocument,
    type IRNodeType,
} from "../ir/schema";
import { diagnostic, hasErrors, type Diagnostic } from "./diagnostics";
import { downlevelDocument } from "./downlevel";
import { hasDoBlocks, SDUI_VERSION, validateEnvelope } from "./envelope";
import type { SduiEnvelope } from "./envelope";
import { lowerDocument, type RichNode } from "./lower";
import type { IntentContext } from "./intents";
import type { SduiManifest } from "./manifest";
import { canonicalJson } from "./sign";
import { signal, type Signal } from "@elurjs/core/signals";

/** Perfil declarado del cliente — lo que el handshake publica:
 *  `versions()` del host da `ir`/`platform`/`sdui`; `manifest` es el
 *  digest (`manifestDigest`) de la superficie de módulos negociada —
 *  `profileFromRuntime` lo construye. */
export type SduiProfile = {
    platform: CapabilityPlatform;
    ir: number;
    /** Versión del dialecto que el cliente baja por sí mismo — ausente
     *  = cliente IR plano (solo `mountEnvelope` del gateway). */
    sdui?: number;
    /** Digest de la superficie de comandos del cliente (FNV-1a hex8).
     *  Si difiere del manifiesto de autorización del gateway, los
     *  intents pueden resolver contra comandos distintos en runtime. */
    manifest?: string;
};

/** Construye el perfil de handshake desde el descriptor del runtime
 *  (`versions()`). `platform` fuera de CAPABILITY_PLATFORMS no tiene
 *  columna en la matriz — no hay perfil servible (null + diagnóstico),
 *  nunca una plataforma inventada. `opts.manifest` = superficie ya
 *  construida del cliente (`manifestFromDefs` sobre los defs
 *  negociados) → su digest viaja en el perfil. */
export function profileFromRuntime(
    v: { platform: string; ir: number; sdui?: number },
    opts?: { manifest?: SduiManifest },
): { profile: SduiProfile | null; diagnostics: Diagnostic[] } {
    const platform = v.platform as CapabilityPlatform;
    if (platform !== "web" && platform !== "android" &&
        platform !== "linux") {
        return {
            profile: null,
            diagnostics: [diagnostic("sdui.profile.platform", "capability",
                "error",
                `plataforma "${v.platform}" sin columna en la matriz — ` +
                "no hay perfil servible",
                { actual: v.platform, expected: "web|android|linux" })],
        };
    }
    const profile: SduiProfile = { platform, ir: v.ir };
    if (v.sdui !== undefined) profile.sdui = v.sdui;
    if (opts?.manifest !== undefined) {
        profile.manifest = manifestDigest(opts.manifest);
    }
    return { profile, diagnostics: [] };
}

export type ServeResult =
    | { mode: "live"; envelope: SduiEnvelope; diagnostics: Diagnostic[] }
    | {
        mode: "static";
        document: IRDocument;
        handlers: Record<string, (e?: unknown) => void>;
        diagnostics: Diagnostic[];
    };

/** ¿type materializa en la plataforma? `—` = sin superficie (capability
 *  `no`/`approx` a prop-level lo reporta el validador, no sustituye). */
const available = (type: IRNodeType, p: CapabilityPlatform): boolean =>
    !(type in ELEMENT_CATALOG) ||
    !(typeof ELEMENT_CATALOG[type]?.[p] === "string" &&
        ELEMENT_CATALOG[type][p].startsWith("—"));

/** Aplica `fallback` en profundidad: si el type de un nodo no tiene
 *  materialización en `platform` y el nodo declara `fallback`, el
 *  sub-árbol entero se sustituye (y se re-evalúa — un fallback puede
 *  caer a su vez). Nodos sin fallback se devuelven tal cual: el
 *  validador produce el diagnóstico capability. */
export function applyPlatformFallbacks(
    node: RichNode,
    platform: CapabilityPlatform,
): RichNode {
    if (node === null || typeof node !== "object") return node;
    const n = { ...node } as RichNode;
    if (typeof n.type === "string" && !available(n.type, platform)) {
        if (n.fallback !== undefined) {
            return applyPlatformFallbacks(n.fallback as RichNode, platform);
        }
    }
    if (n.then !== undefined) {
        n.then = applyPlatformFallbacks(n.then, platform);
    }
    if (n.else !== undefined) {
        n.else = applyPlatformFallbacks(n.else, platform);
    }
    if (n.cases) {
        const cases: Record<string, RichNode> = {};
        for (const [k, c] of Object.entries(n.cases)) {
            cases[k] = applyPlatformFallbacks(c, platform);
        }
        n.cases = cases;
    }
    if (n.default !== undefined) {
        n.default = applyPlatformFallbacks(n.default, platform);
    }
    if (n.children) {
        n.children = n.children.map((c) =>
            applyPlatformFallbacks(c, platform));
    }
    return n;
}

/** Digest estable del manifiesto — FNV-1a sobre `canonicalJson`
 *  (mismo canon que la firma, sign.ts). DOM-free; viaja en el
 *  handshake para que el gateway verifique que su superficie coincide
 *  con la del cliente. */
export function manifestDigest(manifest: SduiManifest): string {
    const s = canonicalJson(manifest);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
}

/** Punto único de servicio: envelope + perfil → payload del wire.
 *  Nunca lanza por documento malformado; sí lanza `SduiError` por
 *  rechazo de negociación (versión, intents no servibles). */
export function serveEnvelope(
    env: SduiEnvelope,
    profile: SduiProfile,
    opts?: {
        manifest?: SduiManifest;
        intentsDeps?: Omit<IntentContext, "signals">;
        /** Exige `sig` bien formado — la verificación criptográfica la
         *  hace el llamador con `verifyEnvelopeSignature` antes (async). */
        requireSig?: boolean;
    },
): ServeResult {
    // Fallbacks de plataforma antes de validar: el doc servido ya trae
    // el sub-árbol sustituido — el cliente nunca ve el type sin
    // materialización.
    const served: SduiEnvelope = {
        ...env,
        doc: {
            ...env.doc,
            root: env.doc?.root === undefined
                ? undefined
                : applyPlatformFallbacks(env.doc.root, profile.platform),
        },
    };
    const vopts = {
        manifest: opts?.manifest,
        platform: profile.platform,
        requireSig: opts?.requireSig,
    };
    const { ok, diagnostics } = validateEnvelope(served, vopts);
    // Digest declarado vs manifiesto de autorización: superficies
    // distintas no son rechazo (el doc ya validó contra el manifiesto
    // del servidor) pero sí divergencia reportable — un intent puede
    // resolver contra un comando distinto/ausente en el cliente.
    if (opts?.manifest !== undefined && profile.manifest !== undefined &&
        profile.manifest !== manifestDigest(opts.manifest)) {
        diagnostics.push(diagnostic("sdui.gateway.manifest", "capability",
            "warn",
            `digest del perfil ${profile.manifest} ≠ manifiesto de ` +
            `autorización ${manifestDigest(opts.manifest)} — la ` +
            "superficie de comandos del cliente difiere",
            {
                profile: profile.platform, expected: manifestDigest(opts.manifest),
                actual: profile.manifest
            }));
    }
    if (!ok) {
        const err = new Error("[elur/sdui] gateway: envelope rechazado") as
            Error & { diagnostics: Diagnostic[] };
        err.diagnostics = diagnostics;
        throw err;
    }
    if (profile.sdui === SDUI_VERSION && profile.ir === IR_VERSION) {
        return { mode: "live", envelope: served, diagnostics };
    }
    // Live exige AMBAS versiones: el dialecto es del cliente, pero el
    // lowering emite IR vigente — un reconciler más viejo no lo monta.
    if (profile.ir > IR_VERSION) {
        const d = [diagnostic("sdui.gateway.version", "capability", "error",
            `perfil ir=${profile.ir} es FUTURO (vigente ${IR_VERSION}) — ` +
            "upgrade del servidor, no de downlevel",
            {
                profile: profile.platform, expected: String(IR_VERSION),
                actual: String(profile.ir)
            })];
        const err = new Error("[elur/sdui] gateway: perfil incompatible") as
            Error & { diagnostics: Diagnostic[] };
        err.diagnostics = [...diagnostics, ...d];
        throw err;
    }
    if (served.doc?.root && hasDoBlocks(served.doc.root)) {
        const d = [diagnostic("sdui.gateway.intents", "capability", "error",
            "do-blocks no serializan a IR plano — el perfil necesita " +
            `sdui=${SDUI_VERSION} o el documento debe usar ` +
            'events:{handler:"name"}',
            { profile: profile.platform })];
        const err = new Error("[elur/sdui] gateway: intents no servibles") as
            Error & { diagnostics: Diagnostic[] };
        err.diagnostics = [...diagnostics, ...d];
        throw err;
    }
    const signals: Record<string, Signal<unknown>> = {};
    for (const [k, v] of Object.entries(served.signals ?? {})) {
        signals[k] = signal(v);
    }
    const lowered = lowerDocument(
        served.doc as { root?: RichNode },
        {
            signals,
            intents: { ...opts?.intentsDeps, signals },
            mode: "static",
        },
    );
    if (hasErrors(lowered.diagnostics)) {
        const err = new Error("[elur/sdui] gateway: lowering rechazado") as
            Error & { diagnostics: Diagnostic[] };
        err.diagnostics = [...diagnostics, ...lowered.diagnostics];
        throw err;
    }
    const down = downlevelDocument(lowered.document, profile.ir);
    diagnostics.push(...down.diagnostics);
    if (down.document === null) {
        const err = new Error("[elur/sdui] gateway: downlevel rechazado") as
            Error & { diagnostics: Diagnostic[] };
        err.diagnostics = diagnostics;
        throw err;
    }
    return {
        mode: "static",
        document: down.document,
        handlers: lowered.handlers,
        diagnostics,
    };
}
