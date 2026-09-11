// src/reconciler/reconciler.ts
// ADR-0003: El Reconciler vive en la Capa 3. Módulo JS DOM-free que recorre
// el IR, suscribe los bindings a los signals y emite ops del Display List.
// Los backends son aplicadores puros de ops.
//
// ADR-0002: Transaction model — render pass (emit separado de flush) +
// update pass (batch para agrupar escrituras).
//
// Este módulo NO conoce el DOM ni Android. Solo emite ops via `emit()`.
// El backend decide qué hacer con cada op.

import { effect, type Signal } from "@elurjs/core/signals";
import type { Binding, IRDocument, IRNode, Style } from "../ir/schema";
import { type DisplayOp, type IdMap, createIdMap, toId } from "../transport/format";

// Tipos públicos

export interface ReconcilerOptions {
    ir: IRDocument;
    signals: Record<string, Signal<unknown>>;
    emit: (op: DisplayOp) => void;
    /** Funciones extractoras de keys para listas keyed */
    keyFns?: Record<string, (item: any) => string>;
    /** Registry compartido de handlers — las listas con renderItem-factory
     *  (ADR-0014) mergean los handlers de cada fila aquí. */
    handlers?: Record<string, (e?: unknown) => void>;
    /** IdMap compartido (multi-pantalla: ScreenHost). Default: uno nuevo. */
    idMap?: IdMap;
    /** Prefijo de las claves string en el idMap — evita colisiones de ids
     *  user-authored entre pantallas que comparten el map. */
    idPrefix?: string;
}

export interface ReconcilerHandle {
    /** IdMap string → number, compartido con el backend */
    idMap: IdMap;
    /** Detach un nodo de su padre (emit remove-child). No destruye. */
    detachFromParent: (nodeId: string) => void;
    /** Re-adjuntar un nodo a un padre en un índice (emit insert-child). */
    attachToParent: (nodeId: string, parentId: string, index: number) => void;
    /** Destruir un nodo (emit delete-node). Libera recursos del backend. */
    destroyNode: (nodeId: string) => void;
    /** Mover un nodo dentro de su padre a un nuevo índice (emit move-child). */
    moveNode: (nodeId: string, parentId: string, index: number) => void;
    /** Dispose de todos los effects (al destruir la pantalla/subárbol). */
    dispose: () => void;
}

// Contexto interno del reconciler

interface ReconcilerContext {
    signals: Record<string, Signal<unknown>>;
    emit: (op: DisplayOp) => void;
    idMap: IdMap;
    /** childId → parentId, para detach sin pasar el parent */
    nodeParents: Map<number, number>;
    /** disposes de effects, para cleanup */
    disposes: Array<() => void>;
    /** keyFn handlers: extraen key de un item */
    keyFns: Record<string, (item: any) => string>;
    /** registry compartido de handlers (list-factory mergea por fila) */
    handlers?: Record<string, (e?: unknown) => void>;
    /** prefijo de claves en idMap (ScreenHost: entryId) */
    idPrefix: string;
    /** Estado de listas: listId → keys actuales en orden */
    listState: Map<number, { keys: string[]; keyToId: Map<string, number> }>;
    /** Contador de IDs para items de listas */
    listItemCounter: number;
    /** Animaciones worklet vivas por nodo — cancelan en destroy/dispose. */
    workletAnims: Map<number, { cancel(): void }>;
}

// Driver de worklets inyectado por animations/ (ADR-0025) — reconciler
// no puede importar Capa 6. El prop `animate={{worklet, timing}}` no
// cruza el wire: un Worklet no es JSON-serializable; el reconciler lo
// conduce localmente y lo ata al ciclo de vida del nodo.
export type WorkletDriverFn = (
    wk: unknown, timing?: unknown,
) => { cancel(): void; finished?: Promise<void> } | undefined;
let workletDriver: WorkletDriverFn | undefined;
export function setWorkletDriver(d: WorkletDriverFn | undefined): void {
    workletDriver = d;
}

