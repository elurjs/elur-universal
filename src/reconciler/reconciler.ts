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

import { effect, signal, type Signal } from "@elurjs/core/signals";
import type { Binding, IRDocument, IRNode, Style } from "../ir/schema";
import { type DisplayOp, type IdMap, allocId, createIdMap, toId } from "../transport/format";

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
    /** Id numérico del nodo raíz renderizado (-1 si no hay root). */
    rootId: number;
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
    /** parentId → hijos, para destruir subárboles completos */
    nodeChildren: Map<number, number[]>;
    /** disposes de effects por nodo — se liberan al destruir su subárbol */
    disposesByNode: Map<number, Array<() => void>>;
    /** handler names que aportó un nodo al registry (filas factory) */
    nodeHandlers: Map<number, string[]>;
    /** id numérico → clave del idMap, para liberarla al destruir */
    nodeIrIds: Map<number, string>;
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

/** Registra un dispose bajo el nodo que lo creó (muere con su subárbol). */
function addDispose(ctx: ReconcilerContext, nodeId: number, d: () => void): void {
    const bucket = ctx.disposesByNode.get(nodeId);
    if (bucket) bucket.push(d);
    else ctx.disposesByNode.set(nodeId, [d]);
}

/** Registra id como hijo de parentId en el bookkeeping de subárboles. */
function trackChild(ctx: ReconcilerContext, parentId: number, id: number): void {
    ctx.nodeParents.set(id, parentId);
    const kids = ctx.nodeChildren.get(parentId);
    if (kids) kids.push(id);
    else ctx.nodeChildren.set(parentId, [id]);
}

/**
 * Destruye un subárbol en post-order: libera effects y handlers de cada
 * nodo, cancela worklets, limpia el bookkeeping y emite delete-node por
 * nodo (el backend solo borra el id recibido — los hijos no se liberan
 * solos de sus mapas). El estado del modelo ya no existe para estos
 * nodos: esto es destroy, no detach (F01).
 */
function destroySubtree(id: number, ctx: ReconcilerContext): void {
    const kids = ctx.nodeChildren.get(id);
    if (kids) {
        for (const k of kids) destroySubtree(k, ctx);
    }
    const ds = ctx.disposesByNode.get(id);
    if (ds) {
        for (const d of ds) d();
        ctx.disposesByNode.delete(id);
    }
    ctx.workletAnims.get(id)?.cancel();
    ctx.workletAnims.delete(id);
    const hs = ctx.nodeHandlers.get(id);
    if (hs) {
        if (ctx.handlers) for (const h of hs) delete ctx.handlers[h];
        ctx.nodeHandlers.delete(id);
    }
    ctx.nodeChildren.delete(id);
    ctx.nodeParents.delete(id);
    ctx.listState.delete(id);
    const irKey = ctx.nodeIrIds.get(id);
    if (irKey !== undefined) {
        ctx.idMap.delete(irKey);
        ctx.nodeIrIds.delete(id);
    }
    ctx.emit({ op: "delete-node", id });
}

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
 * Diff de keys minimal — LIS + colocación por ancla (F04).
 *
 * Las keys que NO necesitan moverse son las de la subsecuencia creciente
 * más larga (LIS) de posiciones antiguas en el orden nuevo — su orden
 * relativo ya es el final. El resto se coloca explícitamente antes de su
 * ancla (la key ya procesada a la derecha), procesando newKeys de
 * derecha a izquierda. Rotación de N items → 1 move; el algoritmo
 * anterior movía cada posición desalineada (rotación → N-1 moves).
 *
 * Las posiciones se simulan sobre `cur` para que cada índice emitido sea
 * válido en el momento en que el host aplique la op (las ops se aplican
 * en orden de emisión). Keys duplicadas = identidad ambigua → error.
 */
