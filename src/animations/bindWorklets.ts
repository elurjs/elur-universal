// ADR-0087 §bind — registry de row-worklets por nodo lista.
// `list.rowFx` declara un worklet evaluado SÍNCRONO dentro del
// onBindViewHolder nativo: la fn recibe (position, row) donde `row` es
// un proxy que escribe props compositor sobre el itemView siendo
// bindeado — la fila nace ya transformada, sin despertar el JsThread
// ni esperar un frame. El reconciler registra al montar la lista y
// retira al destruirla; el UIThreadRunner lo consume como spec
// kind:"bind".
//
// Vive en globalThis: reconciler y runner pueden venir de bundles
// distintos (paridad) — un Map de módulo partiría el contrato.

import type { Worklet } from "./worklet";

type Listener = (nodeId: number, wk: Worklet | null) => void;

type Registry = {
    map: Map<number, Worklet>;
    subs: Listener[];
};

const g = globalThis as { __elurBindWk?: Registry };
const reg: Registry = g.__elurBindWk ??= { map: new Map(), subs: [] };

/** Monta rowFx para el nodo lista — notifica al runner si está. */
export function uiBindWkAdd(nodeId: number, wk: Worklet): void {
    reg.map.set(nodeId, wk);
    for (const fn of reg.subs) fn(nodeId, wk);
}

/** Destroy del nodo lista — cancela el worklet vivo en el contexto UI. */
export function uiBindWkDrop(nodeId: number): void {
    if (reg.map.delete(nodeId)) {
        for (const fn of reg.subs) fn(nodeId, null);
    }
}

export function uiBindWkOnChange(fn: Listener): () => void {
    reg.subs.push(fn);
    return () => {
        const i = reg.subs.indexOf(fn);
        if (i >= 0) reg.subs.splice(i, 1);
    };
}

/** Snapshot para el install — listas montadas antes del runner. */
export function uiBindWkDrain(): Array<[number, Worklet]> {
    return Array.from(reg.map.entries());
}