const isWorkletAnimate = (v: unknown): v is { worklet: unknown; timing?: unknown } =>
    typeof v === "object" && v !== null &&
    typeof (v as { worklet?: unknown }).worklet === "object" &&
    (v as { worklet: { __isWorklet?: boolean } }).worklet.__isWorklet === true;

// Funciones compartidas (antes duplicadas en web.ts y elurApp.js)

/** Extrae todos los nombres de signals que aparecen en un Binding. */
export function collectReferencedSignals(binding: Binding): string[] {
    if (binding.kind === "signal" || binding.kind === "computed") {
        return binding.signal ? [binding.signal] : [];
    }
    if (binding.kind === "template") {
        return (binding.expressions ?? [])
            .map((e: any) => e?.signal)
            .filter(Boolean) as string[];
    }
    return [];
}

/** Resuelve un Binding a string usando el valor actual de los signals. */
export function resolveText(
    text: string | { binding: Binding; initial: string } | undefined,
    signals: Record<string, Signal<unknown>>,
): string {
    if (typeof text === "string") return text;
    if (text && typeof text === "object") {
        const binding = text.binding;
        if (binding.kind === "signal" || binding.kind === "computed") {
            const sig = binding.signal ? signals[binding.signal] : undefined;
            return String(sig?.value ?? "");
        }
        if (binding.kind === "template") {
            let result = "";
            const parts = binding.parts ?? [];
            const exprs = binding.expressions ?? [];
            for (let i = 0; i < parts.length; i++) {
                result += parts[i];
                if (i < exprs.length) {
                    const name = (exprs[i] as any)?.signal;
                    const sig = name ? signals[name] : undefined;
                    result += String(sig?.value ?? "");
                }
            }
            return result;
        }
        return text.initial ?? "";
    }
    return "";
}

// Keyed list diff — A.6.4

interface ListDiffOp {
    type: "create" | "move" | "remove" | "noop";
    key: string;
    item?: any;
    newIndex: number;
    oldId?: number;
}

/**
 * Diff de keys: produce ops para ir de oldKeys a newKeys.
 *
 * Algoritmo: procesa newKeys de izquierda a derecha. Para cada posición i,
 * si el key esperado no está en la posición i del arreglo actual, lo mueve.
 * Esto garantiza que después de cada op, las posiciones 0..i son correctas
 * y no se vuelven a tocar.
 */
function diffKeyed(
    oldKeys: string[],
    newKeys: string[],
    items: any[],
): ListDiffOp[] {
    const oldSet = new Set(oldKeys);
    const newSet = new Set(newKeys);
    const ops: ListDiffOp[] = [];

    // Arreglo de trabajo: keys actuales en orden (se muta al simular moves)
    const currentKeys = oldKeys.slice();

    for (let i = 0; i < newKeys.length; i++) {
        const key = newKeys[i];

        if (!oldSet.has(key)) {
            // Item nuevo — create + insert en posición i
            ops.push({ type: "create", key, item: items[i], newIndex: i });
            // El item nuevo se inserta en i, desplazando el resto
            currentKeys.splice(i, 0, key);
        } else if (currentKeys[i] !== key) {
            // Item existente que necesita moverse a posición i
            ops.push({ type: "move", key, item: items[i], newIndex: i });
            // Remover del current y insertar en i
            const currentIdx = currentKeys.indexOf(key);
            if (currentIdx >= 0) {
                currentKeys.splice(currentIdx, 1);
                currentKeys.splice(i, 0, key);
            }
        }
        // else: noop — ya está en la posición correcta
    }

    // Remover items que ya no están
    for (let i = 0; i < oldKeys.length; i++) {
        const key = oldKeys[i];
        if (!newSet.has(key)) {
            ops.push({ type: "remove", key, newIndex: -1 });
        }
    }

    return ops;
}

