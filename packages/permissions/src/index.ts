// @elurjs/permissions — capa programática universal de permisos del SO
// (Android, Web, Linux, Windows) y puente automático hacia el motor
// declarativo interno de permisos en SDUI v2 y A2UI v1.0 (ADR-0242).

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
import {
    getPermissionEvaluator,
    registerPermissionEvaluator,
    STANDARD_PERMISSIONS,
    type PermissionEvaluator,
    type PermissionName,
    type PermissionStatus,
    type StandardPermissionName,
} from "@elurjs/universal/sdui";

export {
    getPermissionEvaluator,
    registerPermissionEvaluator,
    STANDARD_PERMISSIONS,
    type PermissionEvaluator,
    type PermissionName,
    type PermissionStatus,
    type StandardPermissionName,
};

export const PERMISSIONS_MODULE = "permissions";

export const permissionsModuleDef: NativeModuleDef = {
    name: PERMISSIONS_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["permissions"],
    platforms: ["android", "web", "linux", "windows"],
    fallback: { web: "./src/web.ts" },
    commands: {
        check: {
            input: { permission: "string" },
            output: { status: "string" },
        },
        request: {
            input: { permission: "string" },
            output: { status: "string" },
        },
        openSettings: {
            input: {},
            output: { opened: "boolean" },
        },
    },
};

declareModule(permissionsModuleDef);

const VALID_STATUSES: ReadonlySet<string> = new Set<PermissionStatus>([
    "granted",
    "denied",
    "permanently_denied",
    "prompt",
    "restricted",
    "unavailable",
]);

function normalizeStatus(raw: unknown): PermissionStatus {
    return typeof raw === "string" && VALID_STATUSES.has(raw)
        ? (raw as PermissionStatus)
        : "unavailable";
}

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

function getHandle(entry?: ModuleEntry | ModuleHandle | null): ModuleHandle | null {
    const resolved = entry !== undefined ? entry : resolveModule(PERMISSIONS_MODULE);
    if (!resolved || !isHandle(resolved)) return null;
    return resolved;
}

function assertPermissionName(permission: string): string {
    if (typeof permission !== "string" || permission.trim().length === 0) {
        throw new Error("[elur/permissions] permission inválida (string no vacío requerido)");
    }
    return permission.trim();
}

/**
 * Consulta el estado actual de un permiso del SO sin disparar diálogo nativo.
 * Fail-closed: si el módulo nativo no está registrado en la plataforma, devuelve `"unavailable"`.
 */
export async function checkPermission(
    permission: PermissionName,
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<PermissionStatus> {
    const name = assertPermissionName(permission);
    const handle = getHandle(entry);
    if (!handle) return "unavailable";
    try {
        const res = (await handle.invoke("check", { permission: name })) as { status?: unknown } | null;
        return normalizeStatus(res?.status);
    } catch {
        return "unavailable";
    }
}

/**
 * Solicita un permiso al usuario mediante el diálogo del SO (si aún no está concedido ni bloqueado).
 * Fail-closed: si el módulo nativo no está registrado, devuelve `"unavailable"`.
 */
export async function requestPermission(
    permission: PermissionName,
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<PermissionStatus> {
    const name = assertPermissionName(permission);
    const handle = getHandle(entry);
    if (!handle) return "unavailable";
    try {
        const res = (await handle.invoke("request", { permission: name })) as { status?: unknown } | null;
        return normalizeStatus(res?.status);
    } catch {
        return "unavailable";
    }
}

/** Consulta múltiples permisos en paralelo y retorna un mapa `permiso -> PermissionStatus`. */
export async function checkPermissions<T extends PermissionName>(
    permissions: readonly T[],
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<Record<T, PermissionStatus>> {
    const pairs = await Promise.all(
        permissions.map(async (p) => [p, await checkPermission(p, entry)] as const),
    );
    return Object.fromEntries(pairs) as Record<T, PermissionStatus>;
}

/**
 * Solicita múltiples permisos secuencialmente (evita solapar diálogos modales del SO
 * en Android/Web) y retorna un mapa `permiso -> PermissionStatus`.
 */
export async function requestPermissions<T extends PermissionName>(
    permissions: readonly T[],
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<Record<T, PermissionStatus>> {
    const out = {} as Record<T, PermissionStatus>;
    for (const p of permissions) {
        out[p] = await requestPermission(p, entry);
    }
    return out;
}

/** Abre la pantalla de Ajustes de la aplicación en el SO (útil tras `"permanently_denied"`). */
export async function openAppSettings(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<boolean> {
    const handle = getHandle(entry);
    if (!handle) return false;
    try {
        const res = (await handle.invoke("openSettings", {})) as { opened?: unknown } | null;
        return res?.opened === true;
    } catch {
        return false;
    }
}

/**
 * Crea un `PermissionEvaluator` compatible con el motor declarativo de SDUI v2 y A2UI v1.0.
 * Si no se pasa `entry`, resuelve dinámicamente `resolveModule("permissions")` en cada llamada.
 */
export function createPermissionEvaluator(
    entry?: ModuleEntry | ModuleHandle | null,
): PermissionEvaluator {
    return {
        check: (permission) => checkPermission(permission, entry),
        request: (permission) => requestPermission(permission, entry),
        openSettings: () => openAppSettings(entry),
    };
}

export interface MemoryPermissionEvaluator extends PermissionEvaluator {
    /** Actualiza el estado de un permiso (ej. simular concesión en Ajustes del SO). */
    setStatus(permission: PermissionName, status: PermissionStatus): void;
    /** Inspección del estado actual almacenado en memoria. */
    getStatus(permission: PermissionName): PermissionStatus;
    /** Historial ordenado de llamadas (`check` | `request` | `openSettings`) para aserciones en tests. */
    readonly calls: Array<{ action: "check" | "request" | "openSettings"; permission?: string }>;
}

/**
 * Crea un evaluador en memoria determinista para tests unitarios, SSR o entornos simulados.
 */
export function createMemoryPermissionEvaluator(
    initial?: Partial<Record<PermissionName, PermissionStatus>>,
    opts?: {
        onRequest?: (permission: string, current: PermissionStatus) => PermissionStatus;
        onOpenSettings?: () => boolean;
    },
): MemoryPermissionEvaluator {
    const state = new Map<string, PermissionStatus>();
    if (initial) {
        for (const [k, v] of Object.entries(initial)) {
            if (v) state.set(k, v);
        }
    }
    const calls: MemoryPermissionEvaluator["calls"] = [];
    return {
        calls,
        setStatus(permission, status) {
            state.set(permission, status);
        },
        getStatus(permission) {
            return state.get(permission) ?? "prompt";
        },
        async check(permission) {
            calls.push({ action: "check", permission });
            return state.get(permission) ?? "prompt";
        },
        async request(permission) {
            calls.push({ action: "request", permission });
            const cur = state.get(permission) ?? "prompt";
            if (cur === "granted" || cur === "permanently_denied" || cur === "restricted" || cur === "unavailable") {
                return cur;
            }
            const next = opts?.onRequest ? opts.onRequest(permission, cur) : "granted";
            state.set(permission, next);
            return next;
        },
        async openSettings() {
            calls.push({ action: "openSettings" });
            return opts?.onOpenSettings ? opts.onOpenSettings() : true;
        },
    };
}

// Auto-registro en el motor declarativo del core (`@elurjs/universal/sdui`):
// basta importar `@elurjs/permissions` para que SDUI `permission`, A2UI
// `requiresPermission`, `onMount`, `onFocus` y `requestPermission` resuelvan
// contra el módulo nativo del host actual.
registerPermissionEvaluator(createPermissionEvaluator());
