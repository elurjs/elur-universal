// @elurjs/secure-storage/web — implementación Web segura (ADR-0242):
// cifra valores con WebCrypto AES-256-GCM y una CryptoKey no extractable
// retenida solo en memoria de sesión (jamás escribe tokens en texto plano
// en localStorage).

import { registerWebModule } from "@elurjs/universal/native";
import { SECURE_STORAGE_MODULE } from "./index";

const enc = new TextEncoder();
const dec = new TextDecoder();

type CipherEntry = { iv: Uint8Array; ct: Uint8Array };

let keyPromise: Promise<CryptoKey> | null = null;
const vault = new Map<string, CipherEntry>();

function getSessionKey(): Promise<CryptoKey> {
    if (!keyPromise) {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) {
            return Promise.reject(new Error("WebCrypto subtle no disponible"));
        }
        keyPromise = subtle.generateKey(
            { name: "AES-GCM", length: 256 },
            false, // non-extractable
            ["encrypt", "decrypt"],
        );
    }
    return keyPromise;
}

function fullKey(ns: unknown, key: unknown): string {
    return `${typeof ns === "string" && ns ? ns : "default"}::${String(key ?? "")}`;
}

export function registerSecureStorageWebModule(): void {
    registerWebModule({
        name: SECURE_STORAGE_MODULE,
        onCommand(_callId, command, argsJson, reply) {
            const args = (argsJson ? JSON.parse(argsJson) : {}) as Record<string, unknown>;
            const subtle = globalThis.crypto?.subtle;
            const run = async (): Promise<unknown> => {
                if (command === "info") {
                    return { backend: "webcrypto-aes-gcm", hardwareBacked: false };
                }
                if (command === "clear") {
                    const prefix = `${typeof args.namespace === "string" && args.namespace ? args.namespace : "default"}::`;
                    for (const k of Array.from(vault.keys())) {
                        if (k.startsWith(prefix)) vault.delete(k);
                    }
                    return { ok: true };
                }
                const fk = fullKey(args.namespace, args.key);
                if (command === "has") {
                    return { exists: vault.has(fk) };
                }
                if (command === "del") {
                    vault.delete(fk);
                    return { ok: true };
                }
                if (command === "set") {
                    const value = typeof args.value === "string" ? args.value : "";
                    if (!subtle) {
                        throw new Error("WebCrypto AES-GCM requerido para secure_storage");
                    }
                    const k = await getSessionKey();
                    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
                    const ct = new Uint8Array(
                        await subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(value)),
                    );
                    vault.set(fk, { iv, ct });
                    return { ok: true };
                }
                if (command === "get") {
                    const entry = vault.get(fk);
                    if (!entry || !subtle) return { value: null };
                    const k = await getSessionKey();
                    const pt = await subtle.decrypt(
                        { name: "AES-GCM", iv: entry.iv as BufferSource },
                        k,
                        entry.ct as BufferSource,
                    );
                    return { value: dec.decode(pt) };
                }
                throw new Error(`comando secure_storage desconocido: ${command}`);
            };
            run().then(
                (out) => reply.ok(JSON.stringify(out)),
                (err) => reply.err("internal", err instanceof Error ? err.message : String(err)),
            );
        },
    });
}

registerSecureStorageWebModule();
