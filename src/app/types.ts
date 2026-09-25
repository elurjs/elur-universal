// Modelo público de aplicación (U16, ADR-0070).
//
// Un AppDefinition es lo que la app entrega al target: documento estático
// (UIResult) o app routed (router + routes + handlers). Los targets no
// cablean ScreenHost/reconciler/backend a mano — llaman mountEmbeddedApp
// (DOM-free) o mountWebApp (./web) con la definición y sus HostServices.

import type { RouteEntry } from "../router/types";
import type { AppResult } from "../router/screen-host";

/** Definición de app consumible por cualquier target. `"router" in app`
 *  discrimina la variante routed; en caso contrario es un documento. */
export type AppDefinition = AppResult;

/**
 * Servicios que el target/host aporta al mount — el composition root
 * público declara capacidades en vez de cablearlas a mano (V17).
 *
 * Cada campo coincide con la opción homónima de createScreenHost;
 * mount* los pasa tal cual. `nativeList` NO está aquí: la cap la
 * declara el host en versions().caps (ADR-0054) y el mount la lee.
 */
export interface HostServices {
    /** Loader por entry en navegación SPA (R3.6): rutas con
     *  meta.hasLoader fetchean su data al montar. */
    loadData?: (args: {
        url: string;
        params: Record<string, string | string[]>;
        query: Record<string, string>;
        dataPath?: string;
    }) => Promise<unknown>;
    /** Importer para meta.layouts (paths de kit) — ADR-0019. */
    importer?: (path: string) => Promise<unknown>;
    /** Error async de pantalla (V08): loadData/importer/factory.
     *  Sin handler: console.error. */
    onError?: (err: unknown, entry?: RouteEntry) => void;
    /** Factory que no devuelve UIResult (página kit) — el host decide. */
    onDelegate?: (entry: RouteEntry) => void;
    /** Data SSR de la entry servida (script elur-data) + su URL. */
    data?: unknown;
    dataUrl?: string;
    /** URL inicial del router; default "/" (embedded) o
     *  location.pathname+search (web). */
    initialUrl?: string;
}

/** Handle devuelto por mount*: expone la sesión montada al caller. */
export interface MountHandle {
    /** ScreenHost cuando la app es routed; null en documento estático. */
    screenHost: {
        dispose(): void;
        settled(): Promise<void>;
        readonly topEntry: RouteEntry | null;
        popPreview(): { prevId: number; topId: number } | null;
        cancelPopPreview(): void;
    } | null;
    /**
     * Resuelve cuando la navegación inicial commiteó Y la primera
     * pantalla terminó de montar (push + settled). `settled()` solo
     * cubre renders ya encolados — llamado antes de que el sync del
     * effect arranque resuelve vacío; `ready` es el contrato.
     */
    ready: Promise<void>;
}

/**
 * Valida una AppDefinition en authoring: fail-fast aquí, no dentro del
 * mount. Devuelve la misma definición (identity) para `export default`.
 */
export function defineApp(app: AppDefinition): AppDefinition {
    if ("router" in app) {
        if (!app.router || !Array.isArray(app.routes)) {
            throw new Error(
                "[elur] defineApp: app routed requiere router + routes");
        }
    } else if (!app.document) {
        throw new Error(
            "[elur] defineApp: documento requiere `document` (UIResult)");
    }
    return app;
}
