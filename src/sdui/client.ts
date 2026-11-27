// src/sdui/client.ts — cliente SDUI DOM-free (ADR-0184 §consumidor):
// el ciclo completo fetch → negociación → materialización. El transporte
// es inyectable — en hosts embebidos es `httpTransport` sobre el módulo
// "http" (httpModule.ts); en web es fetch.
//
// CONTRATO del wire (gateway `POST {url}/serve`):
//   request  { doc: "<id>", profile: SduiProfile, etag? } — el
//            documento lo posee el servidor; el cliente declara su
//            perfil y, si tiene copia cacheada, su `etag` (validador
//            condicional — el tag lo emite el envelope, no el cliente).
//   200      { mode:"live", envelope } | { mode:"static", document }
//            + diagnostics. live = el cliente baja el dialecto
//            (mountEnvelope); static = IR plano ya bajado/downleveleado
//            por el gateway — los events `{handler:"name"}` resuelven
//            en el registry del cliente (los handlers materializados no
//            serializan, por eso static nunca lleva do-blocks).
//   304      cuerpo vacío — el etag enviado sigue vigente: el cliente
//            reutiliza su copia (la cache la posee el consumidor; el
//            cliente nunca adivina el payload).
//   400/409  { diagnostics } — política o negociación rechazada; el
//            cliente propaga los diagnósticos en el error, nunca monta
//            un documento rechazado en silencio.
//
// Caché: `envelope.etag` es el validador opaco; `envelope.ttl` son los
// segundos de frescura desde el fetch — `envelopeFresh` decide si la
// copia sirve sin red. ttl ausente/0 → revalidar siempre (etag si lo
// hay). Restore: un envelope vencido NUNCA se monta sin revalidar
// (SDUI.md §ciclo-de-vida 6).
//
// Firma: si el envelope live lleva `sig` y el llamador pasa `verify`
// (p.ej. `moduleVerifier`/`verifyEnvelopeViaModule`), se verifica ANTES
// de materializar; `requireSig` además exige su presencia. Un envelope
// rechazado produce error con diagnósticos — igual que mountEnvelope.

import type { Diagnostic } from "./diagnostics";
import { diagnostic, hasErrors } from "./diagnostics";
import type { IRDocument } from "../ir/schema";
import {
    mountEnvelope, validateEnvelope,
} from "./envelope";
import type { MountedSdui, SduiEnvelope, ValidateOpts } from "./envelope";
import type { SduiProfile } from "./gateway";
import type { IntentContext } from "./intents";
import {
    A2UI_WIRE_VERSION, verifyA2uiSignature, verifyEnvelopeSignature,
} from "./sign";
import type { SignedA2uiFrame, VerifyFn } from "./sign";
import type { SignerGrants } from "./envelope";
import type { SeqStore } from "./seqStore";
import type { HttpRequest, HttpResponse } from "./httpModule";

/** ADR-0185 — política de seguridad del CLIENTE (vive fuera del wire —
 *  ningún campo del envelope puede elevar sus propios permisos). */
export type SduiPolicy = {
    /** Exige firma — rechaza también `mode:"static"` (el documento
     *  plano del gateway no viaja firmado: exigir sig cierra el
     *  downgrade a static como vector de stripping). */
    requireSig?: boolean;
    /** Keyring del cliente: `Record<kid, pubkey>` (rotación por kid;
     *  revocar = borrar la entrada) o lista de pubkeys pineadas. */
    trustedSigners?: Record<string, string> | string[];
    /** Anti-rollback: último `seq` aceptado del doc — el envelope debe
     *  superarlo. Definido ⇒ el doc DEBE traer `seq` firmado. */
    lastSeq?: number;
    /** ADR-0188 — anti-rollback durable: piso de `seq` por firmante en
     *  almacenamiento persistente (`kvSeqStore` sobre el módulo kv).
     *  El piso efectivo es `max(lastSeq, seqs.read(kid))` — cubre el
     *  cold start donde `lastSeq` vuelve a su constante. La escritura
     *  se awaita antes de aceptar; solo se escribe con firma
     *  verificada (un doc sin firmar nunca eleva el piso). */
    seqs?: SeqStore;
    /** Reloj inyectable (ms epoch) para `notAfter` — default now. */
    nowMs?: number;
    /** Mínimo privilegio por firmante — key `kid` (o la `key` cuando el
     *  sobre no declara kid); sin entrada para el firmante →
     *  `sdui.grant.scope` (la política existe pero el firmante no tiene
     *  concesión). */
    grants?: Record<string, SignerGrants>;
};

