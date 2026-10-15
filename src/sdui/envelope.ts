// src/sdui/envelope.ts — envelope SDUI versionado: validación estática
// y materialización para montar por el pipeline estándar.
// ADR-0182 — `sdui` es la versión del dialecto (independiente de
// IR_VERSION: el lowering emite siempre al IR vigente). El rechazo
// estricto se conserva: `sdui` distinto o documento con errores de
// esquema → throw antes de tocar el reconciler.

import { signal, type Signal } from "@elurjs/core/signals";
import { ELEMENT_CATALOG } from "../ir/catalog";
import {
    PROPS_CAPABILITY, type CapabilityPlatform, type HandlerDescriptor,
    type IRDocument,
} from "../ir/schema";
import { diagnostic, hasErrors, type Diagnostic } from "./diagnostics";
import { collectRefs, validateExpr, type Expr } from "./expr";
import type { IntentContext } from "./intents";
import { lowerDocument, type LoweredDoc, type RichNode } from "./lower";
import { checkIntentManifest, type SduiManifest } from "./manifest";
import { checkSigShape, type SduiSig } from "./sign";

export const SDUI_VERSION = 1;

/** Envelope del dialecto — contexto del documento fuera del IR
 *  (schema.ts: «capabilities vive en el envelope SDUI/transporte»). */
export type SduiEnvelope = {
    sdui: number;                                   // == SDUI_VERSION
    doc: {
        root?: RichNode;
        /** Descriptores adicionales — nunca `kind:"js"` remoto
         *  (ADR-0037: las funciones no serializan). */
        handlers?: Record<string, HandlerDescriptor>;
    };
    /** Signals iniciales del documento — materializadas al montar. */
    signals?: Record<string, unknown>;
    /** Vocabulario que el documento requiere (nodos, intents). */
    requires?: { nodes?: string[]; intents?: string[] };
    profile?: string;
    /** Validador opaco del documento (etiqueta del servidor): el
     *  cliente lo devuelve en `POST /serve {etag}`; el gateway
     *  responde 304 cuando coincide — la copia cacheada sigue
     *  vigente. La firma cubre el campo: un etag firmado no puede
     *  revivir una copia manipulada. */
    etag?: string;
    /** Frescura en SEGUNDOS desde el fetch del cliente
     *  (`envelopeFresh`): dentro de la ventana la copia sirve sin red;
     *  vencida/ausente/0 → revalidar (con `etag` si lo hay). Un
     *  restore jamás monta una copia vencida sin revalidar. */
    ttl?: number;
    sig?: SduiSig;                     // firma ed25519 (sign.ts §seguridad)
};

export type MountedSdui = {
    document: IRDocument;
    signals: Record<string, Signal<unknown>>;
    handlers: Record<string, (e?: unknown) => void>;
    diagnostics: Diagnostic[];
};

// refs locales disponibles dentro de `do`-blocks (ADR-0182).
const LOCAL_REFS = new Set(["result", "event"]);

/** Opciones del validador — `manifest` autoriza intents (P3a),
 *  `platform` aplica la matriz `PROPS_CAPABILITY`/`ELEMENT_CATALOG`
 *  (la función de perfil que usará el gateway). */
export type ValidateOpts = {
    manifest?: SduiManifest;
    platform?: CapabilityPlatform;
    /** El perfil/política exige `sig` bien formado — la verificación
     *  criptográfica es paso async aparte (`verifyEnvelopeSignature`). */
    requireSig?: boolean;
};