function diffKeyed(
    oldKeys: string[],
    newKeys: string[],
    items: any[],
): ListDiffOp[] {
    const ops: ListDiffOp[] = [];

    const newSet = new Set<string>();
    for (const k of newKeys) {
        if (!newSet.add(k)) {
            throw new Error(`[elur] duplicate key "${k}" in keyed list`);
        }
    }
    const oldPos = new Map<string, number>();
    oldKeys.forEach((k, i) => oldPos.set(k, i));

    // Removes primero: se resuelven por id, sin índice. `cur` simula el
    // array del host = keys viejas que sobreviven, en su orden actual.
    const cur: string[] = [];
    for (const k of oldKeys) {
        if (newSet.has(k)) cur.push(k);
        else ops.push({ type: "remove", key: k, newIndex: -1 });
    }
    const posOf = new Map<string, number>(cur.map((k, i) => [k, i]));

    // LIS sobre las posiciones antiguas de las keys nuevas presentes
    // (los creates tienen -1 y nunca son estables).
    const stable = new Set(lisIndices(newKeys.map((k) => oldPos.get(k) ?? -1)));

    const rebuildPos = () => {
        posOf.clear();
        cur.forEach((k, i) => posOf.set(k, i));
    };

    for (let i = newKeys.length - 1; i >= 0; i--) {
        const key = newKeys[i];
        // Ancla = key ya colocada a la derecha (i+1). Su posición actual
        // en `cur` es donde va el nuevo elemento.
        const anchorIdx = i + 1 < newKeys.length ? posOf.get(newKeys[i + 1])! : cur.length;
        const curIdx = posOf.get(key);

        if (curIdx === undefined) {
            // Item nuevo — create + insert antes del ancla.
            ops.push({ type: "create", key, item: items[i], newIndex: anchorIdx });
            cur.splice(anchorIdx, 0, key);
            rebuildPos();
            continue;
        }

        // Ya justo antes del ancla (o último sin ancla) → posición
        // relativa correcta, ninguna op necesaria.
        if (curIdx === anchorIdx - 1) continue;
        // Estable (LIS): su orden relativo ya es el final — confiar.
        if (stable.has(i)) continue;

        // Move: sacar de curIdx e insertar antes del ancla. Tras la
        // extracción el ancla baja una posición si k estaba antes de ella.
        const target = curIdx < anchorIdx ? anchorIdx - 1 : anchorIdx;
        ops.push({ type: "move", key, newIndex: target });
        cur.splice(curIdx, 1);
        cur.splice(target, 0, key);
        rebuildPos();
    }

    return ops;
}

/**
 * Índices de la subsecuencia estrictamente creciente más larga de
 * `seq` (las entradas -1 — items nuevos — se ignoran). Patience sort
 * con reconstrucción de padres. O(n log n).
 */
function lisIndices(seq: number[]): number[] {
    const tails: number[] = [];      // tails[l] = índice en seq del final del mejor LIS de largo l+1
    const prev = new Int32Array(seq.length).fill(-1);
    for (let i = 0; i < seq.length; i++) {
        const v = seq[i];
        if (v < 0) continue;
        // binary search: primer l con seq[tails[l]] >= v
        let lo = 0, hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (seq[tails[mid]] < v) lo = mid + 1; else hi = mid;
        }
        if (lo > 0) prev[i] = tails[lo - 1];
        tails[lo] = i;
    }
    const out: number[] = [];
    for (let i = tails.length - 1, cur = tails[tails.length - 1]; i >= 0; i--, cur = prev[cur]) {
        out[i] = cur;
    }
    return out;
}

/**
 * CONTRATO F04/R5.2 — keys duplicadas son error de programación: la
 * identidad keyed exige unicidad. Política determinista: gana la
 * PRIMERA ocurrencia, las siguientes se descartan del render y se
 * reportan vía `console.warn` una vez por pasada de diff (guarded —
 * en motores sin console no-op). Se valida en render inicial y en cada
 * update, sobre el array completo (no incremental) para que una key
 * reinsertada tras ser removida no cuente como duplicada.
 */
