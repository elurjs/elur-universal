// Router Universal — createRouter (Capa 1, DOM-free)
// Pipeline: INTENT → RESOLVE → GUARDS → COMMIT
// Pasos 1-4 son 100% portables y testeables en vitest/QuickJS/Hermes.
// El adapter (Contrato A) y el executor (Contrato B) son enchufables.

import { type Signal } from "@elurjs/core/signals";
import { compileRoutes, matchUrl } from "./match";
import { runGuardChain, createGenerationCounter } from "./guards";
import { createRouterState, createEntryFactory, resetEntryCounter, type RouterState } from "./state";
import type { TransitionSpec } from "../transport/format";
import type {
    Guard,
    HistoryAdapter,
    NavExecutor,
    RouteEntry,
    RouteMatch,
    RouterConfig,
    ShellDef,
} from "./types";

/** Opciones de navegación (ADR-0013): `transition` es un hint que el
 * screen-host propaga a la op nav-*; el backend decide cómo animarla. */
export type NavigateOptions = {
    transition?: TransitionSpec;
};

export type Router = {
    // Estado (signals)
    current: Signal<RouteMatch | null>;
    stack: Signal<RouteEntry[]>;
    params: Signal<Record<string, string | string[]>>;
    query: Signal<Record<string, string>>;
    canPop: Signal<boolean>;
    activeShell: Signal<string | null>;
    activeTab: Signal<string | null>;
    restoredState: Signal<unknown>;

    // Intenciones (mutan signals; nunca llaman al backend)
    push(url: string, opts?: NavigateOptions): Promise<boolean>;
    pop(opts?: NavigateOptions): Promise<boolean>;
    /** R3.7: salta al entry destino real (popstate con índice). */
    popTo(entryId: string): boolean;
    replace(url: string, opts?: NavigateOptions): Promise<boolean>;
    setTab(tabId: string): void;
    back(opts?: NavigateOptions): Promise<boolean>;

    /**
     * Consume la transición pendiente del último commit (ADR-0013).
     * Efímera y un solo uso: el screen-host la toma al emitir nav-*;
     * nunca viaja en NavStatePayload (la hidratación no replaya animaciones).
     */
    takePendingTransition(): TransitionSpec | undefined;

    // stateSnapshot: guardar estado antes de salir
    saveState(snapshot: unknown): void;

    // Utilidades
    resolve(url: string): RouteMatch | undefined;
    isActive(path: string): boolean;
    beforeEach(guard: Guard): void;

    // Adaptadores
    connect(adapter: HistoryAdapter): void;
    setExecutor(executor: NavExecutor): void;
    /** Stacks aparcados por tab (para snapshot/restore tras muerte de proceso). */
    detachedTabs(): ReadonlyMap<string, RouteEntry[]>;
    restoreDetachedTabs(tabs: Record<string, RouteEntry[]>, activeTab?: string | null): void;
    dispose(): void;
};