/** Transporte inyectable del cliente — httpTransport(módulo) en nativo,
 *  wrapper de fetch en web. */
export type SduiTransport = (req: HttpRequest) => Promise<HttpResponse>;

/** Resultado del wire ya verificado (firma incluida si se pidió).
 *  `notModified` = el etag enviado sigue vigente — el llamador monta su
 *  copia cacheada (el cliente no guarda payloads; la cache es del
 *  consumidor). */
export type ServedResult =
    | { mode: "live"; envelope: SduiEnvelope; diagnostics: Diagnostic[] }
    | { mode: "static"; document: IRDocument; diagnostics: Diagnostic[] }
    | { mode: "notModified"; diagnostics: Diagnostic[] };

/** Frescura de una copia cacheada: `fetchedAtMs` es el instante del
 *  fetch que la trajo (reloj del consumidor). `ttl` del envelope son
 *  segundos desde ese instante; ausente o ≤0 → nunca fresca — el
 *  siguiente acceso revalida (con `etag` si el envelope lo trae). */
export function envelopeFresh(
    env: SduiEnvelope,
    fetchedAtMs: number,
    nowMs: number,
): boolean {
    const ttl = env.ttl;
    if (typeof ttl !== "number" || !isFinite(ttl) || ttl <= 0) {
        return false;
    }
    return nowMs - fetchedAtMs < ttl * 1000;
}

export class SduiClientError extends Error {
    diagnostics: Diagnostic[];
    constructor(msg: string, diagnostics: Diagnostic[]) {
        super(msg);
        this.diagnostics = diagnostics;
    }
}

function isEnvelope(v: unknown): v is SduiEnvelope {
    return typeof v === "object" && v !== null &&
        typeof (v as SduiEnvelope).sdui === "number" &&
        typeof (v as SduiEnvelope).doc === "object";
}

function isIRDocument(v: unknown): v is IRDocument {
    return typeof v === "object" && v !== null &&
        typeof (v as IRDocument).irVersion === "number" &&
        typeof (v as IRDocument).root === "object";
}

/** `POST {url}/serve {doc,profile}` contra el gateway — parsea la
 *  respuesta y, en modo live con `verify` presente, verifica la firma
 *  antes de devolver el envelope. Rechazos HTTP/no-JSON →
 *  SduiClientError con diagnósticos tipados (sdui.client.*). */
