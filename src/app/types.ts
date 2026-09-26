// Modelo público de aplicación (U16, ADR-0070).
//
// Un AppDefinition es lo que la app entrega al target: documento estático
// (UIResult) o app routed (router + routes + handlers). Los targets no
// cablean ScreenHost/reconciler/backend a mano — llaman mountEmbeddedApp
// (DOM-free) o mountWebApp (./web) con la definición y sus HostServices.

import type { RouteEntry } from "../router/types";
import type { AppResult } from "../router/screen-host";
import type { I18n, I18nHostInfo, MessageTable } from "../i18n/index";
import type { ModuleEntry, NativeModuleDef } from "../native/module";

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
/**
 * Estado declarado por la app para persistencia de proceso
 * (U21/ADR-0075). save() corre tras cada commit de navegación; el
 * valor viaja al host y puede sobrevivir a un force-stop — DEBE ser
 * JSON-serializable. restore() recibe el valor tras reconstruir el
 * stack. Las pantallas con estado propio usan router.saveState —
 * viaja por entry en nav.stack[].state.
 */
export interface AppStateContract {
    save(): unknown;
    restore(state: unknown): void;
}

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
    /**
     * i18n (U20/ADR-0074): declaración de la app — `messages` y
     * `fallbackLocale`; `hostInfo` es explícito opcional (tests, host
     * sin módulo). mount* crea el servicio en `handle.i18n`:
     *  - web: sintetiza hostInfo desde navigator si falta.
     *  - embedded: negocia vía módulo nativo "i18n" (locales + tz del
     *    sistema) — `ready` cubre la negociación; sin módulo cae al
     *    fallback declarado (la app nunca se queda sin texto).
     * El formateo NO delega en Intl del host — es JS puro sobre el
     * perfil: idéntico por locale en todos los motores y plataformas.
     * PROVISIONAL: este campo es acoplamiento framework→dominio —
     * pendiente de eliminar al extraer i18n a paquete propio
     * (docs/deuda/i18n-libreria-separada.md).
     */
    i18n?: {
        messages?: MessageTable;
        fallbackLocale?: string;
        hostInfo?: I18nHostInfo;
    };
    /**
     * Estado declarado (U21/ADR-0075): solo embedded — el mount
     * serializa {nav, app:state.save()} al módulo host "state" tras cada
     * commit de nav y lo restaura si la activity se recrea tras muerte
     * de proceso. Sin declarar, nav igualmente persiste (contrato del
     * framework); `state` cubre el estado global de la app.
     */
    state?: AppStateContract;
    /**
     * Módulos nativos declarados por la app (ADR-0076, spec
     * docs/propuestas/modulos-nativos.md §8):
     *  - `required`: ausente en el host (o fuera de `platforms`) → el
     *    mount aborta — `ready` rechaza con `module_not_found` y la
     *    sesión se cierra (nada visible se commitea).
     *  - `optional`: ausente → `handle.modules.<name>` entrega el
     *    sentinel `{status:"unavailable", reason:"capability"}` — la
     *    app consulta capability antes de usarlo. Nunca null implícito.
     * La verificación corre vía handshake del canal de control
     * (`__elur_module_ctl`) — un host sin ctl no puede probar módulos y
     * los required fallan cerrados. Web no tiene registry: required
     * rechaza el mount igual que en embedded y optional entrega el
     * sentinel `unavailable`.
     */
    modules?: {
        required?: NativeModuleDef[];
        optional?: NativeModuleDef[];
    };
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
    /** Servicio i18n del mount (services.i18n declarado) — null si la
     *  app no lo pidió. */
    i18n: I18n | null;
    /**
     * Resultado de la negociación de `services.modules` (ADR-0076):
     * `ModuleHandle` vivo o sentinel `{status:"unavailable"}` por nombre
     * de módulo — nunca null implícito. Se puebla cuando el handshake
     * resuelve (antes de que `ready` lo haga); un mount abortado por
     * required ausente entrega el mapa con los sentinels correspondientes.
     */
    modules: Record<string, ModuleEntry>;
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
