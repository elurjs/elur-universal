// ScreenHost — glue router → reconciler (DOM-free)
// Modelo: un shell node persistente (id=1 → container en Android, div en
// web) del que cuelgan las pantallas como hijas. Cada RouteEntry vivo tiene
// su reconciler con idMap COMPARTIDO (ids únicos por pantalla).
// Semántica ADR-0002: pop = detach (remove-child, el nodo y su estado se
// conservan); entry fuera del stack = destroy (dispose + delete-node).
// Shells nativos reales (TabBar/NavController) = siguiente paso Phase 1.

import { Owner, effect, runWithOwner } from "@elurjs/core/signals";
import { _pushComponentContext, _popComponentContext } from "@elurjs/core/context";
import {
    createLifecycleCollector,
    runWithLifecycleCollector,
    type ScreenLifecycleCollector,
} from "./lifecycle";
import type { Router } from "./router";
import type { RouteEntry, RouteRecord, ShellDef } from "./types";
import { NAV_STATE_VERSION } from "./types";
import type { DisplayOp, IdMap } from "../transport/format";
import { createIdMap, toId } from "../transport/format";
import { createReconciler } from "../reconciler/reconciler";
import type { UIResult } from "../ir/ui";
import { setLinkNavigator } from "../ir/ui";
import {
    clearOverlayHost, setOverlayHost,
    type OverlayHandle, type OverlayHostBinding, type OverlayMountOptions,
} from "../overlays";
import { resolveTransitionSpec } from "./transitions";

type Emit = (op: DisplayOp) => void;

/** ctx que recibe cada screen factory: params/query del match + router.
 *  `data` = loader data (SSR `elur-data` — el factory recibe la MISMA
 *  data que en servidor para regenerar signals con valores idénticos). */
export type ScreenCtx = {
    params: Record<string, string | string[]>;
    query: Record<string, string>;
    router: Router;
    data?: unknown;
    /** Estado restaurado al hacer pop/tab-switch — el stateSnapshot que
     * el entry destino guardó con `router.saveState()` antes de salir.
     * undefined en mounts frescos (push nunca restaura). */
    restored?: unknown;
    /**
     * Ownership de recursos de la pantalla (V02): la factory registra
     * aquí los disposers de lo que crea fuera del reconciler — effects
     * propios, timers, suscripciones a stores. Mueren con la entry.
     * Los effects que crea el reconciler (bindings, listas) se disponen
     * solos; esto cubre los que la app crea a mano dentro del factory.
     */
    onCleanup?: (fn: () => void) => void;
};

type ScreenInst = {
    entry: RouteEntry;
    reconciler: {
        dispose(): void;
        destroy(): void;
        idMap: IdMap;
        rootId: number;
        /** Contadores de recursos vivos (R1.6) — agregados por screenMetrics(). */
        metrics(): {
            nodes: number;
            lists: number;
            worklets: number;
            idMapEntries: number;
            handlers: number;
            effects: number;
        };
        /** ADR-0149 — re-enfoque tras re-attach (pop-back). */
        restoreFocus(): void;
        onDispose(fn: () => void): void;
    };
    rootId: number;
    /** Nombres de handler que la pantalla aportó al registry compartido —
     *  se liberan en destroy (los nombres hN son globalmente únicos). */
    handlerNames: string[];
    lifecycle: ScreenLifecycleCollector;
    mountedOnce: boolean;
    visible: boolean;
    activeEnterCleanups: Array<() => void>;
};

/** App con router (Contrato A): el composition root monta ScreenHost. */
export type RoutedApp = {
    router: Router;
    routes: RouteRecord[];
    shells?: ShellDef[];
    handlers: Record<string, (e?: unknown) => void>;
};

/** Unión que un entry de target puede montar: app routed o documento
 *  simple. `"router" in app` discrimina la rama. */
export type AppResult = UIResult | RoutedApp;

