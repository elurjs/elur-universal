// src/sdui/sign.ts — firma del envelope SDUI y frames A2UI (ADR-0182, ADR-0226, ADR-0227).
// Un documento remoto es una frontera de confianza: sin firma, el
// servidor o la red comprometidos inyectan UI + intents arbitrarios.
//
// Contrato v2 (ADR-0227):
// - Canonicalización estricta RFC 8785 (JCS) en `src/sdui/jcs.ts`.
// - Domain separation explícita por protocolo (`SIG_DOMAINS`):
//     elur.sdui.envelope.v2\0 + jcs(envelope − sig)
//     elur.a2ui.frame.v2\0 + jcs(frame − sig)
// - Context binding dentro del payload firmado: `aud`, `docId`/`surfaceId`,
//   `tenant`, `sessionId`, `notBefore`, `notAfter`.
// - Hash-chained frames A2UI v2: `prevHash` + `snapshotHash` firmados.
// - Compatibilidad explícita con v1 (`sdui: 1`, `a2ui: 1`) sin prefijo de
//   dominio; la política del cliente puede bloquear v1 vía `minSduiVersion`.

import { diagnostic, type Diagnostic } from "./diagnostics";
import type { SduiEnvelope } from "./envelope";
import { sha256Base64Url } from "./hash";
import { jcsStringify } from "./jcs";

/** Prefijos de separación de dominio criptográfico (ADR-0227/0228/0229).
 *  Incluyen byte NUL (`\0`) separador para evitar ambigüedad de prefijo. */
export const SIG_DOMAINS = {
    sduiEnvelopeV2: "elur.sdui.envelope.v2\0",
    a2uiFrameV2: "elur.a2ui.frame.v2\0",
    actionV1: "elur.action.v1\0",
    keysetV1: "elur.keyset.v1\0",
    delegationV1: "elur.delegation.v1\0",
    epochResetV1: "elur.epoch.reset.v1\0",
    auditCheckpointV1: "elur.audit.checkpoint.v1\0",
    hpkeAadV1: "elur.hpke.aad.v1\0",
} as const;

export type SigDomain = (typeof SIG_DOMAINS)[keyof typeof SIG_DOMAINS];

export type SduiSigAlg = "ed25519" | "ed25519+ml-dsa-65";

/** Firma criptográfica — campos base64url (consistencia JWK). */
export type SduiSig = {
    alg: SduiSigAlg;
    /** Clave pública esperada (JWK `x`, base64url). */
    key: string;
    /** ADR-0185 — id de clave para rotación: el cliente la resuelve contra
     *  su keyring (`trustedSigners[kid]`) o cadena de confianza (ADR-0229). */
    kid?: string;
    /** Firma base64url sobre el payload con domain separation. */
    sig: string;
    /** ADR-0236 — clave pública ML-DSA-65 base64url (obligatoria cuando
     *  `alg === "ed25519+ml-dsa-65"`). */
    pqcKey?: string;
    /** ADR-0236 — firma ML-DSA-65 base64url (obligatoria cuando
     *  `alg === "ed25519+ml-dsa-65"`). */
    pqcSig?: string;
    /** ADR-0229 — cadena de delegación opcional (`DelegationToken[]`)
     *  que enlaza una clave efímera de agente con el Root/Keyset del cliente. */
    chain?: unknown[];
};

export const A2UI_WIRE_LEGACY_VERSION = 1;
export const A2UI_WIRE_VERSION = 2;
export const A2UI_WIRE_SUPPORTED_VERSIONS = [1, 2] as const;

export function isSupportedA2uiWireVersion(v: unknown): v is 1 | 2 {
    return v === 1 || v === 2;
}

/** ADR-0226 / ADR-0227 — frame A2UI autenticado en tránsito: cubre
 *  superficie, contexto (`aud`/`tenant`/`sessionId`), modo incremental
 *  (`append`), mensajes, `seq`, ventana temporal (`notBefore`/`notAfter`)
 *  y encadenamiento criptográfico (`prevHash`/`snapshotHash`). */
export type SignedA2uiFrame = {
    a2ui: number;
    surfaceId: string;
    append: boolean;
    messages: unknown[];
    aud?: string;
    tenant?: string;
    sessionId?: string;
    seq?: number;
    notBefore?: number;
    notAfter?: number;
    /** SHA-256 base64url del payload canónico firmado del frame previo en
     *  la misma superficie; `null` en checkpoints (`append: false`). */
    prevHash?: string | null;
    /** SHA-256 base64url del estado lógico resultante (`dataModel`). */
    snapshotHash?: string;
    sig?: SduiSig;
};

/** JSON canónico estricto RFC 8785 (JCS) — determinista entre JS, Go,
 *  Kotlin y C++. */
