// packages/sdui-server/src/kms.ts — adaptadores `SduiSigner` para KMS/HSM de
// producción: AWS KMS, GCP Cloud KMS y HashiCorp Vault Transit (ADR-0228 §S2).
// La llave privada nunca toca la memoria del proceso del servidor.

import type { SduiSigner } from "../../../src/sdui/index";
import { createKmsSignerAdapter } from "./signers";

function toBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

// ---------------------------------------------------------------------------
// 1. AWS KMS (`@aws-sdk/client-kms` duck-typed, sin dependencia dura)
// ---------------------------------------------------------------------------

export interface AwsKmsClientLike {
    send(command: unknown): Promise<{ Signature?: Uint8Array }>;
}

export function createAwsKmsSigner(opts: {
    client: AwsKmsClientLike;
    keyId: string;
    publicKey: string;
    kid: string;
    makeCommand?: (input: {
        KeyId: string;
        Message: Uint8Array;
        MessageType: "RAW";
        SigningAlgorithm: "ED25519_SHA_512" | "EDDSA";
    }) => unknown;
    signingAlgorithm?: "ED25519_SHA_512" | "EDDSA";
}): SduiSigner {
    return createKmsSignerAdapter({
        kid: opts.kid,
        publicKey: opts.publicKey,
        signRaw: async (msg) => {
            const input = {
                KeyId: opts.keyId,
                Message: msg,
                MessageType: "RAW" as const,
                SigningAlgorithm: opts.signingAlgorithm ?? "EDDSA",
            };
            const cmd = opts.makeCommand ? opts.makeCommand(input) : input;
            const res = await opts.client.send(cmd);
            if (!res?.Signature || res.Signature.length === 0) {
                throw new Error("AWS KMS no devolvió Signature");
            }
            return res.Signature;
        },
    });
}

// ---------------------------------------------------------------------------
// 2. GCP Cloud KMS (`@google-cloud/kms` duck-typed)
// ---------------------------------------------------------------------------

export interface GcpKmsClientLike {
    asymmetricSign(request: {
        name: string;
        data: Uint8Array;
    }): Promise<[{ signature?: Uint8Array | string }]>;
}

export function createGcpKmsSigner(opts: {
    client: GcpKmsClientLike;
    cryptoKeyVersionName: string;
    publicKey: string;
    kid: string;
}): SduiSigner {
    return createKmsSignerAdapter({
        kid: opts.kid,
        publicKey: opts.publicKey,
        signRaw: async (msg) => {
            const [res] = await opts.client.asymmetricSign({
                name: opts.cryptoKeyVersionName,
                data: msg,
            });
            if (!res?.signature) {
                throw new Error("GCP Cloud KMS no devolvió signature");
            }
            return typeof res.signature === "string"
                ? new Uint8Array(Buffer.from(res.signature, "base64"))
                : new Uint8Array(res.signature);
        },
    });
}

// ---------------------------------------------------------------------------
// 3. HashiCorp Vault Transit Engine (HTTP nativo `/v1/<mount>/sign/<key>`)
// ---------------------------------------------------------------------------

export function createVaultTransitSigner(opts: {
    endpoint: string;
    token: string;
    keyName: string;
    publicKey: string;
    kid: string;
    mount?: string;
    namespace?: string;
    fetchFn?: typeof fetch;
}): SduiSigner {
    const base = opts.endpoint.replace(/\/+$/, "");
    const mount = (opts.mount ?? "transit").replace(/^\/+|\/+$/g, "");
    const doFetch = opts.fetchFn ?? fetch;

    return {
        alg: "ed25519",
        kid: () => opts.kid,
        publicKey: () => opts.publicKey,
        async sign(payload: string) {
            const inputB64 = Buffer.from(payload, "utf8").toString("base64");
            const headers: Record<string, string> = {
                "content-type": "application/json",
                "x-vault-token": opts.token,
            };
            if (opts.namespace) headers["x-vault-namespace"] = opts.namespace;
            const res = await doFetch(`${base}/v1/${mount}/sign/${encodeURIComponent(opts.keyName)}`, {
                method: "POST",
                headers,
                body: JSON.stringify({ input: inputB64 }),
            });
            if (!res.ok) {
                throw new Error(`Vault Transit sign HTTP ${res.status}`);
            }
            const body = await res.json() as { data?: { signature?: string } };
            const vaultSig = body?.data?.signature ?? "";
            // Formato Vault Transit: "vault:v1:<base64>"
            const parts = vaultSig.split(":");
            const rawB64 = parts.length >= 3 ? parts[parts.length - 1] : vaultSig;
            const sigBytes = new Uint8Array(Buffer.from(rawB64, "base64"));
            if (sigBytes.length !== 64) {
                throw new Error(`Vault Transit devolvió firma Ed25519 inválida (${sigBytes.length} bytes)`);
            }
            return {
                alg: "ed25519",
                kid: opts.kid,
                key: opts.publicKey,
                sig: toBase64Url(sigBytes),
            };
        },
    };
}