/** Renderiza una lista keyed: render inicial + suscripción reactiva con diff. */
function renderList(node: IRNode, listId: number, ctx: ReconcilerContext) {
    const listDef = node.list!;
    const itemsBinding = listDef.items;
    const keyFnName = listDef.keyFn;
    const renderItemTemplate = listDef.renderItem;

    // Obtener el signal de items
    let itemsSignal: Signal<any[]> | undefined;
    if (itemsBinding.kind === "signal" || itemsBinding.kind === "computed") {
        itemsSignal = ctx.signals[itemsBinding.signal!] as Signal<any[]> | undefined;
    }
    if (!itemsSignal) return;

    const keyFn = ctx.keyFns[keyFnName] ?? ((item: any) => String(item.id ?? item.key ?? item));

    // Estado inicial de la lista
    const initialItems = (itemsSignal.value as any[]) ?? [];
    const initialKeys = initialItems.map(keyFn);
    const keyToId = new Map<string, number>();

    const state = { keys: initialKeys, keyToId };
    ctx.listState.set(listId, state);

    // Render inicial: crear un nodo por cada item
    for (let i = 0; i < initialItems.length; i++) {
        const item = initialItems[i];
        const key = initialKeys[i];
        const itemTempId = ++ctx.listItemCounter;
        // renderListItem retorna el ID real asignado por toId()
        const actualId = renderListItem(renderItemTemplate, itemTempId, listId, i, item, ctx);
        keyToId.set(key, actualId);
        ctx.nodeParents.set(actualId, listId);
    }

    // Suscripción reactiva: cuando el signal cambia, hacer diff
    const dispose = effect(() => {
        const newItems = (itemsSignal!.value as any[]) ?? [];
        const newKeys = newItems.map(keyFn);
        const oldKeys = state.keys;

        const diffOps = diffKeyed(oldKeys, newKeys, newItems);

        for (const op of diffOps) {
            if (op.type === "create") {
                const itemTempId = ++ctx.listItemCounter;
                const actualId = renderListItem(renderItemTemplate, itemTempId, listId, op.newIndex, op.item, ctx);
                state.keyToId.set(op.key, actualId);
                ctx.nodeParents.set(actualId, listId);
            } else if (op.type === "remove") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "remove-child", parentId: listId, childId: itemId });
                    state.keyToId.delete(op.key);
                }
            } else if (op.type === "move") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "move-child", parentId: listId, childId: itemId, index: op.newIndex });
                }
            }
            // noop: no hacer nada
        }

        state.keys = newKeys;
    });
    ctx.disposes.push(dispose);
}

/** Renderiza un item de lista. Dos modos (ADR-0014):
 *  - IRNode template: merge de itemSignals (campos → signals por nombre).
 *  - factory(item) → UIResult: cada fila renderiza su propio ui`` — sus
 *    signals se mergean al scope y sus handlers al registry compartido,
 *    así un @press de la fila cierra sobre el item real.
 *  Retorna el ID real del nodo raíz del item. */
function renderListItem(
    template: IRNode | ((item: unknown) => {
        document: IRDocument;
        signals: Record<string, Signal<unknown>>;
        handlers: Record<string, (e?: unknown) => void>;
    }),
    itemTempId: number,
    parentId: number,
    index: number,
    item: any,
    ctx: ReconcilerContext,
): number {
    const savedSignals = ctx.signals;

    let root: IRNode;
    if (typeof template === "function") {
        const result = template(item);
        ctx.signals = { ...ctx.signals, ...result.signals };
        if (ctx.handlers) Object.assign(ctx.handlers, result.handlers);
        root = result.document.root;
    } else {
        // itemSignals: campos del item → signals por nombre (los signals
        // reales dentro del item pasan directo — updates por campo fluyen)
        const itemSignals: Record<string, Signal<unknown>> = {};
        if (item && typeof item === "object") {
            for (const [key, value] of Object.entries(item)) {
                itemSignals[key] = isSignalLike(value)
                    ? (value as Signal<unknown>)
                    : ({ value } as Signal<unknown>);
            }
        }
        ctx.signals = { ...ctx.signals, ...itemSignals };
        root = template;
    }

    const rootWithId: IRNode = { ...root, id: root.id ?? `item-${itemTempId}` };
    const actualId = renderNode(rootWithId, parentId, index, ctx);
    ctx.signals = savedSignals;
    return actualId;
}