export function createScreenHost(opts: {
    router: Router;
    routes: RouteRecord[];
    emit: Emit;
    /** registry compartido de handlers (cada pantalla mergea el suyo). */
    handlers: Record<string, (e?: unknown) => void>;
    /** id del shell contenedor; default "main". */
    shellId?: string;
    /** defs de shells (kind + tabs) — se envían como props al backend. */
    shells?: ShellDef[];
    /**
     * Loader data serializada por el SSR (script `elur-data`). El SSR
     * corrió el loader SOLO de la entry top — este dato pertenece a la
     * entry cuya `match.url === dataUrl` y se consume una sola vez.
     * Sin `dataUrl` aplica a la primera entry renderizada (legado).
     */
    data?: unknown;
    /** URL a la que pertenece `data` (nav.current.url del payload SSR). */
    dataUrl?: string;
    /**
     * Loader por entry en navegación SPA (R3.6): rutas con
     * `meta.hasLoader` (kit page.data.ts) fetchean su data al montar —
     * el loader es código de servidor, así que el hook lo resuelve el
     * backend (web: GET /__elur-js/data; nativo: sin hook → undefined,
     * los loaders son concepto SSR). Devuelve el `data` del factory ctx.
     */
    loadData?: (args: {
        url: string;
        params: Record<string, string | string[]>;
        query: Record<string, string>;
        dataPath?: string;
    }) => Promise<unknown>;
    /**
     * Importer para `record.meta.layouts` (kit paths). El SSR compone
     * layouts con el MISMO orden (ADR-0019) — sin esto, el árbol
     * hidratado no coincide con el servido y la adopción reordena mal.
     */
    importer?: (path: string) => Promise<unknown>;
    /**
     * Factory que no devuelve UIResult (página `html`` de kit bajo el
     * mismo file-based routing) — el host decide: web hace
     * `location.assign(url)` (navegación de documento), nativo la
     * ignora. La entry queda committed pero sin instancia.
     */
    onDelegate?: (entry: RouteEntry) => void;
    /**
     * Error de una fuente asíncrona de pantalla (V08): `loadData` que
     * lanza (HTTP !ok, red, loader reventado) llega aquí con la entry —
     * la pantalla monta degradada con `ctx.data === undefined`. Los
     * errores de importer/factory también se reportan antes de
     * propagarse por sync(). Sin handler: console.error.
     */
    onError?: (err: unknown, entry?: RouteEntry) => void;
    /**
     * ADR-0054 — el host declara la cap "native-list" (ops de lista a
     * nivel item). Se propaga a cada reconciler de pantalla; sin ella
     * las listas usan el path JS (ventana + pool estructural).
     */
    nativeList?: boolean;
    /** ADR-0123 — cap "skia", propagada a cada reconciler de pantalla. */
    skia?: boolean;
    /** ADR-0133 — apertura de `href` externos (Android: app del sistema).
     *  Ausente en web: el navegador navega el `<a>` por sí mismo. */
    openUrl?: (url: string) => void;
    /** ADR-0200 — notifica al host nativo si hay interceptores de Back activos
     *  (habilita OnBackPressedCallback en raíz en Android 16 y Escape en Linux). */
    onBackInterceptChange?: (active: boolean) => void;
}) {
    const { router, routes, emit, handlers } = opts;
    // ADR-0133: `href` sin `@press` → URL interna al router, externa al
    // sistema. Una app tiene un ScreenHost: el último instalado gana.
    setLinkNavigator((href) => {
        if (/^\/(?!\/)/.test(href) || href.charAt(0) === "?") void router.push(href);
        else opts.openUrl?.(href);
    });
    const shellKey = opts.shellId ?? "main";
    const idMap: IdMap = createIdMap();
    const shellId = toId(idMap, `shell-${shellKey}`);   // id=1: container/shell
    const shellDef = (opts.shells ?? []).find((s) => s.id === shellKey);

    // La data SSR (elur-data) pertenece a una sola entry (la servida) —
    // se consume la primera vez que una entry la reclama (R3.6).
    let ssrDataConsumed = false;
    const instances = new Map<string, ScreenInst>();
    // Entries detached por tab switch: viven fuera del stack (detachedByTab
    // del router) — no se destruyen aunque no estén en stack.
    const detachedEntries = new Set<string>();
    let topEntry: RouteEntry | null = null;
    let prevStackLen = 0;
    // Renders en vuelo: router.push NO espera al sync() async — la
    // hidratación (y tests) necesitan `settled()` antes de flushSync.
    const pending = new Set<Promise<unknown>>();
    // Un renderEntry por entry: dos syncs concurrentes con el mismo top
    // comparten la promesa (sin ella cada una renderizaría y la segunda
    // sobrescribiría la instancia de la primera sin dispose).
    const inFlight = new Map<string, Promise<ScreenInst | null>>();
    // V03 — sesión cerrada: dispose() invalida renders en vuelo y todo
    // emit posterior se descarta. Un import/factory/loader que resuelve
    // tras el cierre NO puede mutar el backend ni dejar recursos vivos.
    let closed = false;

    const reportError = (err: unknown, entry?: RouteEntry) => {
        if (opts.onError) {
            try { opts.onError(err, entry); } catch { /* hook de app */ }
        } else if (typeof console !== "undefined") {
            console.error("[screen-host] error de pantalla:", err);
            console.error("[screen-host] stack:", (err as Error)?.stack ?? "—");
        }
    };

    // Shell persistente: create + props (shell def → materialización nativa)
    // + insert en el host (parentId=0 = sentinel del backend; en Android
    // id=1 ya ES el container y el insert no-op).
    emit({ op: "create-node", id: shellId, type: "shell" });
    if (shellDef) {
        emit({
            op: "update-props",
            id: shellId,
            changedProps: { shell: shellDef },
        });
    }
    emit({ op: "insert-child", parentId: 0, childId: shellId, index: 0 });

    // Handlers de tabs: el backend nativo invoca __elur_tab:<tabId>
    for (const t of shellDef?.tabs ?? []) {
        handlers[`__elur_tab:${t.id}`] = () => router.setTab(t.id);
    }

    // ADR-0200 — gestión de overlays. Los hosts son LAZY: solo se
    // crean al abrir el primer overlay, para no alterar el árbol SSR
    // ni la adopción de hidratación. El módulo `src/overlays` solo
    // compone UIResult y delega aquí.
    let overlaySeq = 0;
    let modalDepth = 0;
    let overlayHostId: number | null = null;
    let toastHostId: number | null = null;
    const overlayCounts = new Map<number, number>();
    const openOverlays = new Set<OverlayHandle>();
    const backInterceptors: Array<() => boolean> = [];
    let lastBackActive = false;
    function syncBackIntercept(): void {
        const active = !closed && backInterceptors.length > 0;
        if (active === lastBackActive) return;
        lastBackActive = active;
        try { opts.onBackInterceptChange?.(active); } catch { /* hook host */ }
    }
    // Entries con pantalla actualmente montada en el shell (hijos DOM).
    // El preview de pop necesita el índice "bajo la top" entre los hijos
    // reales — no el índice de stack (los detached no ocupan posición).
    const attachedIds = new Set<string>();

    function ensureOverlayHost(kind: "modal" | "toast"): number {
        const existing = kind === "toast" ? toastHostId : overlayHostId;
        if (existing !== null) return existing;
        const id = toId(idMap,
            kind === "toast" ? "toast-host" : "overlay-host");
        const style = kind === "toast"
            ? {
                position: "absolute", left: 16, right: 16, bottom: 24,
                zIndex: 1001, display: "none", flexDirection: "column",
                gap: 8,
            }
            : {
                position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
                zIndex: 1000, display: "none", justifyContent: "center",
                alignItems: "center", padding: 24,
            };
        emit({ op: "create-node", id, type: "column" });
        emit({ op: "update-style", id, style: style as never });
        const index = attachedIds.size +
            (kind === "toast" && overlayHostId !== null ? 1 : 0);
        emit({ op: "insert-child", parentId: shellId, childId: id, index });
        if (kind === "toast") toastHostId = id;
        else overlayHostId = id;
        overlayCounts.set(id, 0);
        return id;
    }

    function topInst(): ScreenInst | null {
        if (!topEntry) return null;
        return instances.get(topEntry.id) ?? null;
    }

    function setBackgroundInert(inert: boolean): void {
        const inst = topInst();
        if (inst) {
            emit({
                op: "update-semantics", id: inst.rootId,
                semantics: { accessible: inert ? false : null },
            });
        }
    }

    function mountOverlay(
        result: UIResult, opts: OverlayMountOptions,
    ): OverlayHandle {
        const hostId = ensureOverlayHost(
            opts.host === "toast" ? "toast" : "modal");
        const names = Object.keys(result.handlers);
        for (const [n, fn] of Object.entries(result.handlers)) handlers[n] = fn;
        let rec: ReturnType<typeof createReconciler>;
        try {
            rec = createReconciler({
                ir: result.document,
                signals: result.signals,
                emit,
                idMap,
                idPrefix: `overlay${++overlaySeq}:`,
                handlers,
                keyFns: result.keyFns,
                factories: result.factories,
            });
        } catch (e) {
            for (const n of names) delete handlers[n];
            throw e;
        }
        if (rec.rootId < 0) {
            rec.dispose();
            for (const n of names) delete handlers[n];
            throw new Error("[screen-host] overlay sin root");
        }
        const index = overlayCounts.get(hostId) ?? 0;
        overlayCounts.set(hostId, index + 1);
        emit({
            op: "insert-child", parentId: hostId,
            childId: rec.rootId, index,
        });
        emit({ op: "update-style", id: hostId, style: { display: "flex" } });

        const modal = opts.modal === true;
        let closed = false;
        let backDispose: (() => void) | null = null;
        if (modal) {
            modalDepth++;
            if (modalDepth === 1) setBackgroundInert(true);
            const fn = opts.onBack;
            if (fn) {
                backInterceptors.push(fn);
                syncBackIntercept();
                backDispose = () => {
                    const i = backInterceptors.lastIndexOf(fn);
                    if (i >= 0) {
                        backInterceptors.splice(i, 1);
                        syncBackIntercept();
                    }
                };
            }
        }
        const handle: OverlayHandle = {
            close(): void {
                if (closed) return;
                closed = true;
                backDispose?.();
                emit({
                    op: "remove-child", parentId: hostId,
                    childId: rec.rootId,
                });
                rec.destroy();
                for (const n of names) delete handlers[n];
                const left = Math.max(0,
                    (overlayCounts.get(hostId) ?? 1) - 1);
                overlayCounts.set(hostId, left);
                if (left === 0) {
                    emit({
                        op: "update-style", id: hostId,
                        style: { display: "none" },
                    });
                }
                if (modal) {
                    modalDepth = Math.max(0, modalDepth - 1);
                    if (modalDepth === 0) {
                        setBackgroundInert(false);
                        topInst()?.reconciler.restoreFocus();
                    }
                }
                openOverlays.delete(handle);
                opts.onClose?.();
            },
        };
        openOverlays.add(handle);
        return handle;
    }

    function handleBack(): boolean {
        for (let i = backInterceptors.length - 1; i >= 0; i--) {
            try {
                if (backInterceptors[i]()) return true;
            } catch (e) {
                reportError(e);
            }
        }
        return false;
    }

    function pushBackInterceptor(fn: () => boolean): () => void {
        backInterceptors.push(fn);
        syncBackIntercept();
        return () => {
            const i = backInterceptors.lastIndexOf(fn);
            if (i >= 0) {
                backInterceptors.splice(i, 1);
                syncBackIntercept();
            }
        };
    }

    const overlayBinding: OverlayHostBinding = {
        mount: mountOverlay,
        handleBack,
        pushBackInterceptor,
    };
    setOverlayHost(overlayBinding);

    async function renderEntry(entry: RouteEntry): Promise<ScreenInst | null> {
        const record = routes.find((r) => r.path === entry.match.path);
        const loader = record?.component;
        if (!loader) {
            if (typeof console !== "undefined") {
                console.error(
                    `[screen-host] ruta sin component: ${entry.match.path}`);
            }
            return null;
        }
        const mod = await loader();
        if (closed) return null;
        const factory = mod.default as (ctx: ScreenCtx) => UIResult;
        if (typeof factory !== "function") {
            opts.onDelegate?.(entry);
            return null;
        }
        // Data por entry (R3.6): el SSR solo corrió el loader del top —
        // `opts.data` se consume UNA vez por la entry con esa url; el
        // resto de entries con hasLoader fetchean la suya via loadData.
        const meta = record?.meta as
            | { hasLoader?: boolean; dataPath?: string; layouts?: string[] }
            | undefined;
        let entryData: unknown;
        if (
            opts.data !== undefined && !ssrDataConsumed &&
            (opts.dataUrl === undefined || entry.match.url === opts.dataUrl)
        ) {
            ssrDataConsumed = true;
            entryData = opts.data;
        }
        const universalLoader = record?.loader ??
            (typeof mod.loader === "function"
                ? (mod.loader as NonNullable<RouteRecord["loader"]>)
                : undefined);
        const errorBoundary = (record?.error ?? mod.error) as
            | ((c: ScreenCtx & { error: unknown; retry: () => void }) => UIResult)
            | undefined;
        let loaderError: unknown = undefined;
        if (entryData === undefined && universalLoader) {
            try {
                entryData = await universalLoader({
                    url: entry.match.url,
                    params: entry.match.params,
                    query: entry.match.query,
                });
            } catch (e) {
                loaderError = e;
                reportError(e, entry);
            }
            if (closed) return null;
        }
        if (entryData === undefined && loaderError === undefined && meta?.hasLoader && opts.loadData) {
            try {
                entryData = await opts.loadData({
                    url: entry.match.url,
                    params: entry.match.params,
                    query: entry.match.query,
                    dataPath: meta.dataPath,
                });
            } catch (e) {
                loaderError = e;
                // V08: error público → onError; la entry monta sin data
                // (degradada) en vez de rechazar el sync entero.
                reportError(e, entry);
            }
            if (closed) return null;
        }
        // Cleanups de la factory (ScreenCtx.onCleanup): se ejecutan si el
        // render aborta tras correr la factory, o con el destroy de la
        // entry — nunca quedan huérfanos (V02/V03).
        const entryCleanups: Array<() => void> = [];
        const runEntryCleanups = () => {
            let firstError: unknown;
            let hasError = false;
            for (const fn of entryCleanups.splice(0)) {
                try { fn(); } catch (e) { if (!hasError) { hasError = true; firstError = e; } }
            }
            if (hasError) throw firstError;
        };
        const ctx: ScreenCtx = {
            params: entry.match.params,
            query: entry.match.query,
            router,
            data: entryData,
            // Snapshot del entry destino tras pop/tab — leído en el
            // momento del factory (post-commit, valor ya asignado).
            restored: router.restoredState.value ?? undefined,
            onCleanup: (fn) => { entryCleanups.push(fn); },
        };
        // U10 — montaje con commit/rollback: cada fase que corre con
        // recursos adquiridos (cleanups del factory, handlers mergeados)
        // revierte al fallar la siguiente. Sin esto, un throw dejaba
        // handlers registrados y suscripciones vivas emitiendo ops tras
        // el dispose del host.
        const entryOwner = new Owner();
        entryCleanups.push(() => entryOwner.dispose());
        const lifecycle = createLifecycleCollector();
        const triggerRetry = () => {
            const cur = instances.get(entry.id);
            if (cur) destroy(cur);
            topEntry = null;
            void sync();
        };
        const runScreen = <T>(fn: () => T): T => {
            _pushComponentContext();
            try {
                return runWithLifecycleCollector(lifecycle, () =>
                    runWithOwner(entryOwner, fn),
                );
            } finally {
                _popComponentContext();
            }
        };
        let uiResult: UIResult;
        try {
            if (loaderError !== undefined && typeof errorBoundary === "function") {
                uiResult = (await runScreen(() =>
                    errorBoundary({ ...ctx, error: loaderError, retry: triggerRetry }),
                )) as UIResult;
            } else {
                uiResult = (await runScreen(() => factory(ctx))) as UIResult;
            }
        } catch (e) {
            if (typeof errorBoundary === "function") {
                reportError(e, entry);
                try {
                    uiResult = (await runScreen(() =>
                        errorBoundary({ ...ctx, error: e, retry: triggerRetry }),
                    )) as UIResult;
                } catch (ebErr) {
                    try { runEntryCleanups(); } catch (ce) { reportError(ce, entry); }
                    throw ebErr;
                }
            } else {
                try { runEntryCleanups(); } catch (ce) { reportError(ce, entry); }
                throw e;
            }
        }
        if (closed) { runEntryCleanups(); return null; }
        // Página no-universal (ElurTemplate de kit u otro retorno):
        // no hay IR que reconciliar — el host decide qué hacer. La
        // delegación tampoco retiene cleanups: el factory corrió pero
        // nada quedó montado para poseerlos.
        if (typeof uiResult?.document?.root?.type !== "string") {
            runEntryCleanups();
            opts.onDelegate?.(entry);
            return null;
        }
        // Layouts universales (meta.layouts — kit file convention):
        // composición children: UIResult, de dentro hacia fuera — mismo
        // orden que renderUniversalBody en SSR (ADR-0019).
        const layoutPaths = meta?.layouts ?? [];
        // import() dinámico no existe en los motores embebidos: el host
        // inyecta `importer` (web: bundle codegen; nativo: registry estático).
        const imp = opts.importer ?? ((_p: string): Promise<unknown> => {
            throw new Error(
                "[screen-host] meta.layouts requiere opts.importer " +
                "(los motores embebidos no soportan import() dinámico)");
        });
        try {
            for (let i = layoutPaths.length - 1; i >= 0; i--) {
                const lmod = (await imp(layoutPaths[i])) as {
                    default?: (p: { children: UIResult; data?: unknown }) => UIResult;
                };
                if (lmod.default) {
                    uiResult = lmod.default({ children: uiResult, data: entryData });
                }
            }
        } catch (e) {
            try { runEntryCleanups(); } catch (ce) { reportError(ce, entry); }
            throw e;
        }
        if (closed) { runEntryCleanups(); return null; }
        // Handlers de la pantalla al registry global (nombres únicos: hN
        // global). Se trackean por instancia — destroy los libera (V02).
        const handlerNames = Object.keys(uiResult.handlers);
        for (const [n, fn] of Object.entries(uiResult.handlers)) handlers[n] = fn;

        // ids prefijados por entry: los ids user-authored ("root") se
        // repiten entre pantallas y no pueden colisionar en el map compartido.
        let reconciler;
        try {
            // ADR-0148: el mapa vivo de scroll del entry — vacío en
            // mount fresco, sembrado por restoreNavStack tras muerte de
            // proceso (los scrolleables con `id` lo consumen al montar
            // y escriben su posición durante la vida de la pantalla).
            entry.scrollPositions ??= {};
            // ADR-0149: misma mecánica para el foco recordado — el slot
            // sembrado es el restore; el tracker lo reescribe en vida.
            entry.focusSlot ??= {};
            reconciler = createReconciler({
                ir: uiResult.document,
                signals: uiResult.signals,
                emit,
                idMap,
                idPrefix: entry.id + ":",
                handlers,
                keyFns: uiResult.keyFns,
                factories: uiResult.factories,
                nativeList: opts.nativeList,
                skia: opts.skia,
                screenRoot: true,
                scrollPositions: entry.scrollPositions,
                focusState: entry.focusSlot,
            });
        } catch (e) {
            // Rollback del merge de handlers (el reconciler ya revirtió
            // su render parcial internamente — U10) + cleanups.
            for (const n of handlerNames) delete handlers[n];
            try { runEntryCleanups(); } catch (ce) { reportError(ce, entry); }
            throw e;
        }
        // Cleanups del factory → scope raíz del reconciler: mueren con la
        // entry (destroy/dispose), sin depender de que el diff los toque.
        for (const fn of entryCleanups) reconciler.onDispose(fn);
        entryCleanups.length = 0;
        return {
            entry,
            reconciler,
            rootId: reconciler.rootId,
            handlerNames,
            lifecycle,
            mountedOnce: false,
            visible: false,
            activeEnterCleanups: [],
        };
    }

    function attach(inst: ScreenInst, index: number, reattached: boolean) {
        attachedIds.add(inst.entry.id);
        emit({ op: "insert-child", parentId: shellId, childId: inst.rootId, index });
        // ADR-0149: solo en re-attach (pop-back/tab-switch) — la vista
        // conservada perdió el foco al desmontarse. En mount fresco el
        // restore ya lo emitió el reconciler (o no había nada que
        // enfocar) — re-emitir duplicaría el anuncio de TalkBack.
        if (reattached) inst.reconciler.restoreFocus();
        if (!inst.mountedOnce) {
            inst.mountedOnce = true;
            for (const fn of inst.lifecycle.mountHooks) {
                try {
                    const clean = fn();
                    if (typeof clean === "function") inst.reconciler.onDispose(clean as () => void);
                } catch (e) {
                    reportError(e, inst.entry);
                }
            }
        }
        if (!inst.visible) {
            inst.visible = true;
            for (const fn of inst.lifecycle.enterHooks) {
                try {
                    const clean = fn();
                    if (typeof clean === "function") inst.activeEnterCleanups.push(clean as () => void);
                } catch (e) {
                    reportError(e, inst.entry);
                }
            }
        }
    }
    function detach(inst: ScreenInst) {
        attachedIds.delete(inst.entry.id);
        emit({ op: "remove-child", parentId: shellId, childId: inst.rootId });
        if (inst.visible) {
            inst.visible = false;
            for (const clean of inst.activeEnterCleanups.splice(0)) {
                try { clean(); } catch (e) { reportError(e, inst.entry); }
            }
            for (const fn of inst.lifecycle.leaveHooks) {
                try { fn(); } catch (e) { reportError(e, inst.entry); }
            }
        }
    }
    function destroy(inst: ScreenInst) {
        // remove-child ANTES de los deletes: en un pop el saliente muere
        // pero el backend lo registra como detached → la op nav-* lo
        // re-inserta como overlay parallax (ADR-0013). Si el elemento no
        // era hijo del shell el backend no-ops el remove-child.
        detach(inst);
        // V02: destroy() emite delete-node postorder por TODO el subárbol
        // — los descendientes liberan su elemento/listeners/handlers en
        // el backend, no solo el root (antes quedaban huérfanos en los
        // índices del aplicador).
        inst.reconciler.destroy();
        for (const n of inst.handlerNames) delete handlers[n];
        instances.delete(inst.entry.id);
    }

    let prevActiveTab: string | null = null;

    async function sync() {
        if (closed) return;
        const stack = router.stack.value;
        const top = stack[stack.length - 1];
        const activeTab = router.activeTab.value;

        // No-op temprano: NO consumir tabSwitched aquí — el effect se
        // dispara dos veces por setTab (activeTab y stack son signals
        // distintas) y la primera pasada tiene el stack viejo.
        if (!top || top === topEntry) return;

        const tabSwitched = activeTab !== prevActiveTab;
        prevActiveTab = activeTab;
        // El host refleja la selección de tab (BNV) desde el modelo —
        // un restore/deeplink aterriza en un tab no-default y el widget
        // nativo quedaba seleccionando siempre el item 0.
        if (tabSwitched && activeTab) {
            emit({
                op: "update-props",
                id: shellId,
                changedProps: { activeTab },
            });
        }

        for (const inst of [...instances.values()]) {
            const inStack = stack.some((e) => e.id === inst.entry.id);
            if (inStack) {
                detachedEntries.delete(inst.entry.id);
            } else if (tabSwitched) {
                detachedEntries.add(inst.entry.id);   // detach semántico
            } else if (!detachedEntries.has(inst.entry.id)) {
                destroy(inst);
            }
        }

        let inst = instances.get(top.id);
        // ADR-0149: instancia viva = re-attach (la vista conserva nodos
        // pero perdió el foco al detach) → el attach re-enfoca.
        const reattached = inst !== undefined;
        if (!inst) {
            let p = inFlight.get(top.id);
            if (!p) {
                const created = renderEntry(top);
                p = created;
                inFlight.set(top.id, created);
                pending.add(created);
                // then(onFulfilled,onRejected) — NO finally(): su retorno
                // rechazado sería una promesa flotante sin handler (V08).
                created.then(
                    () => { pending.delete(created); inFlight.delete(top.id); },
                    () => { pending.delete(created); inFlight.delete(top.id); },
                );
            }
            let created: ScreenInst | null;
            try {
                created = await p;
            } catch (e) {
                reportError(e, top);
                return;
            }
            if (!created) return;
            inst = created;
            // CONTRATO F07 (latest-wins): el stack pudo cambiar durante
            // el await del loader/factory — un render tardío NO commitea.
            // Si la entry sigue en stack la instancia queda cacheada para
            // un pop-back; si ya salió (replace) se destruye aquí porque
            // ningún sync posterior la registró en `instances`.
            if (router.stack.value[router.stack.value.length - 1] !== top) {
                if (router.stack.value.some((e) => e.id === top.id)) {
                    instances.set(top.id, inst);
                } else {
                    destroy(inst);
                }
                return;
            }
            instances.set(top.id, inst);
        }

        const prev = topEntry ? instances.get(topEntry.id) : undefined;
        if (prev) detach(prev);           // detach: conserva vista+estado
        attach(inst, stack.length - 1, reattached);   // nueva top visible

        // ADR-0013: la transición se toma en el punto de emisión — si la
        // sync termina sin op nav (render fallido/top sin cambios) la
        // pendiente se descarta en el próximo commit real.
        // ADR-0165: `custom` se resuelve aquí — el nombre conocido sale
        // con su `def` adjunto; el desconocido cae a system + warnOnce.
        const transition = resolveTransitionSpec(
            router.takePendingTransition());
        // ADR-0032: depth/stack/v autoritativos — el host no infiere la
        // profundidad por deltas (derivaba en tab-switch y deep link frío).
        const navState = {
            depth: stack.length,
            v: NAV_STATE_VERSION,
            stack: stack.map((e) => e.id),
        };
        if (!topEntry || tabSwitched) {
            emit({
                op: "nav-replace", shellId: shellKey,
                fromId: topEntry?.id ?? "", toId: top.id,
                transition, ...navState,
            });
        } else if (stack.length < prevStackLen) {
            emit({ op: "nav-pop", shellId: shellKey, entryId: top.id, transition, ...navState });
        } else if (stack.length === prevStackLen) {
            // replace: misma profundidad, top distinto (la longitud no
            // creció → no es push). F07: mantener la acción real.
            emit({
                op: "nav-replace", shellId: shellKey,
                fromId: topEntry.id, toId: top.id,
                transition, ...navState,
            });
        } else {
            emit({ op: "nav-push", shellId: shellKey, entryId: top.id, transition, ...navState });
        }
        prevStackLen = stack.length;
        topEntry = top;
    }

    // V08: sync() puede rechazar (importer/factory lanzan) — sin catch
    // sería un rechazo no manejado dentro del effect.
    const disposeEffect = effect(() => {
        sync().catch((e) => reportError(e));
    });

    function dispose() {
        if (closed) return;
        disposeEffect();
        // Overlays primero: sus reconcilers deben destruirse con el
        // ScreenHost vivo (el host de overlays desaparece con la app).
        for (const h of [...openOverlays]) {
            try { h.close(); } catch { /* teardown best-effort */ }
        }
        openOverlays.clear();
        backInterceptors.length = 0;
        if (lastBackActive) {
            lastBackActive = false;
            try { opts.onBackInterceptChange?.(false); } catch { /* hook host */ }
        }
        clearOverlayHost(overlayBinding);
        // Destruir todas las instancias ANTES de cerrar: sus delete-node
        // postorder deben emitirse (liberan el backend). Tras `closed`
        // un render tardío aborta sin emitir ni registrar recursos.
        let firstError: unknown;
        let hasError = false;
        for (const inst of [...instances.values()]) {
            try { destroy(inst); } catch (e) {
                if (!hasError) { hasError = true; firstError = e; }
            }
        }
        instances.clear();
        closed = true;
        if (hasError) throw firstError;
    }

    return {
        dispose,
        get topEntry() { return topEntry; },
        shellId,
        /** ADR-0200 — back LIFO: overlays/guards antes del router. */
        handleBack,
        pushBackInterceptor,
        /**
         * R4.1 — contadores de recursos vivos agregados sobre las
         * instancias de pantalla (nodos/effects/worklets/idMap por
         * reconciler). Snapshot puro — el export lo hace el host.
         */
        screenMetrics(): Record<string, number> {
            const agg = {
                screens: 0, nodes: 0, lists: 0,
                worklets: 0, idMapEntries: 0, effects: 0, handlers: 0,
            };
            for (const inst of instances.values()) {
                const m = inst.reconciler.metrics();
                agg.screens++;
                agg.nodes += m.nodes;
                agg.lists += m.lists;
                agg.worklets += m.worklets;
                agg.idMapEntries += m.idMapEntries;
                agg.effects += m.effects;
                agg.handlers += m.handlers;
            }
            return agg;
        },
        /** Resuelve cuando no quedan renderEntry en vuelo. */
        async settled() {
            while (pending.size) await Promise.all([...pending]);
        },
        /** Preview interactivo de pop (swipe-back, ADR-0013): monta la
         * entry previa bajo la top SIN commitear la navegación. El
         * backend conduce los transforms del gesto; commit = caller
         * invoca `router.back({transition:{kind:"none"}})` — las
         * pantallas ya están colocadas — y cancel = cancelPopPreview.
         * null si no hay previa montable (stack < 2 o sin instancia). */
        popPreview(): { prevId: number; topId: number } | null {
            if (closed) return null;
            const stack = router.stack.value;
            const prevEntry = stack[stack.length - 2];
            const topE = stack[stack.length - 1];
            if (!prevEntry || !topE) return null;
            const prev = instances.get(prevEntry.id);
            const top = instances.get(topE.id);
            if (!prev || !top) return null;
            emit({
                op: "insert-child", parentId: shellId, childId: prev.rootId,
                index: Math.max(attachedIds.size - 1, 0),
            });
            attachedIds.add(prevEntry.id);
            return { prevId: prev.rootId, topId: top.rootId };
        },
        /** Gesto abortado: re-detach de la previa (sigue viva). */
        cancelPopPreview(): void {
            if (closed) return;
            const stack = router.stack.value;
            const prevEntry = stack[stack.length - 2];
            const prev = prevEntry ? instances.get(prevEntry.id) : undefined;
            if (prev) detach(prev);
        },
    };
}
