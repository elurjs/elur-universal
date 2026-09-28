// ADR-0087 §gestures — registry de gesture-worklets por nodo.
// `node.dragFx` declara un worklet conducido por el canal táctil del
// host: el OnTouchListener nativo alimenta las signals externas
// `__drag_<nodeId>_dx|_dy|_p` (delta en unidades lógicas + fase
// 1=down/2=move/0=up) directo al contexto UI sin cruzar el JsThread.
// El reconciler registra al montar el nodo y retira al destruirlo
// (dispose del binding). El UIThreadRunner lo consume como spec
// kind:"drag".
//
// Vive en globalThis: reconciler y runner pueden venir de bundles
// distintos (paridad) — un Map de módulo partiría el contrato.

import type { Worklet } from "./worklet";

type Listener = (nodeId: number, wk: Worklet | null) => void;

type Registry = {
    map: Map<number, Worklet>;
    subs: Listener[];
};

const g = globalThis as { __elurGestureWk?: Registry };
const reg: Registry = g.__elurGestureWk ??= { map: new Map(), subs: [] };

/** Monta dragFx para el nodo — notifica al runner si está. */
export function uiGestureAdd(nodeId: number, wk: Worklet): void {
    reg.map.set(nodeId, wk);
    for (const fn of reg.subs) fn(nodeId, wk);
}

/** Destroy del nodo — cancela el worklet vivo en el contexto UI. */
export function uiGestureDrop(nodeId: number): void {
    if (reg.map.delete(nodeId)) {
        for (const fn of reg.subs) fn(nodeId, null);
    }
}

export function uiGestureOnChange(fn: Listener): () => void {
    reg.subs.push(fn);
    return () => {
        const i = reg.subs.indexOf(fn);
        if (i >= 0) reg.subs.splice(i, 1);
    };
}

/** Snapshot para el install — nodos montados antes del runner. */
export function uiGestureDrain(): Array<[number, Worklet]> {
    return Array.from(reg.map.entries());
}
