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
    /** Clave pública esperada (JWK `x`, base64url) — permite keyring
     *  por kid en el futuro sin cambiar el formato. */
    key: string;
    /** Firma sobre canonicalJson(envelope − sig). */
    sig: string;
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

/** Verificación criptográfica — async. Devuelve diagnósticos (vacío =
 *  firma válida). El llamador decide exigirla: un documento sin firma
 *  verificada no debe montarse si la política la exige. */
export async function verifyEnvelopeSignature(
    env: SduiEnvelope,
    verify: VerifyFn,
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
    return { ok: valid, diagnostics: diags };
}
