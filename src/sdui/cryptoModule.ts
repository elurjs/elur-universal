// src/sdui/cryptoModule.ts — módulo host "crypto" para la verificación
// de firmas SDUI en motores embebidos (ADR-0182 §firma): los motores
// (QuickJS/Hermes) no tienen WebCrypto — la primitiva ed25519 vive en
// el host y se invoca por el contrato de módulos (ADR-0076).
//
// CONTRATO del comando `verify`:
//   input  { payload, sig, key } — strings; payload es el JSON
//          canónico (canonicalJson del envelope − sig); sig/key son
//          base64url (la `x` pública JWK y la firma de 64 bytes).
//   output { ok } — boolean; el host no reporta "por qué" falló (una
//          firma mala y un backend caído son el mismo `ok:false` —
//          el cliente no puede distinguirlos sin abrir un canal de
//          confianza extra).
//
// La presencia la prueba el hello del host (negotiate), nunca el def:
// sin binding host el módulo negocia `unavailable` y `moduleVerifier`
// devuelve null — el montaje decide si `requireSig` aborta o el doc
// corre sin verificar (política del cliente, no del paquete).
//
// Bindings host: pendiente declarado (targets/android, targets/linux).
// El def + el adapter JS son la mitad del contrato; la otra mitad es
// la implementación nativa del comando.

import {
    declareModule, NATIVE_ABI_VERSION, resolveModule,
} from "../native/module";
import type {
    ModuleEntry, ModuleHandle, NativeModuleDef,
} from "../native/module";
import { diagnostic } from "./diagnostics";
import type { Diagnostic } from "./diagnostics";
import type { SduiEnvelope } from "./envelope";
import { verifyEnvelopeSignature } from "./sign";
import type { SduiSig, VerifyFn } from "./sign";
import type { SduiSigner } from "./signer";

export const CRYPTO_MODULE = "crypto";

export const cryptoModuleDef: NativeModuleDef = {
    name: CRYPTO_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.1.0",
    capabilities: ["ed25519-verify", "ed25519-sign", "hpke-v1", "pqc-hybrid"],
    platforms: ["android", "linux", "windows"],
    commands: {
        verify: {
            input: { payload: "string", sig: "string", key: "string" },
            output: { ok: "boolean" },
        },
        verifyHybrid: {
            input: {
                payload: "string",
                sig: "string",
                key: "string",
                pqcSig: "string",
                pqcKey: "string",
            },
            output: { ok: "boolean" },
        },
        generateKeyPair: {
            input: { alias: "string" },
            output: { key: "string" },
        },
        sign: {
            input: { alias: "string", payload: "string" },
            output: { sig: "string", key: "string" },
        },
        hash: {
            input: { data: "string" },
            output: { sha256: "string" },
        },
        hpkeSeal: {
            input: { recipientKey: "string", plaintext: "string", aad: "string" },
            output: { enc: "string", ct: "string" },
        },
        hpkeOpen: {
            input: { alias: "string", enc: "string", ct: "string", aad: "string" },
            output: { plaintext: "string" },
        },
    },
};

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/** `VerifyFn` contra el comando host — la pieza inyectable de
 *  `verifyEnvelopeSignature` para motores embebidos. `entry` es la
 *  entrada negociada (p.ej. `resolveModule(CRYPTO_MODULE)`); sentinel
 *  `unavailable`/invocación fallida → `false` (firma no verificable =
 *  inválida, nunca un pase por error de transporte). */
export function moduleVerifier(
    entry: ModuleEntry | ModuleHandle | null | undefined,
): VerifyFn | null {
    if (!entry || !isHandle(entry)) return null;
    return async (payload: string, sig: SduiSig): Promise<boolean> => {
        try {
            const r = (await entry.invoke("verify", {
                payload, sig: sig.sig, key: sig.key,
            })) as { ok?: unknown } | null;
            return r?.ok === true;
        } catch {
            return false;
        }
    };
}

// ADR-0100 — el import ES la declaración: una app que monta la capa
// SDUI negocia `crypto` como optional en el mount; sin binding host el
// hello no lo lista y la entrada negocia `unavailable` (fail-closed —
// verifyEnvelopeViaModule produce sdui.sig.unavailable, nunca un pase).
declareModule(cryptoModuleDef);

/** El camino seguro en una llamada: resuelve la entrada ambient
 *  negociada por el mount vigente, fabrica el `VerifyFn` y verifica el
 *  envelope. Módulo ausente/no negociado → `ok:false` +
 *  `sdui.sig.unavailable` — la verificación requerida NUNCA se salta
 *  por transporte; la política (`requireSig`) decide si eso aborta el
 *  montaje. */
export async function verifyEnvelopeViaModule(
    env: SduiEnvelope,
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const verify = moduleVerifier(resolveModule(CRYPTO_MODULE));
    if (!verify) {
        return {
            ok: false,
            diagnostics: [diagnostic(
                "sdui.sig.unavailable", "intent-auth", "error",
                "módulo crypto no negociado en el host — firma no " +
                "verificable (binding ausente o mount sin negociar)",
                {
                    hint: "declarar cryptoModuleDef o montar tras la " +
                        "negociación de módulos"
                })],
        };
    }
    return verifyEnvelopeSignature(env, verify);
}

/** ADR-0228 §S6 — crea un `SduiSigner` respaldado por el módulo host `crypto`
 *  (`generateKeyPair` + `sign`) para firmar acciones PoP en dispositivos
 *  nativos (Android/Linux/Windows). Devuelve `null` si el módulo no está
 *  negociado o no soporta firma. */
export async function moduleDeviceSigner(
    entry: ModuleEntry | ModuleHandle | null | undefined,
    alias = "device-session",
    kid?: string,
): Promise<SduiSigner | null> {
    if (!entry || !isHandle(entry)) return null;
    try {
        const gen = (await entry.invoke("generateKeyPair", { alias })) as {
            key?: unknown;
        } | null;
        if (!gen || typeof gen.key !== "string" || gen.key.length === 0) {
            return null;
        }
        const pubKey = gen.key;
        const signerKid = kid ?? alias;
        return {
            alg: "ed25519",
            kid: () => signerKid,
            publicKey: () => pubKey,
            sign: async (payload: string): Promise<SduiSig> => {
                const res = (await entry.invoke("sign", {
                    alias,
                    payload,
                })) as { sig?: unknown; key?: unknown } | null;
                if (!res || typeof res.sig !== "string" || res.sig.length === 0) {
                    throw new Error("crypto.sign: firma ausente");
                }
                return {
                    alg: "ed25519",
                    kid: signerKid,
                    key: typeof res.key === "string" && res.key.length > 0
                        ? res.key : pubKey,
                    sig: res.sig,
                };
            },
        };
    } catch {
        return null;
    }
}
