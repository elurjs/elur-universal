// src/sdui/permissions.ts — contrato declarativo de permisos del core para
// SDUI v2 y A2UI v1.0 (ADR-0242). 100% DOM-free y sin código nativo:
// define vocabulario estándar, precondiciones (`requiresPermission`), intents
// (`permission: { action, name, statusSignal, abortIfDenied }`) y el puente
// `PermissionEvaluator` que implementa el paquete opcional `@elurjs/permissions`.

export const STANDARD_PERMISSIONS = [
    "location",
    "location_precise",
    "location_background",
    "camera",
    "microphone",
    "notifications",
    "photos",
    "contacts",
    "calendar",
    "bluetooth",
] as const;

export type StandardPermissionName = (typeof STANDARD_PERMISSIONS)[number];
export type PermissionName = StandardPermissionName | (string & {});

export type PermissionStatus =
    | "granted"
    | "denied"
    | "permanently_denied"
    | "prompt"
    | "restricted"
    | "unavailable";

export type PermissionActionKind = "check" | "request" | "openSettings";

export interface PermissionIntentSpec {
    action: PermissionActionKind;
    /** Nombre lógico del permiso (requerido para `check` y `request`). */
    name?: PermissionName;
    /** Signal donde escribir el `PermissionStatus` resultante (opcional). */
    statusSignal?: string;
    /** Si es `true` y el permiso no queda `"granted"`, aborta el resto del `do`-block. */
    abortIfDenied?: boolean;
}

export interface PermissionRequirement {
    permission: PermissionName;
    /** `"request"` (default): verifica y pide al SO si hace falta; `"check"`: solo consulta. */
    mode?: "request" | "check";
    /** JSON Pointer donde escribir el `PermissionStatus` resultante (ej. `"/perms/camera"`). */
    statusPath?: string;
    /** Mensaje opcional cuando el permiso es denegado (se escribe en `${statusPath}Message` si hay `statusPath`). */
    deniedMessage?: string;
}

export interface PermissionEvaluationResult {
    readonly allowed: boolean;
    readonly status: PermissionStatus;
    readonly deniedMessage?: string;
}

export interface PermissionEvaluator {
    check(permission: string): Promise<PermissionStatus>;
    request(permission: string): Promise<PermissionStatus>;
    openSettings?(): Promise<boolean>;
}

let ambientEvaluator: PermissionEvaluator | null = null;

/** Registra el evaluador de permisos activo (invocado automáticamente por `@elurjs/permissions`). */
export function registerPermissionEvaluator(evaluator: PermissionEvaluator | null): void {
    ambientEvaluator = evaluator;
}

/** Devuelve el evaluador de permisos registrado o `null` si `@elurjs/permissions` no está instalado. */
export function getPermissionEvaluator(): PermissionEvaluator | null {
    return ambientEvaluator;
}

/** Normaliza una declaración `requiresPermission` de A2UI/SDUI (string o objeto). */
export function normalizePermissionRequirement(raw: unknown): PermissionRequirement | null {
    if (typeof raw === "string" && raw.trim().length > 0) {
        return { permission: raw.trim(), mode: "request" };
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.permission !== "string" || o.permission.trim().length === 0) return null;
    const mode = o.mode === "check" ? "check" : "request";
    let statusPath = typeof o.statusPath === "string" && o.statusPath.trim().length > 0
        ? o.statusPath.trim()
        : undefined;
    if (statusPath && !statusPath.startsWith("/")) statusPath = "/" + statusPath;
    const deniedMessage = typeof o.deniedMessage === "string" ? o.deniedMessage : undefined;
    return {
        permission: o.permission.trim(),
        mode,
        ...(statusPath ? { statusPath } : {}),
        ...(deniedMessage ? { deniedMessage } : {}),
    };
}

/**
 * Evalúa una precondición `PermissionRequirement` contra el evaluador activo.
 * Fail-closed: sin evaluador instalado (`@elurjs/permissions`), retorna `unavailable` y `allowed: false`.
 */
export async function evaluatePermissionRequirement(
    req: PermissionRequirement,
    evaluator?: PermissionEvaluator | null,
): Promise<PermissionEvaluationResult> {
    const ev = evaluator !== undefined ? evaluator : ambientEvaluator;
    if (!ev) {
        return {
            allowed: false,
            status: "unavailable",
            ...(req.deniedMessage ? { deniedMessage: req.deniedMessage } : {}),
        };
    }
    let status = await ev.check(req.permission);
    if (status === "granted") {
        return { allowed: true, status };
    }
    if (req.mode !== "check" && status !== "permanently_denied" && status !== "restricted" && status !== "unavailable") {
        status = await ev.request(req.permission);
    }
    const allowed = status === "granted";
    return {
        allowed,
        status,
        ...(!allowed && req.deniedMessage ? { deniedMessage: req.deniedMessage } : {}),
    };
}
