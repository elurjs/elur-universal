// packages/sdui-server/src/signers.ts — adaptadores Signer/VerifyFn WebCrypto,
// Node PEM y KMS/HSM/Vault pluggable (ADR-0228 / ADR-0232).

import {
    base64UrlDecode, base64UrlEncode, utf8Encode,
    type SduiSig, type SduiSigner, type VerifyFn,
} from "../../../src/sdui/index";

/** Verificador Ed25519 basado en WebCrypto estándar (Node 20+, Bun, Deno,
 *  Cloudflare Workers, navegadores). Sin dependencias de Node. */
export function createWebCryptoVerifier(expectedPubKey?: string): VerifyFn {
    return async (payload: string, sig: SduiSig): Promise<boolean> => {
        if (expectedPubKey && sig.key !== expectedPubKey) return false;
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) return false;
        try {
            const pub = await subtle.importKey(
                "jwk",
                { kty: "OKP", crv: "Ed25519", x: sig.key, ext: true },
                { name: "Ed25519" },
                false,
                ["verify"],
            );
            const sigBytes = base64UrlDecode(sig.sig);
            const dataBytes = utf8Encode(payload);
            return await subtle.verify(
                { name: "Ed25519" },
                pub,
                sigBytes as unknown as BufferSource,
                dataBytes as unknown as BufferSource,
            );
        } catch {
            return false;
        }
    };
}

/** Crea un `SduiSigner` WebCrypto efímero o a partir de un `CryptoKeyPair` Ed25519. */
export async function createWebCryptoSigner(
    kid = "app",
    pair?: CryptoKeyPair,
): Promise<SduiSigner> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error("WebCrypto SubtleCrypto no disponible");
    const kp = pair ?? ((await subtle.generateKey(
        { name: "Ed25519" },
        true,
        ["sign", "verify"],
    )) as CryptoKeyPair);
    const jwk = await subtle.exportKey("jwk", kp.publicKey);
    const pubX = jwk.x;
    if (!pubX) throw new Error("WebCrypto: clave pública Ed25519 sin coordenada x");
    return {
        alg: "ed25519",
        kid: () => kid,
        publicKey: () => pubX,
        sign: async (payload: string): Promise<SduiSig> => {
            const data = utf8Encode(payload);
            const rawSig = await subtle.sign(
                { name: "Ed25519" },
                kp.privateKey,
                data as unknown as BufferSource,
            );
            return {
                alg: "ed25519",
                kid,
                key: pubX,
                sig: base64UrlEncode(new Uint8Array(rawSig)),
            };
        },
    };
}

/** Crea un `SduiSigner` desde una llave PKCS#8 PEM usando `node:crypto`
 *  (Node 20+ / Bun — carga dinámica para no romper Edge/Workers). */
export async function createPemSigner(
    pem: string,
    kid = "app",
): Promise<SduiSigner> {
    const crypto = await import("node:crypto");
    const priv = crypto.createPrivateKey(pem);
    const pubX = crypto.createPublicKey(priv).export({ format: "jwk" }).x!;
    return {
        alg: "ed25519",
        kid: () => kid,
        publicKey: () => pubX,
        sign: async (payload: string): Promise<SduiSig> => ({
            alg: "ed25519",
            kid,
            key: pubX,
            sig: crypto.sign(null, Buffer.from(payload, "utf8"), priv).toString("base64url"),
        }),
    };
}

/** Adaptador pluggable para KMS/HSM/Vault (AWS KMS, GCP Cloud KMS, Azure Key
 *  Vault, HashiCorp Vault Transit): la llave privada jamás entra al proceso. */
export function createKmsSignerAdapter(opts: {
    kid: string;
    publicKey: string;
    signRaw: (data: Uint8Array) => Promise<Uint8Array>;
}): SduiSigner {
    return {
        alg: "ed25519",
        kid: () => opts.kid,
        publicKey: () => opts.publicKey,
        sign: async (payload: string): Promise<SduiSig> => {
            const sigBytes = await opts.signRaw(utf8Encode(payload));
            return {
                alg: "ed25519",
                kid: opts.kid,
                key: opts.publicKey,
                sig: base64UrlEncode(sigBytes),
            };
        },
    };
}