function dedupeKeys(items: any[], keys: string[]): { items: any[]; keys: string[] } {
    const seen = new Set<string>();
    const dups: string[] = [];
    const outItems: any[] = [];
    const outKeys: string[] = [];
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (seen.has(k)) {
            if (dups.indexOf(k) === -1) dups.push(k);
            continue;
        }
        seen.add(k);
        outItems.push(items[i]);
        outKeys.push(k);
    }
    if (dups.length && typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn(`[elur] keys duplicadas en lista keyed (primera ocurrencia gana): ${dups.join(", ")}`);
    }
    return { items: outItems, keys: outKeys };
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

    // Estado inicial de la lista (keys validadas — F04/R5.2)
    const initialRaw = (itemsSignal.value as any[]) ?? [];
    const initial = dedupeKeys(initialRaw, initialRaw.map(keyFn));
    const initialItems = initial.items;
    const initialKeys = initial.keys;
    const keyToId = new Map<string, number>();
    // key → {item, signals por campo} — para refrescar datos cuando la
    // key sobrevive con otro objeto (F04). Solo template-mode; las filas
    // factory cierran sobre su item en closures — misma key no refresca.
    const keyToItem = new Map<string, {
        item: unknown;
        fields?: Record<string, Signal<unknown>>;
    }>();

    const state = { keys: initialKeys, keyToId };
    ctx.listState.set(listId, state);

    // Render inicial: crear un nodo por cada item
    for (let i = 0; i < initialItems.length; i++) {
        const item = initialItems[i];
        const key = initialKeys[i];
        const itemTempId = ++ctx.listItemCounter;
        // renderListItem retorna el ID real asignado por toId()
        const rendered = renderListItem(renderItemTemplate, itemTempId, listId, i, item, ctx);
        keyToId.set(key, rendered.id);
        keyToItem.set(key, { item, fields: rendered.fields });
        trackChild(ctx, listId, rendered.id);
    }

    // Suscripción reactiva: cuando el signal cambia, hacer diff
    const dispose = effect(() => {
        const rawItems = (itemsSignal!.value as any[]) ?? [];
        const deduped = dedupeKeys(rawItems, rawItems.map(keyFn));
        const newItems = deduped.items;
        const newKeys = deduped.keys;
        const oldKeys = state.keys;
        const oldSet = new Set(oldKeys);

        const diffOps = diffKeyed(oldKeys, newKeys, newItems);

        for (const op of diffOps) {
            if (op.type === "create") {
                const itemTempId = ++ctx.listItemCounter;
                const rendered = renderListItem(renderItemTemplate, itemTempId, listId, op.newIndex, op.item, ctx);
                state.keyToId.set(op.key, rendered.id);
                keyToItem.set(op.key, { item: op.item, fields: rendered.fields });
                trackChild(ctx, listId, rendered.id);
            } else if (op.type === "remove") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "remove-child", parentId: listId, childId: itemId });
                    state.keyToId.delete(op.key);
                    keyToItem.delete(op.key);
                    // El item salió del modelo: destruir su subárbol —
                    // effects, handlers, worklets e ids (F01).
                    destroySubtree(itemId, ctx);
                }
            } else if (op.type === "move") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "move-child", parentId: listId, childId: itemId, index: op.newIndex });
                }
            }
            // noop: no hacer nada
        }

        // Refresh por key (F04): misma key + objeto distinto → copiar los
        // valores nuevos a los signals de la fila — conserva identidad,
        // handlers y estado local (foco) sin recrear el subárbol.
        for (let i = 0; i < newKeys.length; i++) {
            const key = newKeys[i];
            if (!oldSet.has(key)) continue;            // recién creado
            const rec = keyToItem.get(key);
            const newItem = newItems[i];
            if (!rec || !rec.fields || rec.item === newItem) continue;
            rec.item = newItem;
            if (newItem && typeof newItem === "object") {
                for (const [field, sig] of Object.entries(rec.fields)) {
                    const v = (newItem as Record<string, unknown>)[field];
                    // Un signal nuevo en el item aporta su valor actual;
                    // la fila conserva SU signal (la suscripción viva).
                    sig.value = isSignalLike(v) ? v.value : v;
                }
            }
        }

        state.keys = newKeys;
    });
    addDispose(ctx, listId, dispose);
}

