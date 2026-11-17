// Router Universal — tipos core (§12) · CONTRATO CONGELADO v1
// DOM-free: cero imports de plataforma. Corre en V8, QuickJS-ng y Hermes.

// ShellKind y TransitionSpec viven en sus contratos canónicos
// (ir/schema y transport/format) — aquí solo se consumen.
import type { ShellKind } from "../ir/schema";
import type { TransitionSpec } from "../transport/format";

// Tabla de rutas

export type ScreenModule = {
    default: unknown;
    [key: string]: unknown;
};

export type GuardResult = true | false | { redirect: string; query?: Record<string, string> };

export type Guard = (ctx: { to: RouteMatch; from: RouteMatch | null }) => GuardResult | Promise<GuardResult>;

export type RouteLoaderCtx = {
    url: string;
    params: Record<string, string | string[]>;
    query: Record<string, string>;
};

export type RouteRecord = {
    path: string;                                   // '/', '/items/:id', '*', '/blog/:slug*'
    component?: () => Promise<ScreenModule>;         // lazy, siempre
    /** Loader universal (`page.data.ts`): corre en SSR, Web SPA y nativo. */
    loader?: (ctx: RouteLoaderCtx) => unknown | Promise<unknown>;
    /** Pantalla skeleton opcional mostrada mientras resuelve el loader. */
    loading?: (ctx: any) => unknown;
    /** Error boundary por ruta cuando falla el loader o la factory. */
    error?: (ctx: any) => unknown;
    shell?: string;                                 // id de shell
    parent?: string;                                // para stack sintético (deep links)
    beforeEnter?: Guard;
    redirect?: string;
    meta?: Record<string, unknown>;
    /** Catch-all opcional (equivalente a [[...slug]] de elur-kit). */
    optionalCatchAll?: boolean;
};

export type ShellTab = {
    id: string;
    icon?: string;
    label: string;
};

export type ShellDef = {
    id: string;
    kind: ShellKind;
    tabs?: ShellTab[];
    /** ADR-0133 — quién dibuja la barra del shell. `"native"` (default):
     *  BottomNavigationView en Android, `<nav>` en web. `"none"`: la app
     *  la dibuja con `router.activeTab`/`router.setTab` — la semántica de
     *  tabs (stacks por tab preservados) se mantiene. */
    chrome?: "native" | "none";
};

// Estado de navegación (signals)

export type RouteMatch = {
    path: string;                                   // '/items/:id'  (patrón)
    url: string;                                    // '/items/42'   (concreta)
    params: Record<string, string | string[]>;      // string para :param, string[] para :slug*
    query: Record<string, string>;
    meta?: Record<string, unknown>;
};

export type RouteEntry = {
    id: string;                                     // estable y monotónico; clave del reciclaje
    // y de las ops nav-*
    match: RouteMatch;
    stateSnapshot?: unknown;                        // estado de pantalla preservado
    /** ADR-0148 — posiciones de scroll del entry: los scrolleables con
     *  `id` de autoría (scroll-view / list) escriben aquí su `y` lógica
     *  mientras la pantalla vive; `snapshotNavStack` lo serializa como
     *  `scroll` del entry y `restoreNavStack` lo siembra de vuelta — el
     *  mismo objeto sirve de mapa de restore y de sink vivo. */
    scrollPositions?: Record<string, number>;
    /** ADR-0149 — caja del foco recordado del entry: el reconciler
     *  escribe el `id` de autoría del último nodo enfocado; el snapshot
     *  lo serializa como `focus` y restore lo resiembra — el mismo
     *  objeto sirve de mapa de restore y de sink vivo. */
    focusSlot?: { nodeId?: string };
};

// Payload de navegación SSR → cliente (elur-nav-state)
// CONTRATO v1 (decisión M0.2): emitido por resolveSSR (§12); el cliente
// lo hidrata con signals reactivas — deuda de Phase 1/2 (ver §20 v4.1).

export const NAV_STATE_VERSION = 1;

/**
 * ADR-0151 — piso de la ventana aceptable: readers aceptan
 * [NAV_STATE_MIN_VERSION, NAV_STATE_VERSION]; fuera de ella el payload
 * degrada a mount frío (un HTML cacheado con nav-state de otra build no
 * puede re-sembrar el stack). Campos aditivos no bumpan v; el bump es
 * ruptura y MIN sube a la última versión ilegible + 1.
 */
export const NAV_STATE_MIN_VERSION = 1;

export type NavStatePayload = {
    v: number;                                      // ventana [MIN..NAV_STATE_VERSION]
    url: string;                                    // URL resuelta post-redirects
    stack: Array<{
        entryId: string;
        path: string;                               // patrón
        params: Record<string, string | string[]>;
        query: Record<string, string>;
        stateSnapshot?: unknown;
    }>;
    activeShellId?: string;
    activeTab?: string;
};

// Contrato A — HistoryAdapter (la plataforma le HABLA al router)

export type HistoryIntent = {
    type: "push" | "back" | "goto";
    url?: string;
    /** goto (R3.7): popstate con índice — id del entry destino en el
     *  stack (back/forward/go(n) reales, no un pop ciego). */
    entryId?: string;
};

export interface HistoryAdapter {
    /** Empezar a escuchar eventos de plataforma (popstate, hw back, deep links). */
    start(emit: (intent: HistoryIntent) => void): void;
    /** El router notifica commits para que el adapter sincronice su mundo. */
    onCommit(entry: RouteEntry, action: "push" | "replace" | "pop"): void;
    /** Un guard rechazó un back/popstate: restaurar la URL visible. */
    revert(url: string): void;
    dispose(): void;
}

// Contrato B — NavExecutor (la plataforma OBEDECE al router)

export interface NavExecutor {
    /** Aplicar una op de navegación semántica. */
    applyNav(op: NavOp): void;
    /** Materializar un nodo shell en la plataforma. */
    mountShell(shell: ShellDef): void;
}

export type NavOp =
    | { op: "nav-push"; shellId: string; entryId: string; transition?: TransitionSpec }
    | { op: "nav-pop"; shellId: string; entryId: string; transition?: TransitionSpec }
    | { op: "nav-replace"; shellId: string; fromId: string; toId: string; transition?: TransitionSpec };

// Configuración del router

export type RouterConfig = {
    routes: RouteRecord[];
    shells?: ShellDef[];
    /** Timeout por defecto para guards async (ms). Default: 5000. */
    guardTimeout?: number;
    /** Límite de cadena de redirects. Default: 10. */
    maxRedirects?: number;
};