export function canonicalJson(v: unknown): string {
    return jcsStringify(v);
}

/** Payload firmado del envelope SDUI (sin `sig`). Bucle manual sin
 *  object-rest para evitar colisión de `_objectWithoutProperties` en Hermes.
 *  v2 (`sdui >= 2`): antepone `SIG_DOMAINS.sduiEnvelopeV2`.
 *  v1 (`sdui === 1`): legado sin prefijo de dominio. */
export function sigPayload(env: SduiEnvelope): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(env as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        const k = entries[i][0];
        if (k !== "sig") rest[k] = entries[i][1];
    }
    const canon = jcsStringify(rest);
    return (env.sdui ?? 1) >= 2 ? SIG_DOMAINS.sduiEnvelopeV2 + canon : canon;
}

/** Digest SHA-256 base64url del payload canónico de un `SduiEnvelope`. */
export function envelopeHash(env: SduiEnvelope): string {
    return sha256Base64Url(sigPayload(env));
}

/** ADR-0226 / ADR-0227 — payload canónico firmado de un frame A2UI.
 *  Acota las claves cubiertas para que metadatos de transporte (`rev`,
 *  `changed`) no invaliden la firma original del emisor.
 *  v2 (`a2ui >= 2`): antepone `SIG_DOMAINS.a2uiFrameV2` e incluye context
 *  binding + hash-chain (`aud`, `tenant`, `sessionId`, `notBefore`,
 *  `prevHash`, `snapshotHash`). */
export function a2uiSigPayload(frame: SignedA2uiFrame): string {
    const ver = frame.a2ui ?? A2UI_WIRE_LEGACY_VERSION;
    const obj: Record<string, unknown> = {
        a2ui: ver,
        surfaceId: frame.surfaceId,
        append: frame.append === true,
        messages: frame.messages,
    };
    if (frame.seq !== undefined) obj.seq = frame.seq;
    if (frame.notAfter !== undefined) obj.notAfter = frame.notAfter;
    if (ver >= 2) {
        if (frame.aud !== undefined) obj.aud = frame.aud;
        if (frame.tenant !== undefined) obj.tenant = frame.tenant;
        if (frame.sessionId !== undefined) obj.sessionId = frame.sessionId;
        if (frame.notBefore !== undefined) obj.notBefore = frame.notBefore;
        if (frame.prevHash !== undefined) obj.prevHash = frame.prevHash;
        if (frame.snapshotHash !== undefined) obj.snapshotHash = frame.snapshotHash;
    }
    const canon = jcsStringify(obj);
    return ver >= 2 ? SIG_DOMAINS.a2uiFrameV2 + canon : canon;
}

/** ADR-0227 — hash SHA-256 base64url de un frame A2UI sobre su payload
 *  canónico firmado. Usado como `prevHash` del frame siguiente y como
 *  prueba WYSIWYS (`frameHash`) en acciones del cliente (ADR-0228). */
export function a2uiFrameHash(frame: SignedA2uiFrame): string {
    return sha256Base64Url(a2uiSigPayload(frame));
}

/** ADR-0227 — hash SHA-256 base64url de un snapshot de `dataModel` o
 *  estado lógico serializable en JCS. */
export function a2uiSnapshotHash(state: unknown): string {
    return sha256Base64Url(jcsStringify(state));
}

/** Verificador inyectable — sync o async (módulo host en embebidos,
 *  node:crypto en servidor/CLI). */
export type VerifyFn = (
    payload: string, sig: SduiSig,
) => boolean | Promise<boolean>;

/** Chequeo estático de forma del campo `sig` — parte de
 *  `validateEnvelope` cuando el perfil exige firma. */
export function checkSigShape(
    env: SduiEnvelope, required: boolean,
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const s = (env as { sig?: unknown }).sig;
    if (s === undefined || s === null) {
        if (required) {
            diags.push(diagnostic("sdui.sig.absent", "intent-auth",
                "error", "envelope sin firma — el perfil la exige"));
        }
        return diags;
    }
    if (typeof s !== "object") {
        diags.push(diagnostic("sdui.sig.shape", "intent-auth", "error",
            "sig no es objeto {alg,key,sig}"));
        return diags;
    }
    const o = s as SduiSig;
    if (o.alg !== "ed25519" && o.alg !== "ed25519+ml-dsa-65") {
        diags.push(diagnostic("sdui.sig.alg", "intent-auth", "error",
            `alg no soportado: ${String(o.alg)}`,
            { expected: "ed25519 | ed25519+ml-dsa-65" }));
    }
    for (const f of ["key", "sig"] as const) {
        if (typeof o[f] !== "string" || o[f].length === 0) {
            diags.push(diagnostic("sdui.sig.shape", "intent-auth",
                "error", `sig.${f} ausente o no-string`));
        }
    }
    if (o.alg === "ed25519+ml-dsa-65") {
        for (const f of ["pqcKey", "pqcSig"] as const) {
            if (typeof o[f] !== "string" || o[f].length === 0) {
                diags.push(diagnostic("sdui.sig.shape", "intent-auth",
                    "error", `sig.${f} obligatorio en modo híbrido ed25519+ml-dsa-65`));
            }
        }
    }
    if (o.chain !== undefined && !Array.isArray(o.chain)) {
        diags.push(diagnostic("sdui.sig.shape", "intent-auth",
            "error", "sig.chain debe ser un array de tokens de delegación"));
    }
    return diags;
}