/** Renderiza un item de lista. Dos modos (ADR-0014):
 *  - IRNode template: merge de itemSignals (campos → signals por nombre).
 *  - factory(item) → UIResult: cada fila renderiza su propio ui`` — sus
 *    signals se mergean al scope y sus handlers al registry compartido,
 *    así un @press de la fila cierra sobre el item real.
 *  Retorna el ID real del nodo raíz del item y, en template-mode, los
 *  signals por campo — el diff los usa para refrescar datos cuando la
 *  key sobrevive con otro objeto (F04). */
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
): { id: number; fields?: Record<string, Signal<unknown>> } {
    const savedSignals = ctx.signals;

    let root: IRNode;
    let factoryHandlers: string[] | undefined;
    let itemFields: Record<string, Signal<unknown>> | undefined;
    if (typeof template === "function") {
        const result = template(item);
        ctx.signals = { ...ctx.signals, ...result.signals };
        if (ctx.handlers) {
            factoryHandlers = Object.keys(result.handlers);
            Object.assign(ctx.handlers, result.handlers);
        }
        root = result.document.root;
    } else {
        // itemSignals: campos del item → signals REALES por nombre (F04 —
        // antes eran {value} falsos: no eran reactivos y no se podían
        // refrescar). Un signal del propio item pasa directo — sus
        // updates por campo fluyen a la fila.
        itemFields = {};
        if (item && typeof item === "object") {
            for (const [key, value] of Object.entries(item)) {
                itemFields[key] = isSignalLike(value)
                    ? (value as Signal<unknown>)
                    : signal(value);
            }
        }
        ctx.signals = { ...ctx.signals, ...itemFields };
        root = template;
    }

    const rootWithId: IRNode = { ...root, id: root.id ?? `item-${itemTempId}` };
    const actualId = renderNode(rootWithId, parentId, index, ctx);
    if (factoryHandlers?.length) ctx.nodeHandlers.set(actualId, factoryHandlers);
    ctx.signals = savedSignals;
    return { id: actualId, fields: itemFields };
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
    // Nodos sin id de autor: la key se deriva de un id reservado del
    // contador monotónico del mapa — nunca del size (R1.4, tras un
    // destroy el size decrece y la key colisionaría con una viva).
    let id: number;
    let irKey: string;
    if (node.id) {
        irKey = ctx.idPrefix + node.id;
        id = toId(ctx.idMap, irKey);
    } else {
        id = allocId(ctx.idMap);
        irKey = `auto-${id}`;
        ctx.idMap.set(irKey, id);
    }
    ctx.nodeIrIds.set(id, irKey);

    // platform-view resuelve módulo nativo por factory — op dedicada (ABI 14).
    // Selectores: los campos canónicos del schema son node.module/node.view
    // (F12 — un IR manual con ellos producía selectores vacíos porque solo
    // se leían de props). props.module/view queda como fallback: es donde
    // los deposita la interpolación de atributos de ui``.
    const isPlatformView = node.type === "platform-view";
    if (isPlatformView) {
        const { module: propModule, view: propView, ...rest } =
            (node.props ?? {}) as Record<string, unknown>;
        const module = node.module ?? propModule;
        const view = node.view ?? propView;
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

    // Track parent para detach e hijos para destroy en cascada
    if (parentId !== undefined) {
        trackChild(ctx, parentId, id);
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
                    const styleKey = key;
                    const nodeId = id;
                    // `ctx.signals` se restaura al scope padre al terminar el
                    // item de lista — el effect usa `sig` capturado, no el mapa.
                    const dispose = effect(() => {
                        sig.value; // suscribirse
                        ctx.emit({
                            op: "update-style", id: nodeId,
                            style: { [styleKey]: sig.value } as Style,
                        });
                    });
                    addDispose(ctx, id, dispose);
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
                        // Suscripción reactiva — `sig` capturado (no el mapa:
                        // tras renderListItem el scope vuelve al padre).
                        const propKey = key;
                        const nodeId = id;
                        const dispose = effect(() => {
                            sig.value; // suscribirse
                            ctx.emit(isPlatformView
                                ? { op: "update-platform-view-props", id: nodeId, changedProps: { [propKey]: sig.value } }
                                : { op: "update-props", id: nodeId, changedProps: { [propKey]: sig.value } });
                        });
                        addDispose(ctx, id, dispose);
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
        const initial = resolveText(node.text, ctx.signals);
        ctx.emit({ op: "update-text", id, value: initial });

        // Suscripción reactiva (update pass)
        // ADR-0002: el effect ejecuta síncrono y emite, pero NO flushea.
        // El flush es responsabilidad del llamador al final del walk.
        // `scope` captura el mapa activo al renderizar — en items de lista
        // `ctx.signals` vuelve al scope padre al terminar renderListItem y
        // el effect no encontraría las signals del item.
        //
        // UN solo effect por nodo de texto (F04): con M bindings se
        // creaban M effects y cada uno re-emitía el texto COMPLETO — un
        // batch() que cambiaba 2 signals producía 2 update-text idénticas.
        // El effect se suscribe a todas las signals referenciadas (batch
        // lo corre una vez por flush) y solo emite si el valor resuelto
        // cambió respecto al último emitido.
        const scope = ctx.signals;
        const referenced = collectReferencedSignals(node.text.binding);
        if (referenced.length > 0) {
            let last = initial;
            const dispose = effect(() => {
                for (const name of referenced) scope[name]?.value; // suscribirse
                const v = resolveText(node.text, scope);
                if (v !== last) {
                    last = v;
                    ctx.emit({ op: "update-text", id, value: v });
                }
            });
            addDispose(ctx, id, dispose);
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
        nodeChildren: new Map(),
        disposesByNode: new Map(),
        nodeHandlers: new Map(),
        nodeIrIds: new Map(),
        keyFns: options.keyFns ?? {},
        handlers: options.handlers,
        idPrefix: options.idPrefix ?? "",
        listState: new Map(),
        listItemCounter: 1000, // IDs de items empiezan en 1000 para no chocar con IDs del IR
        workletAnims: new Map(),
    };

    // Render pass: walk del IR. Los effects se registran y emiten,
    // pero NO flushean. El llamador llama flush() al final.
    const rootId = options.ir.root
        ? renderNode(options.ir.root, undefined, 0, ctx)
        : -1;

    return {
        idMap: ctx.idMap,
        rootId,

        dispose: () => {
            for (const ds of ctx.disposesByNode.values()) {
                for (const d of ds) d();
            }
            ctx.disposesByNode.clear();
            for (const h of ctx.workletAnims.values()) h.cancel();
            ctx.workletAnims.clear();
            ctx.nodeChildren.clear();
            ctx.nodeParents.clear();
            ctx.nodeHandlers.clear();
            ctx.nodeIrIds.clear();
            ctx.listState.clear();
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
                destroySubtree(id, ctx);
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