export async function fetchServed(opts: {
    url: string;
    doc: string;
    profile: SduiProfile;
    transport: SduiTransport;
    /** Validador de la copia cacheada — el `etag` del último envelope
     *  recibido. El gateway responde 304 si sigue vigente. */
    etag?: string;
    /** Verificación de firma del envelope live (fail-closed si el doc la
     *  exige vía `requireSig` — un mal transporte nunca salta la firma). */
    verify?: VerifyFn;
    requireSig?: boolean;
    /** ADR-0185 — política completa del cliente; los flags planos de
     *  arriba quedan como alias (`policy` gana si ambos). */
    policy?: SduiPolicy;
}): Promise<ServedResult> {
    let res: HttpResponse;
    try {
        res = await opts.transport({
            method: "POST",
            url: opts.url.replace(/\/+$/, "") + "/serve",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                doc: opts.doc,
                profile: opts.profile,
                ...(opts.etag ? { etag: opts.etag } : {}),
            }),
        });
    } catch (e) {
        throw new SduiClientError(
            "[elur/sdui] client: transporte fallido — " +
            (e instanceof Error ? e.message : String(e)),
            [diagnostic("sdui.client.transport", "capability", "error",
                "la petición no llegó al gateway",
                { actual: e instanceof Error ? e.message : String(e) })]);
    }
    // 304 corta antes del parse — cuerpo vacío por contrato.
    if (res.status === 304) {
        return { mode: "notModified", diagnostics: [] };
    }
    let body: unknown;
    try {
        body = JSON.parse(res.body);
    } catch {
        throw new SduiClientError(
            `[elur/sdui] client: respuesta no-JSON (status ${res.status})`,
            [diagnostic("sdui.client.body", "schema", "error",
                `status ${res.status} sin JSON parseable`)]);
    }
    const diags = ((body as { diagnostics?: Diagnostic[] }).diagnostics ??
        []) as Diagnostic[];
    if (res.status !== 200) {
        throw new SduiClientError(
            `[elur/sdui] client: gateway rechazó (status ${res.status})`,
            diags.length
                ? diags
                : [diagnostic("sdui.client.status", "schema", "error",
                    `status ${res.status} sin diagnósticos`)]);
    }
    const b = body as {
        mode?: string;
        envelope?: unknown;
        document?: unknown;
    };
    const policy = opts.policy;
    const requireSig = policy?.requireSig ?? opts.requireSig ?? false;
    const nowMs = policy?.nowMs ?? Date.now();
    if (b.mode === "live" && isEnvelope(b.envelope)) {
        const envelope = b.envelope;
        if (requireSig && !envelope.sig) {
            throw new SduiClientError(
                "[elur/sdui] client: firma ausente exigida",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "la política exige sig y el envelope no la trae")]);
        }
        if (envelope.sig) {
            if (!opts.verify) {
                throw new SduiClientError(
                    "[elur/sdui] client: envelope firmado sin VerifyFn",
                    [diagnostic("sdui.sig.unavailable", "intent-auth",
                        "error",
                        "el documento viene firmado y no hay VerifyFn " +
                        "inyectado — una firma no verificable no es un " +
                        "pase")]);
            }
            const v = await verifyEnvelopeSignature(
                envelope, opts.verify, policy?.trustedSigners);
            if (!v.ok) {
                throw new SduiClientError(
                    "[elur/sdui] client: firma rechazada", v.diagnostics);
            }
        } else if (policy?.trustedSigners) {
            throw new SduiClientError(
                "[elur/sdui] client: keyring declarado con envelope " +
                "sin firma",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "trustedSigners exige envelope firmado — firma " +
                    "stripped en el camino")]);
        }
        // ADR-0185 §anti-replay — caducidad firmada y monotonía: el
        // chequeo es posterior a la firma (los campos viajan cubiertos).
        if (typeof envelope.notAfter === "number" &&
            nowMs > envelope.notAfter) {
            throw new SduiClientError(
                "[elur/sdui] client: envelope caducado",
                [diagnostic("sdui.env.expired", "intent-auth", "error",
                    `notAfter ${envelope.notAfter} < ahora — doc firmado ` +
                    "fuera de ventana")]);
        }
        if (policy?.lastSeq !== undefined || policy?.seqs) {
            if (typeof envelope.seq !== "number") {
                throw new SduiClientError(
                    "[elur/sdui] client: política seq sin campo",
                    [diagnostic("sdui.env.seq", "intent-auth", "error",
                        "anti-rollback activo y el envelope no declara " +
                        "seq — sin monotonía no hay anti-rollback")]);
            }
            const who = envelope.sig?.kid ?? envelope.sig?.key ?? "";
            const stored = policy?.seqs
                ? await policy.seqs.read(who)
                : null;
            const floor = Math.max(policy?.lastSeq ?? -1, stored ?? -1);
            if (envelope.seq <= floor) {
                throw new SduiClientError(
                    "[elur/sdui] client: rollback rechazado",
                    [diagnostic("sdui.env.rollback", "intent-auth",
                        "error",
                        `seq ${envelope.seq} <= último aceptado ` +
                        `${floor} — envelope viejo reenviado`,
                        { expected: `> ${floor}` })]);
            }
            // ADR-0188 — el piso se persiste ANTES de aceptar y solo
            // con firma verificada: un doc sin firmar no puede elevar
            // el piso (DoS propio). Fallo de escritura → rechazo:
            // aceptar sin persistir reabre la ventana en el cold start.
            if (envelope.sig && policy?.seqs) {
                try {
                    await policy.seqs.write(who, envelope.seq);
                } catch (e) {
                    throw new SduiClientError(
                        "[elur/sdui] client: piso seq no persistido",
                        [diagnostic("sdui.env.seq.persist", "intent-auth",
                            "error",
                            "el store rechazó la escritura — aceptar " +
                            "sin persistir reabre el rollback",
                            {
                                actual: e instanceof Error
                                    ? e.message : String(e)
                            })]);
                }
            }
        }
        return { mode: "live", envelope, diagnostics: diags };
    }
    if (b.mode === "static" && isIRDocument(b.document)) {
        if (requireSig || policy?.trustedSigners ||
            policy?.lastSeq !== undefined || policy?.seqs) {
            throw new SduiClientError(
                "[elur/sdui] client: static bajo política de firma",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "mode:static no transporta firma verificable — la " +
                    "política la exige (downgrade rechazado)")]);
        }
        return { mode: "static", document: b.document, diagnostics: diags };
    }
    throw new SduiClientError(
        "[elur/sdui] client: payload 200 sin forma de servicio",
        [diagnostic("sdui.client.shape", "schema", "error",
            "ni mode:live con envelope ni mode:static con document")]);
}