function walkRich(
    n: unknown,
    path: string,
    diags: Diagnostic[],
    declared: Set<string>,
    opts?: ValidateOpts,
): void {
    if (n === null || typeof n !== "object") {
        diags.push(diagnostic("sdui.node.shape", "schema", "error",
            `nodo inválido en ${path}`));
        return;
    }
    const node = n as RichNode;
    const nodeId = typeof node.id === "string" ? node.id : undefined;
    const isWhen = node.when !== undefined || node.then !== undefined;
    const isSwitch = node.switch !== undefined || node.cases !== undefined;

    if (isWhen && isSwitch) {
        diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
            "wrappers `when` y `switch` son excluyentes", { nodeId }));
    }
    if ((isWhen || isSwitch) && node.type !== undefined) {
        diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
            "un wrapper no puede llevar `type`", { nodeId }));
    }
    if (!isWhen && !isSwitch && typeof node.type !== "string") {
        diags.push(diagnostic("sdui.node.type", "schema", "error",
            "nodo sin `type` ni wrapper", { nodeId }));
    } else if (typeof node.type === "string" &&
        !(node.type in ELEMENT_CATALOG)) {
        diags.push(diagnostic("sdui.node.catalog", "capability", "error",
            `type "${node.type}" fuera de ELEMENT_CATALOG`, { nodeId }));
    } else if (opts?.platform && typeof node.type === "string") {
        const mat = ELEMENT_CATALOG[node.type]?.[opts.platform];
        if (typeof mat === "string" && mat.startsWith("—")) {
            diags.push(diagnostic("sdui.node.platform", "capability",
                "error", `type "${node.type}" sin materialización en ` +
            `${opts.platform}`,
                { nodeId, profile: opts.platform, actual: mat }));
        }
    }
    if (opts?.platform && node.props) {
        for (const k of Object.keys(node.props)) {
            const entry = PROPS_CAPABILITY[k];
            if (!entry) continue;
            const lvl = entry[opts.platform];
            if (lvl === "no") {
                diags.push(diagnostic("sdui.prop.platform", "capability",
                    "error", `prop "${k}" no soportada en ${opts.platform}`,
                    {
                        nodeId, profile: opts.platform,
                        hint: entry.note
                    }));
            } else if (lvl === "approx") {
                diags.push(diagnostic("sdui.prop.platform", "capability",
                    "warn", `prop "${k}" aproximada en ${opts.platform}`,
                    {
                        nodeId, profile: opts.platform,
                        hint: entry.divergence
                            ? `${entry.divergence.class} — ${entry.divergence.adr}`
                            : entry.note
                    }));
            }
        }
    }

    const checkExpr = (e: unknown, where: string): void => {
        diags.push(...validateExpr(e, nodeId));
        for (const ref of collectRefs(e)) {
            if (!declared.has(ref) && !LOCAL_REFS.has(ref)) {
                diags.push(diagnostic("sdui.ref.undeclared", "schema",
                    "error", `ref no declarada en signals: ${ref}`,
                    { nodeId, hint: `declara "${ref}" en envelope.signals` }));
            }
        }
    };

    if (isWhen) {
        checkExpr(node.when, "when");
        walkRich(node.then, path + "/then", diags, declared, opts);
        if (node.else !== undefined) {
            walkRich(node.else, path + "/else", diags, declared, opts);
        }
        return;
    }
    if (isSwitch) {
        checkExpr(node.switch, "switch");
        for (const [k, c] of Object.entries(node.cases ?? {})) {
            walkRich(c, `${path}/case:${k}`, diags, declared, opts);
        }
        if (node.default !== undefined) {
            walkRich(node.default, path + "/default", diags, declared, opts);
        }
        return;
    }
    if (typeof node.text === "object" && node.text !== null &&
        "expr" in node.text) {
        checkExpr((node.text as { expr: Expr }).expr, "text");
    }
    for (const map of [node.props, node.style]) {
        if (!map) continue;
        for (const [k, v] of Object.entries(map)) {
            if (v !== null && typeof v === "object" && "expr" in
                (v as object)) {
                checkExpr((v as { expr: Expr }).expr, k);
            }
        }
    }
    if (node.events) {
        for (const [ev, spec] of Object.entries(node.events)) {
            if (spec && typeof spec === "object" && "do" in spec) {
                const list = (spec as { do: unknown }).do;
                if (!Array.isArray(list)) {
                    diags.push(diagnostic("sdui.event.do", "schema",
                        "error", `evento ${ev}: "do" exige array`,
                        { nodeId }));
                    continue;
                }
                for (const it of list) {
                    validateIntent(it, diags, declared, nodeId, opts?.manifest);
                }
            } else if (!(spec && typeof spec === "object" &&
                "handler" in spec)) {
                diags.push(diagnostic("sdui.event.shape", "schema",
                    "error", `evento ${ev} inválido`, { nodeId }));
            }
        }
    }
    const list = node.list;
    if (list !== null && typeof list === "object") {
        const li = list as {
            items?: unknown; fields?: unknown; renderItem?: unknown;
        };
        if (li.items !== null && typeof li.items === "object" &&
            "expr" in li.items) {
            checkExpr((li.items as { expr: Expr }).expr, "list.items");
        }
        if (li.fields !== undefined &&
            !(Array.isArray(li.fields) &&
                li.fields.every((f) => typeof f === "string"))) {
            diags.push(diagnostic("sdui.list.fields", "schema", "error",
                "`list.fields` exige array de strings", { nodeId }));
        }
        const fields = new Set<string>(
            Array.isArray(li.fields)
                ? (li.fields as unknown[]).filter(
                    (f): f is string => typeof f === "string")
                : []);
        if (li.renderItem !== null && typeof li.renderItem === "object") {
            // Las refs del template resuelven contra los campos
            // declarados — sin `fields`, un {ref} de fila cae en
            // sdui.ref.undeclared (declararlos es la forma honesta).
            walkRich(li.renderItem as RichNode, `${path}/row`, diags,
                new Set([...declared, ...fields]), opts);
        } else if (typeof li.renderItem !== "string") {
            diags.push(diagnostic("sdui.list.renderItem", "schema",
                "error", "list sin `renderItem` — template o id de " +
            "factory requerido", { nodeId }));
        }
    }
    if (node.fallback !== undefined) {
        walkRich(node.fallback, `${path}/fallback`, diags, declared, opts);
    }
    node.children?.forEach((c, i) =>
        walkRich(c, `${path}/c${i}`, diags, declared, opts));
}

