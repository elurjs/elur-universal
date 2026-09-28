// ADR-0087 §scroll — registry de scroll-worklets por nodo lista.
// `list.scrollFx` declara un worklet conducido por el offset del
// RecyclerView: el reconciler registra al montar el nodo y retira al
// destruirlo (teardown cubierto por el dispose del binding). El
// UIThreadRunner lo consume como spec kind:"scroll" — un driver
// continuo que se re-evalúa cuando la signal "__scroll_<nodeId>"
// cambia, sin despertar el JsThread.
//
// Vive en globalThis: reconciler y runner pueden venir de bundles
// distintos (paridad) — un Map de módulo partiría el contrato.

import type { Worklet } from "./worklet";

type Listener = (nodeId: number, wk: Worklet | null) => void;

type Registry = {
    map: Map<number, Worklet>;
    subs: Listener[];
};

const g = globalThis as { __elurScrollWk?: Registry };
const reg: Registry = g.__elurScrollWk ??= { map: new Map(), subs: [] };

/** Monta scrollFx para el nodo lista — notifica al runner si está. */
export function uiScrollAdd(nodeId: number, wk: Worklet): void {
    reg.map.set(nodeId, wk);
    for (const fn of reg.subs) fn(nodeId, wk);
}

/** Destroy del nodo lista — cancela el worklet vivo en el contexto UI. */
export function uiScrollDrop(nodeId: number): void {
    if (reg.map.delete(nodeId)) {
        for (const fn of reg.subs) fn(nodeId, null);
    }
}

export function uiScrollOnChange(fn: Listener): () => void {
    reg.subs.push(fn);
    return () => {
        const i = reg.subs.indexOf(fn);
        if (i >= 0) reg.subs.splice(i, 1);
    };
}

/** Snapshot para el install — nodos montados antes del runner. */
export function uiScrollDrain(): Array<[number, Worklet]> {
    return Array.from(reg.map.entries());
}
