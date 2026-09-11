// ScreenHost — glue router → reconciler (DOM-free)
// Modelo: un shell node persistente (id=1 → container en Android, div en
// web) del que cuelgan las pantallas como hijas. Cada RouteEntry vivo tiene
// su reconciler con idMap COMPARTIDO (ids únicos por pantalla).
// Semántica ADR-0002: pop = detach (remove-child, el nodo y su estado se
// conservan); entry fuera del stack = destroy (dispose + delete-node).
// Shells nativos reales (TabBar/NavController) = siguiente paso Phase 1.

import { effect } from "@elurjs/core/signals";
import type { Router } from "./router";
import type { RouteEntry, RouteRecord, ShellDef } from "./types";
import type { DisplayOp, IdMap } from "../transport/format";
import { createIdMap, toId } from "../transport/format";
import { createReconciler } from "../reconciler/reconciler";
import type { UIResult } from "../ir/ui";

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
};

type ScreenInst = {
    entry: RouteEntry;
    reconciler: { dispose(): void; idMap: IdMap };
    rootId: number;
};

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
    /** Loader data serializada (SSR hydration — ctx.data). */
    data?: unknown;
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
}) {
    const { router, routes, emit, handlers } = opts;
    const shellKey = opts.shellId ?? "main";
    const idMap: IdMap = createIdMap();
    const shellId = toId(idMap, `shell-${shellKey}`);   // id=1: container/shell
    const shellDef = (opts.shells ?? []).find((s) => s.id === shellKey);

    const instances = new Map<string, ScreenInst>();
    // Entries detached por tab switch: viven fuera del stack (detachedByTab
    // del router) — no se destruyen aunque no estén en stack.
    const detachedEntries = new Set<string>();
    let topEntry: RouteEntry | null = null;
    let prevStackLen = 0;
    // Renders en vuelo: router.push NO espera al sync() async — la
    // hidratación (y tests) necesitan `settled()` antes de flushSync.
    const pending = new Set<Promise<unknown>>();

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
        const factory = mod.default as (ctx: ScreenCtx) => UIResult;
        if (typeof factory !== "function") {
            opts.onDelegate?.(entry);
            return null;
        }
        const ctx: ScreenCtx = {
            params: entry.match.params,
            query: entry.match.query,
            router,
            data: opts.data,
            // Snapshot del entry destino tras pop/tab — leído en el
            // momento del factory (post-commit, valor ya asignado).
            restored: router.restoredState.value ?? undefined,
        };
        let uiResult = (await factory(ctx)) as UIResult;
        // Página no-universal (ElurTemplate de kit u otro retorno):
        // no hay IR que reconciliar — el host decide qué hacer.
        if (typeof uiResult?.document?.root?.type !== "string") {
            opts.onDelegate?.(entry);
            return null;
        }
        // Layouts universales (meta.layouts — kit file convention):
        // composición children: UIResult, de dentro hacia fuera — mismo
        // orden que renderUniversalBody en SSR (ADR-0019).
        const layoutPaths = (record?.meta?.layouts as string[] | undefined) ?? [];
        // import() dinámico no existe en los motores embebidos: el host
        // inyecta `importer` (web: bundle codegen; nativo: registry estático).
        const imp = opts.importer ?? ((_p: string): Promise<unknown> => {
            throw new Error(
                "[screen-host] meta.layouts requiere opts.importer " +
                "(los motores embebidos no soportan import() dinámico)");
        });
        for (let i = layoutPaths.length - 1; i >= 0; i--) {
            const lmod = (await imp(layoutPaths[i])) as {
                default?: (p: { children: UIResult; data?: unknown }) => UIResult;
            };
            if (lmod.default) {
                uiResult = lmod.default({ children: uiResult, data: opts.data });
            }
        }
        // Handlers de la pantalla al registry global (nombres únicos: hN global)
        for (const [n, fn] of Object.entries(uiResult.handlers)) handlers[n] = fn;

        // ids prefijados por entry: los ids user-authored ("root") se
        // repiten entre pantallas y no pueden colisionar en el map compartido.
        const sizeBefore = idMap.size;
        const reconciler = createReconciler({
            ir: uiResult.document,
            signals: uiResult.signals,
            emit,
            idMap,
            idPrefix: entry.id + ":",
            handlers,
            keyFns: uiResult.keyFns,
        });
        const rootKey = uiResult.document.root.id
            ? entry.id + ":" + uiResult.document.root.id
            : `auto-${sizeBefore + 1}`;
        const rootId = idMap.get(rootKey) ?? -1;
        return { entry, reconciler, rootId };
    }

    function attach(inst: ScreenInst, index: number) {
        emit({ op: "insert-child", parentId: shellId, childId: inst.rootId, index });
    }
    function detach(inst: ScreenInst) {
        emit({ op: "remove-child", parentId: shellId, childId: inst.rootId });
    }
    function destroy(inst: ScreenInst) {
        inst.reconciler.dispose();
        emit({ op: "delete-node", id: inst.rootId });
        instances.delete(inst.entry.id);
    }

    let prevActiveTab: string | null = null;

    async function sync() {
        const stack = router.stack.value;
        const top = stack[stack.length - 1];
        const activeTab = router.activeTab.value;

        // No-op temprano: NO consumir tabSwitched aquí — el effect se
        // dispara dos veces por setTab (activeTab y stack son signals
        // distintas) y la primera pasada tiene el stack viejo.
        if (!top || top === topEntry) return;

        const tabSwitched = activeTab !== prevActiveTab;
        prevActiveTab = activeTab;

        // detach ANTES del destroy loop: en un pop, el saliente muere
        // (delete-node) pero su remove-child debe llegar primero — el
        // backend lo registra como detached y la op nav-* lo re-inserta
        // como overlay parallax (ADR-0013). delete-node solo marca el
        // nodo muerto; el elemento sigue disponible para el overlay.
        const prev = topEntry ? instances.get(topEntry.id) : undefined;
        if (prev && prev.entry.id !== top.id) detach(prev);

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
        if (!inst) {
            const p = renderEntry(top);
            pending.add(p);
            p.finally(() => pending.delete(p));
            const created = await p;
            if (!created) return;
            inst = created;
            instances.set(top.id, inst);
        }

        attach(inst, stack.length - 1);   // nueva top visible

        // ADR-0013: la transición se toma en el punto de emisión — si la
        // sync termina sin op nav (render fallido/top sin cambios) la
        // pendiente se descarta en el próximo commit real.
        const transition = router.takePendingTransition();
        if (!topEntry || tabSwitched) {
            emit({
                op: "nav-replace", shellId: shellKey,
                fromId: topEntry?.id ?? "", toId: top.id,
                transition,
            });
        } else if (stack.length < prevStackLen) {
            emit({ op: "nav-pop", shellId: shellKey, entryId: top.id, transition });
        } else {
            emit({ op: "nav-push", shellId: shellKey, entryId: top.id, transition });
        }
        prevStackLen = stack.length;
        topEntry = top;
    }

    const disposeEffect = effect(() => { void sync(); });

    function dispose() {
        disposeEffect();
        for (const inst of [...instances.values()]) destroy(inst);
    }

    return {
        dispose,
        get topEntry() { return topEntry; },
        shellId,
        /** Resuelve cuando no quedan renderEntry en vuelo. */
        async settled() {
            while (pending.size) await Promise.all([...pending]);
        },
    };
}