function validateIntent(
    it: unknown,
    diags: Diagnostic[],
    declared: Set<string>,
    nodeId?: string,
    manifest?: SduiManifest,
): void {
    if (it === null || typeof it !== "object") {
        diags.push(diagnostic("sdui.intent.shape", "schema", "error",
            "intent mal formado", { nodeId }));
        return;
    }
    const o = it as Record<string, unknown>;
    if (manifest) checkIntentManifest(o, manifest, diags, nodeId);
    if ("module" in o) {
        const t = o.module;
        if (typeof t !== "string" || t.lastIndexOf(".") < 1 ||
            t.lastIndexOf(".") === t.length - 1) {
            diags.push(diagnostic("sdui.intent.module", "schema", "error",
                "module intent sin forma `mod.cmd`", { nodeId }));
        }
    } else if ("set" in o) {
        if (typeof o.set !== "string") {
            diags.push(diagnostic("sdui.intent.set", "schema", "error",
                "`set` exige nombre de signal", { nodeId }));
        } else if (!declared.has(o.set)) {
            diags.push(diagnostic("sdui.intent.set", "schema", "error",
                `set sobre signal no declarada: ${o.set}`,
                { nodeId, hint: `declara "${o.set}" en envelope.signals` }));
        }
    } else if ("emit" in o) {
        if (typeof o.emit !== "string") {
            diags.push(diagnostic("sdui.intent.emit", "schema", "error",
                "`emit` exige nombre de acción", { nodeId }));
        }
    } else if ("nav" in o) {
        const t = o.nav;
        const ok = typeof t === "string" ||
            (t !== null && typeof t === "object" &&
                typeof (t as { path?: unknown }).path === "string");
        if (!ok) {
            diags.push(diagnostic("sdui.intent.nav", "schema", "error",
                "`nav` exige path o {path, params?}", { nodeId }));
        }
    } else {
        diags.push(diagnostic("sdui.intent.unknown", "schema", "warn",
            `intent sin tipo conocido`, { nodeId }));
    }
    // Exprs dentro de args
    const args = (o as { args?: unknown }).args;
    if (args && typeof args === "object") {
        for (const v of Object.values(args)) {
            diags.push(...validateExpr(v, nodeId));
            for (const ref of collectRefs(v)) {
                if (!declared.has(ref) && !LOCAL_REFS.has(ref)) {
                    diags.push(diagnostic("sdui.ref.undeclared", "schema",
                        "error", `ref no declarada: ${ref}`, { nodeId }));
                }
            }
        }
    }
}

/** ¿El árbol usa `do`-blocks? Recorrido estructural — un `includes`
 *  sobre el JSON daría falsos positivos con textos que contengan
 *  `"do"`. Compartido con el gateway (rechazo de intents en static). */
export function hasDoBlocks(n: unknown): boolean {
    if (n === null || typeof n !== "object") return false;
    const node = n as RichNode;
    for (const spec of Object.values(node.events ?? {})) {
        if (spec && typeof spec === "object" && "do" in spec) return true;
    }
    if (node.then && hasDoBlocks(node.then)) return true;
    if (node.else && hasDoBlocks(node.else)) return true;
    for (const c of Object.values(node.cases ?? {})) {
        if (hasDoBlocks(c)) return true;
    }
    if (node.default && hasDoBlocks(node.default)) return true;
    const rt = (node.list as { renderItem?: unknown } | undefined)
        ?.renderItem;
    if (rt && typeof rt === "object" && hasDoBlocks(rt)) return true;
    return (node.children ?? []).some(hasDoBlocks);
}

