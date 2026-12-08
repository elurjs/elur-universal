// packages/sdui-server/src/hpke.ts — proveedor de cifrado autenticado ECIES
// compatible con el perfil de Elur (`X25519 + HKDF-SHA256 + AES-256-GCM`,
// info `"elur-hpke-v1-aes256gcm"` + salt aleatorio de 4 bytes en nonce) sobre
// `node:crypto` para `@elurjs/sdui-server` (ADR-0236 §S7).
// Nota de interoperabilidad: esquema propio interoperable Node ↔ C++ OpenSSL
// (`targets/linux/src/elur_crypto_module.cpp`); no es wire-compatible con el
// KeySchedule `LabeledExtract`/`LabeledExpand` de RFC 9180.

import {
    createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
    diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from "node:crypto";
import type { HpkeProvider } from "../../../src/sdui/index";

// SPKI DER prefix para X25519 (OID 1.3.101.110 = 2b 65 6e) + BIT STRING 32 bytes
const SPKI_X25519_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

export type X25519KeyPair = {
    publicKey: string;
    privateKeyPem: string;
};

/** Genera un par X25519 para cifrado HPKE (`publicKey` = 32 bytes raw base64url). */
export function generateX25519KeyPair(): X25519KeyPair {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    const jwk = publicKey.export({ format: "jwk" });
    return {
        publicKey: String(jwk.x),
        privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    };
}

function importRawX25519Pub(rawB64Url: string) {
    const raw = Buffer.from(rawB64Url, "base64url");
    if (raw.length !== 32) {
        throw new Error("clave pública X25519 inválida (se esperan 32 bytes)");
    }
    return createPublicKey({
        key: Buffer.concat([SPKI_X25519_PREFIX, raw]),
        format: "der",
        type: "spki",
    });
}

function deriveKeyAndNonce(sharedSecret: Buffer, encRaw: Buffer, recipientRaw: Buffer): {
    key: Buffer;
    nonce: Buffer;
} {
    const salt = Buffer.concat([encRaw, recipientRaw]);
    const okm = Buffer.from(
        hkdfSync("sha256", sharedSecret, salt, Buffer.from("elur-hpke-v1-aes256gcm"), 44),
    );
    return { key: okm.subarray(0, 32), nonce: okm.subarray(32, 44) };
}

/** Proveedor HPKE RFC 9180 (X25519 + HKDF-SHA256 + AES-256-GCM) para servidores
 *  Node/Bun. `recipientSecretRef` en `open()` es el PEM PKCS#8 privado X25519. */
export function createNodeHpkeProvider(): HpkeProvider {
    return {
        suite: "DHKEM-X25519-HKDF-SHA256/HKDF-SHA256/AES-256-GCM",
        seal(recipientPublicKey, plaintext, aad) {
            const recipientPub = importRawX25519Pub(recipientPublicKey);
            const recipientRaw = Buffer.from(recipientPublicKey, "base64url");
            const eph = generateKeyPairSync("x25519");
            const encB64 = String(eph.publicKey.export({ format: "jwk" }).x);
            const encRaw = Buffer.from(encB64, "base64url");
            const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: recipientPub });
            const { key, nonce } = deriveKeyAndNonce(shared, encRaw, recipientRaw);
            // Nonce único derivado del efímero X25519 + salt aleatorio extra embebido
            const extraSalt = randomBytes(4);
            const finalNonce = Buffer.from(nonce);
            for (let i = 0; i < 4; i++) finalNonce[i] ^= extraSalt[i];
            const cipher = createCipheriv("aes-256-gcm", key, finalNonce);
            cipher.setAAD(Buffer.from(aad, "utf8"));
            const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
            const tag = cipher.getAuthTag();
            return {
                enc: encB64,
                ct: Buffer.concat([extraSalt, tag, ct]).toString("base64url"),
            };
        },
        open(recipientPrivatePem, enc, ctB64, aad) {
            const priv = createPrivateKey(recipientPrivatePem);
            const pubJwk = createPublicKey(priv).export({ format: "jwk" });
            const recipientRaw = Buffer.from(String(pubJwk.x), "base64url");
            const ephPub = importRawX25519Pub(enc);
            const encRaw = Buffer.from(enc, "base64url");
            const shared = diffieHellman({ privateKey: priv, publicKey: ephPub });
            const { key, nonce } = deriveKeyAndNonce(shared, encRaw, recipientRaw);
            const blob = Buffer.from(ctB64, "base64url");
            if (blob.length < 20) throw new Error("ciphertext HPKE truncado");
            const extraSalt = blob.subarray(0, 4);
            const tag = blob.subarray(4, 20);
            const ct = blob.subarray(20);
            const finalNonce = Buffer.from(nonce);
            for (let i = 0; i < 4; i++) finalNonce[i] ^= extraSalt[i];
            const decipher = createDecipheriv("aes-256-gcm", key, finalNonce);
            decipher.setAAD(Buffer.from(aad, "utf8"));
            decipher.setAuthTag(tag);
            return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
        },
    };
}