function isSignalLike(v: unknown): v is Signal<unknown> {
    return (
        typeof v === "object" && v !== null &&
        "_value" in v && "_subs" in v && "value" in v
    );
}

// Render — walk del IR → emite ops del Display List

function renderNode(
    node: IRNode,
    parentId: number | undefined,
    index: number,
    ctx: ReconcilerContext,
): number {
    const id = node.id
        ? toId(ctx.idMap, ctx.idPrefix + node.id)
        : toId(ctx.idMap, `auto-${ctx.idMap.size + 1}`);

    // platform-view resuelve módulo nativo por factory — op dedicada (ABI 14)
    const isPlatformView = node.type === "platform-view";
    if (isPlatformView) {
        const { module, view, ...rest } = (node.props ?? {}) as Record<string, unknown>;
        // solo estáticos no-binding al create; el resto llega por update-*-props
        const statics = Object.fromEntries(
            Object.entries(rest).filter(([, v]) => !(v && typeof v === "object" && "kind" in v)),
        );
        ctx.emit({
            op: "create-platform-view", id,
            module: String(module ?? ""),
            view: String(view ?? ""),
            props: statics,
        });
    } else {
        ctx.emit({ op: "create-node", id, type: node.type });
    }

    // Track parent para detach
    if (parentId !== undefined) {
        ctx.nodeParents.set(id, parentId);
    }

    // Estilo — valores con binding {kind:"signal"} → update-style
    // reactivo parcial por clave (mismo mecanismo que props, §ADR-0023
    // extiende la semántica: cualquier StyleKey puede ser reactiva).
    if (node.style) {
        const staticStyle: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node.style)) {
            const b = value as { kind?: string; signal?: string } | null;
            if (b && typeof b === "object" && b.kind === "signal" && b.signal) {
                const sig = ctx.signals[b.signal];
                if (sig) {
                    staticStyle[key] = sig.value;
                    const sigName = b.signal;
                    const styleKey = key;
                    const nodeId = id;
                    const dispose = effect(() => {
                        const s = ctx.signals[sigName];
                        if (s) {
                            s.value; // suscribirse
                            ctx.emit({
                                op: "update-style", id: nodeId,
                                style: { [styleKey]: s.value } as Style,
                            });
                        }
                    });
                    ctx.disposes.push(dispose);
                }
            } else {
                staticStyle[key] = value;
            }
        }
        if (Object.keys(staticStyle).length > 0) {
            ctx.emit({ op: "update-style", id, style: staticStyle as Style });
        }
    }

    // Props (placeholder, value, etc.) — soporte para text-input y otros
    if (node.props) {
        const staticProps: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node.props)) {
            // module/view son selectores de factory, no props del view
            if (isPlatformView && (key === "module" || key === "view")) continue;
            // Si es un binding, resolver al valor actual
            if (value && typeof value === "object" && "kind" in value) {
                const binding = value as any;
                if (binding.kind === "signal") {
                    const sig = ctx.signals[binding.signal];
                    if (sig) {
                        staticProps[key] = sig.value;
                        // Suscripción reactiva
                        const sigName = binding.signal;
                        const propKey = key;
                        const nodeId = id;
                        const dispose = effect(() => {
                            const s = ctx.signals[sigName];
                            if (s) {
                                s.value; // suscribirse
                                ctx.emit(isPlatformView
                                    ? { op: "update-platform-view-props", id: nodeId, changedProps: { [propKey]: s.value } }
                                    : { op: "update-props", id: nodeId, changedProps: { [propKey]: s.value } });
                            }
                        });
                        ctx.disposes.push(dispose);
                    }
                }
            } else if (key === "animate" && isWorkletAnimate(value)) {
                // ADR-0025: {worklet, timing} se conduce local con el
                // runner instalado; nunca se emite por update-props.
                const handle = workletDriver?.(value.worklet, value.timing);
                if (handle) {
                    // finished rechaza en cancel — el reconciler posee el
                    // handle, nadie más observa la promesa.
                    handle.finished?.catch(() => { });
                    ctx.workletAnims.set(id, handle);
                }
            } else {
                staticProps[key] = value;
            }
        }
        if (Object.keys(staticProps).length > 0) {
            ctx.emit(isPlatformView
                ? { op: "update-platform-view-props", id, changedProps: staticProps }
                : { op: "update-props", id, changedProps: staticProps });
        }
    }

    // Texto: estático o reactivo
    if (typeof node.text === "string") {
        ctx.emit({ op: "update-text", id, value: node.text });
    } else if (node.text && typeof node.text === "object") {
        // Valor inicial (render pass)
        ctx.emit({ op: "update-text", id, value: resolveText(node.text, ctx.signals) });

        // Suscripción reactiva (update pass)
        // ADR-0002: el effect ejecuta síncrono y emite, pero NO flushea.
        // El flush es responsabilidad del llamador al final del walk.
        const referenced = collectReferencedSignals(node.text.binding);
        for (const sigName of referenced) {
            const sig = ctx.signals[sigName];
            if (sig) {
                const dispose = effect(() => {
                    sig.value; // suscribirse
                    ctx.emit({ op: "update-text", id, value: resolveText(node.text, ctx.signals) });
                });
                ctx.disposes.push(dispose);
            }
        }
    }

    // Eventos
    if (node.events) {
        for (const [eventName, binding] of Object.entries(node.events)) {
            ctx.emit({ op: "attach-event", id, event: eventName, handler: binding.handler });
        }
    }

    // Lista keyed (A.6.4) — diff por key, no re-render de todo
    if (node.list) {
        renderList(node, id, ctx);
    }

    // Hijos (solo si no es lista — las listas manejan sus hijos via diff)
    if (node.children && !node.list) {
        for (let i = 0; i < node.children.length; i++) {
            renderNode(node.children[i], id, i, ctx);
        }
    }

    // insert-child al final (como en elurApp.js)
    if (parentId !== undefined) {
        ctx.emit({ op: "insert-child", parentId, childId: id, index });
    }

    return id;
}

