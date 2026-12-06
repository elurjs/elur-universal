// @elurjs/secure-storage — almacenamiento cifrado de credenciales y tokens
// respaldado por el SO (ADR-0242):
//   - Android: Android Keystore (AES-256-GCM) + SharedPreferences dedicado
//   - Linux:   Secret Service / libsecret (`secret-tool`) con fallback 0600
//   - Windows: Credential Manager (`CredWriteW`/`CredReadW`/`CredDeleteW`)
//   - Web:     WebCrypto AES-256-GCM en memoria (nunca texto plano en localStorage)

import type {
    ModuleEntry,
    ModuleHandle,
    NativeModuleDef,
} from "@elurjs/universal/native";
import {
    declareModule,
    NATIVE_ABI_VERSION,
    resolveModule,
} from "@elurjs/universal/native";

export const SECURE_STORAGE_MODULE = "secure_storage";

export const secureStorageModuleDef: NativeModuleDef = {
    name: SECURE_STORAGE_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["secure-storage"],
    platforms: ["android", "web", "linux", "windows"],
    fallback: { web: "./src/web.ts" },
    commands: {
        get: {
            input: { key: "string", namespace: "string?" },
            output: { value: "string|null" },
        },
        set: {
            input: { key: "string", value: "string", namespace: "string?" },
            output: { ok: "boolean" },
        },
        del: {
            input: { key: "string", namespace: "string?" },
            output: { ok: "boolean" },
        },
        has: {
            input: { key: "string", namespace: "string?" },
            output: { exists: "boolean" },
        },
        clear: {
            input: { namespace: "string?" },
            output: { ok: "boolean" },
        },
        info: {
            input: {},
            output: { backend: "string", hardwareBacked: "boolean" },
        },
    },
};

declareModule(secureStorageModuleDef);

export type SecureStorageOptions = {
    /** Prefijo lógico para aislar secretos por servicio/tenant (default: `"default"`). */
    namespace?: string;
};

export type SecureStorage = {
    readonly backend: string;
    readonly hardwareBacked: boolean;
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    del(key: string): Promise<void>;
    has(key: string): Promise<boolean>;
    clear(): Promise<void>;
};

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

function validateKey(key: string): void {
    if (typeof key !== "string" || key.length === 0 || key.length > 256) {
        throw new Error("[elur/secure-storage] key inválida (1..256 chars)");
    }
}

/**
 * Abre una instancia de `SecureStorage` sobre el módulo nativo negociado.
 * Si el módulo no está disponible en la plataforma actual, devuelve `null`
 * (fail-closed: nunca degrada silenciosamente a almacenamiento en texto plano).
 */
export async function createSecureStorage(
    entry?: ModuleEntry | ModuleHandle | null,
    opts?: SecureStorageOptions,
): Promise<SecureStorage | null> {
    if (entry === undefined) entry = resolveModule(SECURE_STORAGE_MODULE);
    if (!entry || !isHandle(entry)) return null;
    const ns = opts?.namespace ?? "default";
    let backend = "unknown";
    let hardwareBacked = false;
    try {
        const info = (await entry.invoke("info", {})) as
            | { backend?: unknown; hardwareBacked?: unknown }
            | null;
        if (info && typeof info.backend === "string") backend = info.backend;
        if (info && typeof info.hardwareBacked === "boolean") hardwareBacked = info.hardwareBacked;
    } catch {
        // info opcional en mocks mínimos
    }

    return {
        backend,
        hardwareBacked,
        get: async (key) => {
            validateKey(key);
            const r = (await entry!.invoke("get", { key, namespace: ns })) as { value?: unknown } | null;
            return r && typeof r.value === "string" ? r.value : null;
        },
        set: async (key, value) => {
            validateKey(key);
            if (typeof value !== "string") {
                throw new Error("[elur/secure-storage] value debe ser string");
            }
            await entry!.invoke("set", { key, value, namespace: ns });
        },
        del: async (key) => {
            validateKey(key);
            await entry!.invoke("del", { key, namespace: ns });
        },
        has: async (key) => {
            validateKey(key);
            const r = (await entry!.invoke("has", { key, namespace: ns })) as { exists?: unknown } | null;
            return Boolean(r?.exists);
        },
        clear: async () => {
            await entry!.invoke("clear", { namespace: ns });
        },
    };
}

/** Crea un almacén seguro en memoria para tests unitarios (sin depender de host). */
export function createMemorySecureStorage(): SecureStorage {
    const map = new Map<string, string>();
    return {
        backend: "memory-test",
        hardwareBacked: false,
        get: async (k) => (validateKey(k), map.get(k) ?? null),
        set: async (k, v) => { validateKey(k); map.set(k, v); },
        del: async (k) => { validateKey(k); map.delete(k); },
        has: async (k) => (validateKey(k), map.has(k)),
        clear: async () => { map.clear(); },
    };
}
