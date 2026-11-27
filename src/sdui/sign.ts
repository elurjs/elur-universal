// src/sdui/sign.ts — firma del envelope SDUI (ADR-0182 §seguridad).
// Un documento remoto es una frontera de confianza: sin firma, el
// servidor o la red comprometidos inyectan UI + intents arbitrarios.
//
// Contrato:
// - `sig` es OBJETO, no string opaco: {alg, key, sig} — alg permite
//   rotación de esquemas; key = clave pública ed25519 en base64url
//   (JWK x); sig = firma en base64url.
// - Lo firmado es el envelope COMPLETO menos `sig`, serializado con
//   `canonicalJson` (claves ordenadas, sin espacios) — el mismo canon
//   que `manifestDigest` usa para comparar manifiestos.
// - La verificación es INYECTADA: `VerifyFn` la provee el llamador —
//   node:crypto en CLI/servidor gateway; en motores embebidos (sin
//   WebCrypto) el comando de módulo host `crypto.verify` (pendiente —
//   el punto de inyección ya es el contrato).
// - Verificar es PASO ASYNC separado del mount/serve: el llamador del
//   transporte lo exige antes de montar — `validateEnvelope` solo
//   chequea presencia/forma del campo.

import { diagnostic, type Diagnostic } from "./diagnostics";
import type { SduiEnvelope } from "./envelope";

/** Firma del envelope — campos base64url (consistencia JWK). */
export type SduiSig = {
    alg: "ed25519";
    /** Clave pública esperada (JWK `x`, base64url). */
    key: string;
    /** ADR-0185 §seguridad — id de clave para rotación: el cliente la
     *  resuelve contra su keyring (`trustedSigners[kid]`) y exige que
     *  coincida con `key`; un kid revocado ausente del keyring falla
     *  cerrado aunque la firma verifique. */
    kid?: string;
    /** Firma sobre canonicalJson(envelope − sig). */
    sig: string;
};

export const A2UI_WIRE_VERSION = 1;

/** ADR-0226 — frame A2UI autenticado en tránsito: cubre superficie, modo
 *  incremental (`append`), mensajes y contador monótono `seq` con la
 *  misma firma Ed25519 que `SduiEnvelope`. */
export type SignedA2uiFrame = {
    a2ui: number;
    surfaceId: string;
    append: boolean;
    messages: unknown[];
    seq?: number;
    notAfter?: number;
    sig?: SduiSig;
};

/** JSON canónico: claves ordenadas recursivamente, sin espacios —
 *  determinista entre motores (mismo canon para digests y firmas). */
export function canonicalJson(v: unknown): string {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).sort()
        .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
        .join(",") + "}";
}

/** Payload firmado: el envelope sin el campo `sig`. Copia explícita —
 *  el object-rest de ES5 genera el helper `_objectWithoutProperties` +
 *  `var _excluded` a nivel global del bundle, que colisiona entre
 *  bundles concatenados (paridad Hermes) — bucle manual, sin helper. */
export function sigPayload(env: SduiEnvelope): string {
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
        if (k !== "sig") rest[k] = v;
    }
    return canonicalJson(rest);
}

/** ADR-0226 — payload canónico firmado de un frame A2UI. Acota las
 *  claves cubiertas para que metadatos de transporte (`rev`, `changed`)
 *  no invaliden la firma original del emisor. */
export function a2uiSigPayload(frame: SignedA2uiFrame): string {
    const obj: Record<string, unknown> = {
        a2ui: frame.a2ui ?? A2UI_WIRE_VERSION,
        surfaceId: frame.surfaceId,
        append: frame.append === true,
        messages: frame.messages,
    };
    if (frame.seq !== undefined) obj.seq = frame.seq;
    if (frame.notAfter !== undefined) obj.notAfter = frame.notAfter;
    return canonicalJson(obj);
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
    if (o.alg !== "ed25519") {
        diags.push(diagnostic("sdui.sig.alg", "intent-auth", "error",
            `alg no soportado: ${String(o.alg)}`,
            { expected: "ed25519" }));
    }
    for (const f of ["key", "sig"] as const) {
        if (typeof o[f] !== "string" || o[f].length === 0) {
            diags.push(diagnostic("sdui.sig.shape", "intent-auth",
                "error", `sig.${f} ausente o no-string`));
        }
    }
    return diags;
}

/** Chequeo de confianza del firmante (ADR-0185): la verificación
 *  criptográfica prueba integridad, no autorización — `trustedSigners`
 *  es la política del CLIENTE (nunca del wire): un envelope que firma
 *  con una clave fuera del conjunto se rechaza con
 *  `sdui.sig.untrusted`. Forma `Record<kid, pubkey>`: `sig.kid`
 *  presente debe resolver a la misma `key` (rotación con pin); como
 *  array, `key` debe pertenecer a la lista. */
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

/** ADR-0226 — verificación criptográfica de un `SignedA2uiFrame`. */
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
    if ((frame.a2ui ?? A2UI_WIRE_VERSION) !== A2UI_WIRE_VERSION) {
        diags.push(diagnostic("sdui.a2ui.version", "schema", "error",
            `a2ui wire=${String(frame.a2ui)} no soportada`,
            { expected: String(A2UI_WIRE_VERSION), actual: String(frame.a2ui) }));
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