export function createRouter(config: RouterConfig): Router {
    const { routes, shells = [], guardTimeout = 5000, maxRedirects = 10 } = config;
    const compiled = compileRoutes(routes);
    const shellsById = new Map<string, ShellDef>(shells.map((s) => [s.id, s]));
    const state: RouterState = createRouterState();
    const genCounter = createGenerationCounter();
    // Contador por instancia (F11): requests SSR concurrentes no
    // comparten numeración de entries — cada router emite entry-1..N.
    const createEntry = createEntryFactory();
    const beforeEachGuards: Guard[] = [];

    let adapter: HistoryAdapter | null = null;

    // Transición del último commit (ADR-0013): se escribe justo antes de
    // mutar el stack y el screen-host la consume al emitir la op nav-*.
    // No es signal — es un hint efímero, no estado reactivo.
    let pendingTransition: TransitionSpec | undefined;

    function takePendingTransition(): TransitionSpec | undefined {
        const t = pendingTransition;
        pendingTransition = undefined;
        return t;
    }

    // Detach: entries preservados por tab (no destruidos)
    // tabId → RouteEntry preservado con su stateSnapshot
    // Stack completo por tab (ADR-0002: detach preserva el back-stack
    // entero — si solo se guardara el top, un push dentro del tab
    // colapsaría el stack y el back quedaría sin destino).
    const detachedByTab = new Map<string, RouteEntry[]>();

    // Inicializacion: si hay una ruta con shell, activarlo
    function activateShellForMatch(match: RouteMatch): void {
        const record = routes.find((r) => r.path === match.path);
        if (record?.shell) {
            state.activeShell.value = record.shell;
            // Si el shell es tabs, activar el tab correspondiente a la ruta
            const shell = shellsById.get(record.shell);
            if (shell?.kind === "tabs" && shell.tabs && shell.tabs.length > 0) {
                // Mapear ruta → tab: si la ruta es /items, el tab es "items"
                const pathSeg = match.url.split("/").filter(Boolean)[0];
                const matchingTab = shell.tabs.find((t) => t.id === pathSeg);
                if (matchingTab) {
                    state.activeTab.value = matchingTab.id;
                } else if (!state.activeTab.value) {
                    state.activeTab.value = shell.tabs[0].id;
                }
            }
        }
    }

    // Stack sintetico para deep links. Los entries se crean EN ORDEN de
    // stack (parent → top): el cliente hidrata replayando pushes en ese
    // orden y debe regenerar los mismos entry-N (ADR-0019). Crear el top
    // primero dejaría los ids invertidos (parent entry-2, top entry-1).
    function buildSyntheticStack(match: RouteMatch): RouteEntry[] {
        const record = routes.find((r) => r.path === match.path);
        if (!record?.parent) {
            return [createEntry(match)];
        }

        // Resolver el parent recursivamente (+ redirects: un parent que es
        // ruta redirect-only no puede materializarse — sin component).
        const parentMatch = matchUrl(record.parent, compiled);
        if (!parentMatch) {
            return [createEntry(match)];
        }

        const parentStack = buildSyntheticStack(resolveMatchRedirects(parentMatch));
        return [...parentStack, createEntry(match)];
    }

    /** Sigue la cadena de redirects de un match hasta la ruta real. */
    function resolveMatchRedirects(match: RouteMatch): RouteMatch {
        let m = match;
        for (let i = 0; i < maxRedirects; i++) {
            const rec = routes.find((r) => r.path === m.path);
            if (!rec?.redirect) return m;
            const next = matchUrl(rec.redirect, compiled);
            if (!next) return m;
            m = next;
        }
        return m;
    }

    // Pipeline de navegacion
    async function navigate(url: string, action: "push" | "replace", opts?: NavigateOptions): Promise<boolean> {
        const generation = genCounter.next();
        const isStale = () => genCounter.isStale(generation);

        let currentUrl = url;
        let redirectCount = 0;

        // Bucle de redirects (con limite)
        while (redirectCount < maxRedirects) {
            // 1. RESOLVE
            const match = matchUrl(currentUrl, compiled);
            if (!match) {
                // No match → no-op
                return false;
            }

            const record = routes.find((r) => r.path === match.path);

            // Redirect declarativo en la tabla
            if (record?.redirect) {
                currentUrl = record.redirect;
                redirectCount++;
                continue;
            }

            // 2. GUARDS
            const guardResult = await runGuardChain(
                beforeEachGuards,
                record,
                { to: match, from: state.current.value, generation, isStale },
                guardTimeout,
            );

            if (guardResult.kind === "cancel") {
                // Si venia de popstate/hw back: adapter.revert()
                if (adapter && action === "push") {
                    // No revert en push directo; solo en back interceptado
                }
                return false;
            }

            if (guardResult.kind === "redirect") {
                currentUrl = guardResult.url;
                redirectCount++;
                continue;
            }

            // 3. COMMIT — mutar signals
            commitNavigation(match, action, isStale, opts);
            return true;
        }

        // Limite de redirects excedido
        throw new Error(`[elur-router] Limite de redirects (${maxRedirects}) excedido`);
    }

    // Commit: muta signals y notifica al adapter
    function commitNavigation(
        match: RouteMatch,
        action: "push" | "replace",
        isStale: () => boolean,
        opts?: NavigateOptions,
    ): void {
        if (isStale()) return;

        pendingTransition = opts?.transition;
        activateShellForMatch(match);

        if (action === "push") {
            const currentStack = state.stack.value;
            const record = routes.find((r) => r.path === match.path);

            // El entry se crea DENTRO de cada rama: en cold start el
            // synthetic stack crea parent→top en orden (ADR-0019); en
            // append el top es el único entry nuevo.
            if (record?.parent) {
                const parentMatchRaw = matchUrl(record.parent, compiled);
                // El top "es" el parent también cuando el parent es un
                // redirect a la ruta del top ("/" → "/inbox"): appendar
                // preserva el entry visible y su estado.
                const parentMatch = parentMatchRaw
                    ? resolveMatchRedirects(parentMatchRaw)
                    : null;
                const topIsParent = currentStack.length > 0 &&
                    currentStack[currentStack.length - 1].match.path === parentMatch?.path;
                if (currentStack.length === 0 || !topIsParent) {
                    state.stack.value = buildSyntheticStack(match);
                } else {
                    state.stack.value = [...currentStack, createEntry(match)];
                }
            } else {
                // Sin parent: si el stack esta vacio, sintetizar; sino, appendar
                if (currentStack.length === 0) {
                    state.stack.value = buildSyntheticStack(match);
                } else {
                    state.stack.value = [...currentStack, createEntry(match)];
                }
            }

            state.current.value = match;
            // Push nunca restaura estado — es navegación forward
            state.restoredState.value = null;

            // Notificar al adapter
            const entry = state.stack.value[state.stack.value.length - 1];
            adapter?.onCommit(entry, "push");
        } else {
            // replace: sustituir el entry actual
            const newEntry = createEntry(match);
            const currentStack = state.stack.value;

            if (currentStack.length === 0) {
                state.stack.value = [newEntry];
            } else {
                const replaced = [...currentStack];
                replaced[replaced.length - 1] = newEntry;
                state.stack.value = replaced;
            }

            state.current.value = match;
            // Replace tampoco restaura estado (es navegación forward que reemplaza)
            state.restoredState.value = null;

            adapter?.onCommit(newEntry, "replace");
        }
    }

    // API publica

    async function push(url: string, opts?: NavigateOptions): Promise<boolean> {
        return navigate(url, "push", opts);
    }

    async function replace(url: string, opts?: NavigateOptions): Promise<boolean> {
        return navigate(url, "replace", opts);
    }

    async function pop(opts?: NavigateOptions): Promise<boolean> {
        const currentStack = state.stack.value;
        if (currentStack.length <= 1) {
            return false;
        }

        pendingTransition = opts?.transition;
        const newStack = currentStack.slice(0, -1);
        const newCurrent = newStack[newStack.length - 1];

        state.stack.value = newStack;
        state.current.value = newCurrent.match;
        activateShellForMatch(newCurrent.match);

        // Restaurar el stateSnapshot del entry al que volvemos
        state.restoredState.value = newCurrent.stateSnapshot ?? null;

        adapter?.onCommit(newCurrent, "pop");
        return true;
    }

    async function back(opts?: NavigateOptions): Promise<boolean> {
        // El back es un intent universal: pasa por canPop
        if (!state.canPop.value) {
            // No hay a donde volver → consumido (no-op)
            // En web: adapter.revert(url) lo llama el adapter si es un popstate
            return false;
        }
        return pop(opts);
    }

    /** R3.7: popstate con índice — salta al entry destino real (back,
     *  forward o go(n) de una vez, no un pop ciego). Devuelve false si el
     *  entry ya no está en el stack (forward a uno destruido → el caller
     *  re-navega por URL). */
    function popTo(entryId: string): boolean {
        const currentStack = state.stack.value;
        const idx = currentStack.findIndex((e) => e.id === entryId);
        if (idx < 0) return false;
        if (idx === currentStack.length - 1) return true; // ya es top
        const newStack = currentStack.slice(0, idx + 1);
        const newCurrent = newStack[newStack.length - 1];

        pendingTransition = undefined;
        state.stack.value = newStack;
        state.current.value = newCurrent.match;
        activateShellForMatch(newCurrent.match);
        state.restoredState.value = newCurrent.stateSnapshot ?? null;
        adapter?.onCommit(newCurrent, "pop");
        return true;
    }

    function setTab(tabId: string): void {
        const shellId = state.activeShell.value;
        if (!shellId) return;
        const shell = shellsById.get(shellId);
        if (!shell?.tabs?.some((t) => t.id === tabId)) return;

        const oldTab = state.activeTab.value;
        if (oldTab === tabId) return;

        // Detach: preservar el stack COMPLETO del tab saliente
        if (oldTab) {
            const currentStack = state.stack.value;
            if (currentStack.length > 0) {
                detachedByTab.set(oldTab, currentStack);
            }
        }

        state.activeTab.value = tabId;

        // Attach: restaurar el stack preservado del tab entrante
        const detached = detachedByTab.get(tabId);
        if (detached && detached.length > 0) {
            const topEntry = detached[detached.length - 1];
            state.stack.value = detached;
            state.current.value = topEntry.match;
            state.restoredState.value = topEntry.stateSnapshot ?? null;
            activateShellForMatch(topEntry.match);
            adapter?.onCommit(topEntry, "replace");
        } else {
            // No hay entry detached para este tab → navegar a la ruta del tab
            // El tab id mapea a la ruta: tab "items" → "/items", tab "home" → "/"
            const tabRoute = tabId === "home" ? "/" : `/${tabId}`;
            const match = matchUrl(tabRoute, compiled);
            if (match) {
                const newEntry = createEntry(match);
                state.stack.value = [newEntry];
                state.current.value = match;
                state.restoredState.value = null;
                activateShellForMatch(match);
                adapter?.onCommit(newEntry, "replace");
            }
        }
    }

    function saveState(snapshot: unknown): void {
        // Guardar el snapshot en el entry actual (top del stack)
        const currentStack = state.stack.value;
        if (currentStack.length === 0) return;
        const topEntry = currentStack[currentStack.length - 1];
        topEntry.stateSnapshot = snapshot;
    }

    function resolve(url: string): RouteMatch | undefined {
        return matchUrl(url, compiled);
    }

    function isActive(path: string): boolean {
        const current = state.current.value;
        if (!current) return false;
        if (current.path === path) return true;
        // Match parcial: '/items' isActive cuando current.path es '/items/:id'
        const pathSegs = path.split("/").filter(Boolean);
        const currentSegs = current.path.split("/").filter(Boolean);
        if (pathSegs.length > currentSegs.length) return false;
        for (let i = 0; i < pathSegs.length; i++) {
            if (pathSegs[i].startsWith(":") || pathSegs[i] === "*") continue;
            if (pathSegs[i] !== currentSegs[i]) return false;
        }
        return true;
    }

    function beforeEach(guard: Guard): void {
        beforeEachGuards.push(guard);
    }

    function connect(adj: HistoryAdapter): void {
        adapter = adj;
        adj.start((intent) => {
            if (intent.type === "push" && intent.url) {
                push(intent.url);
            } else if (intent.type === "goto") {
                // R3.7: el navegador YA se movió — el router converge al
                // destino real. Entry vivo en stack → popTo atómico; si no
                // (forward a entry destruido) → push de la URL aterrizada;
                // si un guard la veta → revert devuelve el navegador al
                // origen con su estado intacto (history.go, no pushState).
                if (intent.entryId && popTo(intent.entryId)) return;
                if (intent.url) {
                    void push(intent.url).then((ok) => {
                        if (!ok) {
                            const cur = state.current.value;
                            if (cur) adj.revert(cur.url);
                        }
                    });
                }
            } else if (intent.type === "back") {
                back();
            }
        });
    }

    function setExecutor(exec: NavExecutor): void {
        // Montar shells iniciales
        for (const shell of shells) {
            exec.mountShell(shell);
        }
    }

    function detachedTabs(): ReadonlyMap<string, RouteEntry[]> {
        return detachedByTab;
    }

    function restoreDetachedTabs(
        tabs: Record<string, RouteEntry[]>,
        activeTab?: string | null,
    ): void {
        detachedByTab.clear();
        for (const [tabId, entries] of Object.entries(tabs)) {
            if (Array.isArray(entries) && entries.length > 0) {
                detachedByTab.set(tabId, entries);
            }
        }
        if (activeTab !== undefined) {
            state.activeTab.value = activeTab;
        }
    }

    function dispose(): void {
        adapter?.dispose();
        adapter = null;
        beforeEachGuards.length = 0;
    }

    return {
        current: state.current,
        stack: state.stack,
        params: state.params,
        query: state.query,
        canPop: state.canPop,
        activeShell: state.activeShell,
        activeTab: state.activeTab,
        restoredState: state.restoredState,
        push,
        pop,
        popTo,
        replace,
        setTab,
        back,
        takePendingTransition,
        saveState,
        resolve,
        isActive,
        beforeEach,
        connect,
        setExecutor,
        detachedTabs,
        restoreDetachedTabs,
        dispose,
    };
}

// Re-export para tests
export { resetEntryCounter };