/** Validación estática — nunca lanza; un documento remoto malformado
 *  produce diagnósticos, no un throw tardío. `opts.manifest` autoriza
 *  intents (sin manifiesto se reporta `sdui.manifest.absent` como info
 *  cuando el documento usa `do`-blocks); `opts.platform` aplica la
 *  matriz de capabilities del perfil declarado. */
export function validateEnvelope(
    env: unknown,
    opts?: ValidateOpts,
): { ok: boolean; diagnostics: Diagnostic[] } {
    const diags: Diagnostic[] = [];
    const e = env as SduiEnvelope | null | undefined;
    if (e === null || typeof e !== "object") {
        diags.push(diagnostic("sdui.envelope.shape", "schema", "error",
            "envelope no es objeto"));
        return { ok: false, diagnostics: diags };
    }
    if (e.sdui !== SDUI_VERSION) {
        diags.push(diagnostic("sdui.version", "schema", "error",
            `sdui=${String(e.sdui)} no soportada`,
            { expected: String(SDUI_VERSION), actual: String(e.sdui) }));
    }
    diags.push(...checkSigShape(e, opts?.requireSig ?? false));
    const declared = new Set(Object.keys(e.signals ?? {}));
    for (const name of declared) {
        if (name.startsWith("__sdui_") || LOCAL_REFS.has(name)) {
            diags.push(diagnostic("sdui.signals.reserved", "schema",
                "error", `nombre de signal reservado: ${name}`));
        }
    }
    const h = e.doc?.handlers ?? {};
    for (const [name, hd] of Object.entries(h)) {
        if (hd && typeof hd === "object" && hd.kind === "js") {
            diags.push(diagnostic("sdui.handlers.js", "schema", "error",
                `handler ${name} declara kind:"js" — las funciones no ` +
                "serializan (ADR-0037); usa intents `do` o `command`"));
        }
    }
    if (e.doc?.root === undefined) {
        diags.push(diagnostic("sdui.doc.root", "schema", "error",
            "doc.root ausente"));
    } else {
        if (hasDoBlocks(e.doc.root) && !opts?.manifest) {
            diags.push(diagnostic("sdui.manifest.absent", "intent-auth",
                "info",
                "do-blocks sin manifiesto — intents no verificados",
                {
                    hint: "provee SduiManifest (manifestFromDefs + " +
                        "acciones/rutas de la app)"
                }));
        }
        walkRich(e.doc.root, "/root", diags, declared, opts);
    }
    return { ok: !hasErrors(diags), diagnostics: diags };
}

export type SduiError = Error & { diagnostics: Diagnostic[] };
function fail(msg: string, diagnostics: Diagnostic[]): never {
    const err = new Error(msg) as SduiError;
    err.diagnostics = diagnostics;
    throw err;
}

/** Materializa el envelope: valida, crea signals, baja el dialecto a
 *  `IRDocument` vigente y materializa los handlers `do`. El resultado
 *  alimenta `createReconciler` por el pipeline de siempre. Rechazo
 *  estricto: versión distinta o errores → `SduiError` con diagnósticos.
 *  `opts.mode:"static"` es el camino del gateway — evalúa condicionales
 *  y exprs una vez con las signals iniciales (IR plano, sin derivadas). */
export function mountEnvelope(
    env: SduiEnvelope,
    deps: Omit<IntentContext, "signals">,
    opts?: ValidateOpts & { mode?: "live" | "static" },
): MountedSdui {
    const { ok, diagnostics } = validateEnvelope(env, opts);
    if (!ok) {
        fail("[elur/sdui] envelope rechazado", diagnostics);
    }
    const signals: Record<string, Signal<unknown>> = {};
    for (const [k, v] of Object.entries(env.signals ?? {})) {
        signals[k] = signal(v);
    }
    const intents: IntentContext = { ...deps, signals };
    const lowered = lowerDocument(
        env.doc as { root?: RichNode; handlers?: Record<string, HandlerDescriptor> },
        { signals, intents, mode: opts?.mode },
    );
    if (hasErrors(lowered.diagnostics)) {
        fail("[elur/sdui] documento rechazado en lowering",
            [...diagnostics, ...lowered.diagnostics]);
    }
    return {
        document: lowered.document,
        signals,
        handlers: lowered.handlers,
        diagnostics: [...diagnostics, ...lowered.diagnostics],
    };
}