/** Materializa el resultado del servicio: `live` baja el dialecto con
 *  mountEnvelope (intents vivos, signals materializadas); `static`
 *  devuelve el IRDocument ya plano — los handlers son los del caller
 *  (registry de la app), porque los materializados no viajan por wire. */
export function materializeServed(
    res: ServedResult,
    deps?: Omit<IntentContext, "signals">,
    opts?: ValidateOpts,
    policy?: SduiPolicy,
): MountedSdui {
    if (res.mode === "notModified") {
        throw new SduiClientError(
            "[elur/sdui] client: notModified no materializa — " +
            "monta la copia cacheada del etag enviado",
            [diagnostic("sdui.client.notModified", "schema", "error",
                "304 sin copia cacheada — etag enviado sin payload " +
                "guardado")]);
    }
    if (res.mode === "live") {
        // ADR-0185 — grants por firmante: kid declarado o key como
        // fallback. Política con grants y firmante sin entrada → doc
        // con intents rechazado en validación (grants = {} restringe
        // nada por clase; la ausencia de entrada es el fail-closed).
        let vopts = opts;
        if (policy?.grants) {
            const s = res.envelope.sig;
            const who = s?.kid ?? s?.key ?? "";
            const g = policy.grants[who];
            if (g === undefined) {
                throw new SduiClientError(
                    "[elur/sdui] client: firmante sin concesiones",
                    [diagnostic("sdui.grant.scope", "intent-auth",
                        "error", `grants activos sin entrada para ` +
                    `"${who}" — mínimo privilegio exige declararla`)]);
            }
            vopts = { ...opts, grants: g };
        }
        return mountEnvelope(res.envelope, deps ?? {}, vopts);
    }
    return {
        document: res.document,
        signals: {},
        handlers: {},
        diagnostics: res.diagnostics,
    };
}

/** El ciclo completo en una llamada — para consumidores que no necesitan
 *  intervenir entre fetch y materialización. */
export async function fetchAndMaterialize(opts: {
    url: string;
    doc: string;
    profile: SduiProfile;
    transport: SduiTransport;
    verify?: VerifyFn;
    requireSig?: boolean;
    policy?: SduiPolicy;
}, deps?: Omit<IntentContext, "signals">,
    vopts?: ValidateOpts): Promise<MountedSdui> {
    const res = await fetchServed(opts);
    const mounted = materializeServed(res, deps, vopts, opts.policy);
    if (hasErrors(mounted.diagnostics)) {
        throw new SduiClientError(
            "[elur/sdui] client: documento materializado con errores",
            mounted.diagnostics);
    }
    return mounted;
}

/** ADR-0226 — verifica una secuencia de `SignedA2uiFrame` recibidos por
 *  `/poll` o `/stream` bajo la misma `SduiPolicy` que `fetchServed`:
 *  firma Ed25519 por frame, keyring `trustedSigners`, `notAfter` y piso
 *  anti-rollback por superficie (`a2ui:<surfaceId>:<signer>`). Lanza
 *  `SduiClientError` si algún frame falla cerrado. */
