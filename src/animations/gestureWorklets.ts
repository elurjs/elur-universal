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

import { signal, watch, type Signal } from "@elurjs/core/signals";
import { worklet, type DragRelease, type Worklet } from "./worklet";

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

/** Opciones de swipeDismiss (ADR-0089 §gestures). */
export type SwipeDismissOpts = {
    /** Signal bound al eje del gesto (translateX/Y del nodo). */
    signal: Signal<number>;
    /** Scratch de decisión: queda 1 cuando el gesto compromete el
     *  dismiss — vuelve al modelo vía finals al terminar el settle
     *  (watchable para navegar o desmontar). */
    dismissed: Signal<number>;
    /** Eje del gesto — "x" (default) | "y". */
    axis?: "x" | "y";
    /** Distancia lógica desde el ancla que compromete dismiss — default 96. */
    threshold?: number;
    /** Velocidad de fling (lógicas/s) alineada al arrastre que compromete
     *  aunque no llegue al umbral — default 800. */
    fling?: number;
    /** Destino del settle al comprometer (lógicas, con el signo del
     *  gesto) — default 480. */
    offscreen?: number;
    /** Física del spring de settle — ver DragRelease.spring. */
    spring?: DragRelease["spring"];
    /** Corre en el JsThread cuando el dismiss se confirma (finals). */
    onDismiss?: () => void;
};

/**
 * swipeDismiss — drag-to-dismiss declarativo sobre el canal drag
 * (ADR-0089 §gestures). El worklet sigue el dedo en el eje elegido
 * (anclado al translate vigente, patrón scratch) y al soltar decide en
 * el contexto UI: `|x| ≥ threshold` o fling alineado `v·dir > fling` →
 * commit (spring hacia ±offscreen y `dismissed=1` en los finals) o
 * snap-back (spring a la posición anclada y rearma el gesto).
 *
 * El src se genera con las constantes horneadas — la captura por
 * closure no existe en el contexto remoto (ADR-0088: fn.toString no
 * es fuente fiable bajo Hermes).
 */
export function swipeDismiss(opts: SwipeDismissOpts): Worklet {
    const axis = opts.axis ?? "x";
    const threshold = opts.threshold ?? 96;
    const fling = opts.fling ?? 800;
    const offscreen = opts.offscreen ?? 480;
    const anchor = signal(0);
    const target = signal(0);
    const { signal: pos, dismissed } = opts;
    const de = axis === "x" ? "dx" : "dy";
    const ve = axis === "x" ? "vx" : "vy";
    const src =
        `(dx,dy,p,vx,vy)=>{` +
        `if(p===1){anch.value=pos.value;return;}` +
        `if(p===2){pos.value=anch.value+${de};return;}` +
        `var x=pos.value,dir=x>=0?1:-1,c=Math.abs(x)>=${threshold}||${ve}*dir>${fling};` +
        `gone.value=c?1:0;to.value=c?dir*${offscreen}:0;}`;
    const fn = (dx: number, dy: number, p: number, vx: number, vy: number) => {
        const d = axis === "x" ? dx : dy;
        const v = axis === "x" ? vx : vy;
        if (p === 1) { anchor.value = pos.value; return; }
        if (p === 2) { pos.value = anchor.value + d; return; }
        const x = pos.value;
        const dir = x >= 0 ? 1 : -1;
        const c = Math.abs(x) >= threshold || v * dir > fling;
        dismissed.value = c ? 1 : 0;
        target.value = c ? dir * offscreen : 0;
    };
    if (opts.onDismiss) {
        const cb = opts.onDismiss;
        watch(dismissed, (v) => { if (v) cb(); });
    }
    return worklet(fn, {
        signals: { pos, anch: anchor, gone: dismissed, to: target },
        __src: src,
        release: {
            drive: "pos",
            target: "to",
            commit: "gone",
            spring: opts.spring,
        },
    });
}
