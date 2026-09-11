// ─────────────────────────────────────────────────────────────────────
// Router Universal — Tabla de rutas (§12) · CONTRATO v1
// defineRoutes / defineShells: única fuente de verdad compartida por
// todos los targets (web, Android, iOS, desktop).
// ─────────────────────────────────────────────────────────────────────

import type { RouteRecord, ShellDef } from "./types";

/** Define la tabla de rutas. Valida paths básicos. */
export function defineRoutes(routes: RouteRecord[]): RouteRecord[] {
    validateRoutes(routes);
    return routes;
}

/** Define los shells de la app. */
export function defineShells(shells: ShellDef[]): ShellDef[] {
    validateShells(shells);
    return shells;
}

function validateRoutes(routes: RouteRecord[]): void {
    const seen = new Map<string, string>();
    for (const r of routes) {
        // Detección de duplicados
        const existing = seen.get(r.path);
        if (existing) {
            throw new Error(
                `[elur-router] Ruta duplicada: "${r.path}" definida múltiples veces`,
            );
        }
        seen.set(r.path, r.path);

        // Wildcard solo como segmento final
        const segments = r.path.split("/").filter(Boolean);
        for (let i = 0; i < segments.length; i++) {
            if (segments[i] === "*" && i !== segments.length - 1) {
                throw new Error(
                    `[elur-router] Wildcard '*' solo válido como segmento final en "${r.path}"`,
                );
            }
        }
    }
}

function validateShells(shells: ShellDef[]): void {
    const seen = new Set<string>();
    for (const s of shells) {
        if (seen.has(s.id)) {
            throw new Error(`[elur-router] Shell duplicado: "${s.id}"`);
        }
        seen.add(s.id);

        if (s.kind === "tabs" && (!s.tabs || s.tabs.length === 0)) {
            throw new Error(`[elur-router] Shell tabs "${s.id}" sin tabs definidos`);
        }
    }
}