export async function verifyA2uiFrames(
    frames: readonly SignedA2uiFrame[],
    opts: {
        verify?: VerifyFn;
        requireSig?: boolean;
        policy?: SduiPolicy;
    },
): Promise<void> {
    if (!Array.isArray(frames) || frames.length === 0) {
        throw new SduiClientError(
            "[elur/sdui] client: entrega A2UI sin frames",
            [diagnostic("sdui.a2ui.shape", "schema", "error",
                "entrega A2UI vacía")]);
    }
    const policy = opts.policy;
    const requireSig = policy?.requireSig ?? opts.requireSig ?? false;
    const nowMs = policy?.nowMs ?? Date.now();
    let prevSeq: number | null = null;

    for (const frame of frames) {
        if (!frame || typeof frame !== "object" ||
            typeof frame.surfaceId !== "string" ||
            !Array.isArray(frame.messages)) {
            throw new SduiClientError(
                "[elur/sdui] client: frame A2UI mal formado",
                [diagnostic("sdui.a2ui.shape", "schema", "error",
                    "frame A2UI sin surfaceId o messages[]")]);
        }
        if ((frame.a2ui ?? A2UI_WIRE_VERSION) !== A2UI_WIRE_VERSION) {
            throw new SduiClientError(
                "[elur/sdui] client: versión wire A2UI no soportada",
                [diagnostic("sdui.a2ui.version", "schema", "error",
                    `a2ui=${String(frame.a2ui)} no soportada`)]);
        }
        if (requireSig && !frame.sig) {
            throw new SduiClientError(
                "[elur/sdui] client: firma A2UI ausente exigida",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "la política exige sig y el frame A2UI no la trae")]);
        }
        if (frame.sig) {
            if (!opts.verify) {
                throw new SduiClientError(
                    "[elur/sdui] client: frame A2UI firmado sin VerifyFn",
                    [diagnostic("sdui.sig.unavailable", "intent-auth",
                        "error", "frame A2UI firmado sin VerifyFn inyectado")]);
            }
            const v = await verifyA2uiSignature(
                frame, opts.verify, policy?.trustedSigners);
            if (!v.ok) {
                throw new SduiClientError(
                    "[elur/sdui] client: firma A2UI rechazada", v.diagnostics);
            }
        } else if (policy?.trustedSigners) {
            throw new SduiClientError(
                "[elur/sdui] client: keyring declarado con frame A2UI sin firma",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "trustedSigners exige frame A2UI firmado")]);
        }
        if (typeof frame.notAfter === "number" && nowMs > frame.notAfter) {
            throw new SduiClientError(
                "[elur/sdui] client: frame A2UI caducado",
                [diagnostic("sdui.env.expired", "intent-auth", "error",
                    `notAfter ${frame.notAfter} < ahora`)]);
        }
        if (policy?.lastSeq !== undefined || policy?.seqs) {
            if (typeof frame.seq !== "number" || !isFinite(frame.seq) ||
                frame.seq < 0 || Math.floor(frame.seq) !== frame.seq) {
                throw new SduiClientError(
                    "[elur/sdui] client: política seq sin entero válido en A2UI",
                    [diagnostic("sdui.env.seq", "intent-auth", "error",
                        "anti-rollback activo y el frame A2UI no declara seq")]);
            }
            if (prevSeq !== null && frame.seq <= prevSeq) {
                throw new SduiClientError(
                    "[elur/sdui] client: orden seq no monótono en lote A2UI",
                    [diagnostic("sdui.env.rollback", "intent-auth", "error",
                        `seq ${frame.seq} <= previo ${prevSeq} en lote A2UI`)]);
            }
            prevSeq = frame.seq;
        }
    }

    if (policy?.lastSeq !== undefined || policy?.seqs) {
        const last = frames[frames.length - 1];
        const signer = last.sig?.kid ?? last.sig?.key ?? "";
        const scopeKey = `a2ui:${last.surfaceId}:${signer}`;
        const stored = policy?.seqs ? await policy.seqs.read(scopeKey) : null;
        const floor = Math.max(policy?.lastSeq ?? -1, stored ?? -1);
        if ((last.seq as number) <= floor) {
            throw new SduiClientError(
                "[elur/sdui] client: rollback A2UI rechazado",
                [diagnostic("sdui.env.rollback", "intent-auth", "error",
                    `seq ${String(last.seq)} <= último aceptado ${floor}`,
                    { expected: `> ${floor}` })]);
        }
        if (last.sig && policy?.seqs) {
            try {
                await policy.seqs.write(scopeKey, last.seq as number);
            } catch (e) {
                throw new SduiClientError(
                    "[elur/sdui] client: piso seq A2UI no persistido",
                    [diagnostic("sdui.env.seq.persist", "intent-auth", "error",
                        "el store rechazó la escritura del piso A2UI",
                        { actual: e instanceof Error ? e.message : String(e) })]);
            }
        }
    }
}
