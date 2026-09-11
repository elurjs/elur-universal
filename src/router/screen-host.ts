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

/** ctx que recibe cada screen factory: params/query del match + router. */
export type ScreenCtx = {
    params: Record<string, string | string[]>;
    query: Record<string, string>;
    router: Router;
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
        const ctx: ScreenCtx = {
            params: entry.match.params,
            query: entry.match.query,
            router,
        };
        const uiResult = factory(ctx);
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
            const created = await renderEntry(top);
            if (!created) return;
            inst = created;
            instances.set(top.id, inst);
        }

        const prev = topEntry ? instances.get(topEntry.id) : undefined;
        if (prev) detach(prev);           // detach: conserva vista+estado
        attach(inst, stack.length - 1);   // nueva top visible

        if (!topEntry || tabSwitched) {
            emit({
                op: "nav-replace", shellId: shellKey,
                fromId: topEntry?.id ?? "", toId: top.id
            });
        } else if (stack.length < prevStackLen) {
            emit({ op: "nav-pop", shellId: shellKey, entryId: top.id });
        } else {
            emit({ op: "nav-push", shellId: shellKey, entryId: top.id });
        }
        prevStackLen = stack.length;
        topEntry = top;
    }

    const disposeEffect = effect(() => { void sync(); });

    function dispose() {
        disposeEffect();
        for (const inst of [...instances.values()]) destroy(inst);
    }

    return { dispose, get topEntry() { return topEntry; }, shellId };
}