// Entry point

export function createReconciler(options: ReconcilerOptions): ReconcilerHandle {
    const ctx: ReconcilerContext = {
        signals: options.signals,
        emit: options.emit,
        idMap: options.idMap ?? createIdMap(),
        nodeParents: new Map(),
        disposes: [],
        keyFns: options.keyFns ?? {},
        handlers: options.handlers,
        idPrefix: options.idPrefix ?? "",
        listState: new Map(),
        listItemCounter: 1000, // IDs de items empiezan en 1000 para no chocar con IDs del IR
        workletAnims: new Map(),
    };

    // Render pass: walk del IR. Los effects se registran y emiten,
    // pero NO flushean. El llamador llama flush() al final.
    if (options.ir.root) {
        renderNode(options.ir.root, undefined, 0, ctx);
    }

    return {
        idMap: ctx.idMap,

        dispose: () => {
            for (const d of ctx.disposes) d();
            ctx.disposes.length = 0;
            for (const h of ctx.workletAnims.values()) h.cancel();
            ctx.workletAnims.clear();
        },

        detachFromParent: (nodeId: string) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            if (id === undefined) return;
            const parentId = ctx.nodeParents.get(id);
            if (parentId !== undefined) {
                ctx.emit({ op: "remove-child", parentId, childId: id });
            }
        },

        attachToParent: (nodeId: string, parentId: string, index: number) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            const pid = ctx.idMap.get(ctx.idPrefix + parentId);
            if (id !== undefined && pid !== undefined) {
                ctx.emit({ op: "insert-child", parentId: pid, childId: id, index });
            }
        },

        destroyNode: (nodeId: string) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            if (id !== undefined) {
                ctx.workletAnims.get(id)?.cancel();
                ctx.workletAnims.delete(id);
                ctx.emit({ op: "delete-node", id });
            }
        },

        moveNode: (nodeId: string, parentId: string, index: number) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            const pid = ctx.idMap.get(ctx.idPrefix + parentId);
            if (id !== undefined && pid !== undefined) {
                ctx.emit({ op: "move-child", parentId: pid, childId: id, index });
            }
        },
    };
}