/** Chequeo de confianza del firmante (ADR-0185): la verificación
 *  criptográfica prueba integridad, no autorización — `trustedSigners`
 *  es la política del CLIENTE (nunca del wire). */
export function checkTrustedSigner(
    sig: SduiSig,
    trusted: Record<string, string> | string[],
): Diagnostic[] {
    if (Array.isArray(trusted)) {
        return trusted.includes(sig.key) ? []
            : [diagnostic("sdui.sig.untrusted", "intent-auth", "error",
                "clave firmante fuera del conjunto de confianza")];
    }
    if (sig.kid) {
        const pinned = trusted[sig.kid];
        if (pinned === sig.key) return [];
        return [diagnostic("sdui.sig.untrusted", "intent-auth", "error",
            pinned === undefined
                ? `kid "${sig.kid}" no está en el keyring (revocada o ` +
                `desconocida)`
                : `kid "${sig.kid}" resuelve a otra clave — pin roto`)];
    }
    return Object.values(trusted).includes(sig.key) ? []
        : [diagnostic("sdui.sig.untrusted", "intent-auth", "error",
            "sin kid y clave no pineada en el keyring")];
}

/** Verificación criptográfica — async. Devuelve diagnósticos (vacío =
 *  firma válida). `trusted` (opcional) aplica la política del cliente
 *  tras verificar: firma válida con firmante no autorizado = rechazo. */
export async function verifyEnvelopeSignature(
    env: SduiEnvelope,
    verify: VerifyFn,
    trusted?: Record<string, string> | string[],
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags = checkSigShape(env, true);
    if (diags.length > 0) return { ok: false, diagnostics: diags };
    const sig = (env as { sig: SduiSig }).sig;
    let valid = false;
    try {
        valid = await verify(sigPayload(env), sig);
    } catch {
        valid = false;
    }
    if (!valid) {
        diags.push(diagnostic("sdui.sig.invalid", "intent-auth", "error",
            "firma no verifica — documento alterado o clave distinta"));
    }
    if (valid && trusted) {
        diags.push(...checkTrustedSigner(sig, trusted));
    }
    return { ok: valid && diags.length === 0, diagnostics: diags };
}

/** ADR-0226 / ADR-0227 — verificación criptográfica de un `SignedA2uiFrame`. */
export async function verifyA2uiSignature(
    frame: SignedA2uiFrame,
    verify: VerifyFn,
    trusted?: Record<string, string> | string[],
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags: Diagnostic[] = [];
    if (!frame || typeof frame !== "object") {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.a2ui.shape", "schema", "error",
                "frame A2UI no es objeto")],
        };
    }
    const ver = frame.a2ui ?? A2UI_WIRE_LEGACY_VERSION;
    if (!isSupportedA2uiWireVersion(ver)) {
        diags.push(diagnostic("sdui.a2ui.version", "schema", "error",
            `a2ui wire=${String(frame.a2ui)} no soportada`,
            { expected: "1 | 2", actual: String(frame.a2ui) }));
    }
    if (typeof frame.surfaceId !== "string" || frame.surfaceId.length === 0 ||
        !Array.isArray(frame.messages)) {
        diags.push(diagnostic("sdui.a2ui.shape", "schema", "error",
            "frame A2UI exige surfaceId:string y messages:array"));
    }
    diags.push(...checkSigShape(frame as unknown as SduiEnvelope, true));
    if (diags.length > 0) return { ok: false, diagnostics: diags };
    const sig = frame.sig!;
    let valid = false;
    try {
        valid = await verify(a2uiSigPayload(frame), sig);
    } catch {
        valid = false;
    }
    if (!valid) {
        diags.push(diagnostic("sdui.sig.invalid", "intent-auth", "error",
            "firma A2UI no verifica — mensajes alterados o clave distinta"));
    }
    if (valid && trusted) {
        diags.push(...checkTrustedSigner(sig, trusted));
    }
    return { ok: valid && diags.length === 0, diagnostics: diags };
}
