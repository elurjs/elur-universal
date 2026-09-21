// R5.4 / ADR-0033 — Lista virtual: solo las filas del rango visible +
// overscan se materializan como nodos. Feed de scroll {y, vh} en
// unidades lógicas (binding explícito o auto-wire al scroll-view
// ancestro). El reconciler emite la geometría de fila (absolute/top)
// y el height total del contenedor.

import { describe, it, expect } from "vitest";
import { signal, batch } from "@elurjs/core/signals";
import { createReconciler, virtualWindow } from "../../src/reconciler/reconciler";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

const ROW_H = 10;
const OVERSCAN = 2;
const N = 100;

function makeItems(n: number) {
    return Array.from({ length: n }, (_, i) => ({ id: `k${i}`, label: `Item ${i}` }));
}

/** scroll-view > list(virtual) — la lista auto-cablea el scroll del padre. */
function virtIR(withBinding = false): IRDocument {
    return {
        irVersion: IR_VERSION,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "scroller",
                    type: "scroll-view",
                    children: [
                        {
                            id: "vlist",
                            type: "column",
                            list: {
                                items: { kind: "signal", signal: "items" },
                                keyFn: "itemKey",
                                renderItem: {
                                    type: "row",
                                    children: [
                                        {
                                            type: "text",
                                            text: {
                                                binding: { kind: "signal", signal: "label" },
                                                initial: "",
                                            },
                                        },
                                    ],
                                },
                                poolSize: 20,
                                virtual: {
                                    rowHeight: ROW_H,
                                    overscan: OVERSCAN,
                                    ...(withBinding
                                        ? { scroll: { kind: "signal" as const, signal: "feed" } }
                                        : {}),
                                },
                            },
                        },
                    ],
                },
            ],
        },
        handlers: {},
    };
}

function itemKey(item: any): string {
    return String(item.id);
}

function createHarness(ir: IRDocument, extraSignals: Record<string, any> = {}) {
    const ops: DisplayOp[] = [];
    const items = signal(makeItems(N));
    const handlers: Record<string, (e?: unknown) => void> = {};
    const handle = createReconciler({
        ir,
        signals: { items, ...extraSignals },
        emit: (op) => ops.push(op),
        keyFns: { itemKey },
        handlers,
    });
    const clear = () => { ops.length = 0; };
    const countOp = (pred: (op: DisplayOp) => boolean) => ops.filter(pred).length;
    const creates = () => countOp((op) => op.op === "create-node" && op.type === "row");
    const removes = () => countOp((op) => op.op === "remove-child");
    const inserts = () => countOp((op) => op.op === "insert-child");
    return { ops, items, handlers, handle, clear, creates, removes, inserts };
}

type AttachOp = Extract<DisplayOp, { op: "attach-event" }>;
type StyleOp = Extract<DisplayOp, { op: "update-style" }>;
const isAttachScroll = (op: DisplayOp): op is AttachOp =>
    op.op === "attach-event" && op.event === "scroll";
const isStyleOp = (op: DisplayOp): op is StyleOp => op.op === "update-style";
const topOf = (op: StyleOp) =>
    (op.style as Record<string, unknown>).top as number | undefined;
const heightOf = (op: StyleOp) =>
    (op.style as Record<string, unknown>).height as number | undefined;

describe("R5.4 — lista virtual (ADR-0033)", () => {
    it("virtualWindow: ventana acotada por viewport + overscan, clamp en bordes", () => {
        // vh=0 → ventana mínima de overscan filas
        expect(virtualWindow(100, 0, 0, 10, 2)).toEqual({ start: 0, end: 2 });
        // viewport de 30 px → 3 visibles + 2 overscan por lado
        expect(virtualWindow(100, 0, 30, 10, 2)).toEqual({ start: 0, end: 5 });
        // scroll a y=200 → filas 18..24
        expect(virtualWindow(100, 200, 30, 10, 2)).toEqual({ start: 18, end: 25 });
        // clamp final (fila visible 99 − overscan 2)
        expect(virtualWindow(100, 990, 30, 10, 2)).toEqual({ start: 97, end: 100 });
        // lista vacía
        expect(virtualWindow(0, 50, 30, 10, 2)).toEqual({ start: 0, end: 0 });
    });

    it("auto-wire: attach-event scroll sobre el scroll-view ancestro + ventana inicial acotada", () => {
        const { ops, handlers } = createHarness(virtIR());
        // vh=0 inicial → solo overscan filas materializadas (no las 100)
        const rowCreates = ops.filter(
            (op) => op.op === "create-node" && op.type === "row",
        );
        expect(rowCreates.length).toBe(OVERSCAN);
        // attach-event scroll emitido sobre el scroller ancestro
        const attach = ops.find(isAttachScroll);
        expect(attach).toBeDefined();
        expect(attach!.handler).toMatch(/^__elur_vscroll:/);
        expect(handlers[attach!.handler]).toBeDefined();
        // height del contenedor = N * rowH (rango de scroll real)
        const heightOp = ops.filter(isStyleOp).find(
            (op) => heightOf(op) === N * ROW_H,
        );
        expect(heightOp).toBeDefined();
    });

    it("feed de scroll desplaza la ventana: filas acotadas y tops correctos", () => {
        const { ops, handlers, clear, creates, removes } =
            createHarness(virtIR());
        const attach = ops.find(isAttachScroll)!;
        const scrollHandler = handlers[attach.handler];
        clear();

        // Reportar viewport real + scroll a y=200
        batch(() => scrollHandler({ y: 200, vh: 30 }));
        // Ventana [18, 25): las 2 iniciales salen (removes) y las 7
        // nuevas se crean (el pool estaba vacío para esas keys).
        expect(removes()).toBe(2);
        expect(creates()).toBe(7);
        // Las filas visibles llevan top = index*rowH
        const tops = ops.filter(isStyleOp)
            .map(topOf)
            .filter((t): t is number => typeof t === "number")
            .sort((a, b) => a - b);
        expect(tops).toEqual([180, 190, 200, 210, 220, 230, 240]);
    });

    it("scroll de vuelta re-adjunta filas del pool sin recrearlas", () => {
        const { ops, handlers, clear, creates, removes } =
            createHarness(virtIR());
        const scrollHandler =
            handlers[ops.find(isAttachScroll)!.handler];
        batch(() => scrollHandler({ y: 200, vh: 30 }));
        clear();
        // Volver a y=0 → ventana [0,5): k0,k1 reaparecen desde el pool
        // (reattach sin create-node); k2..k4 se crean nuevas.
        batch(() => scrollHandler({ y: 0, vh: 30 }));
        expect(creates()).toBe(3);           // solo las que nunca existieron
        expect(removes()).toBe(7);           // k18..k24 salen (al pool)
        expect(ops.filter((op) => op.op === "insert-child").length)
            .toBe(8);   // 2 reattach + 3 filas nuevas (fila + texto hijo)
    });

    it("binding scroll explícito alimenta la ventana sin auto-wire", () => {
        const feed = signal({ y: 0, vh: 0 });
        const { ops, clear, creates } =
            createHarness(virtIR(true), { feed });
        // Sin scroll-view wiring: no attach-event scroll
        expect(ops.find(isAttachScroll)).toBeUndefined();
        clear();
        batch(() => { feed.value = { y: 500, vh: 30 }; });
        // Ventana [48,55): entran ~7 filas nuevas
        expect(creates()).toBeGreaterThan(0);
        const tops = ops.filter(isStyleOp)
            .map(topOf)
            .filter((t): t is number => typeof t === "number");
        expect(Math.min(...tops)).toBe(480);
        expect(Math.max(...tops)).toBe(540);
    });

    it("shrink de items: la ventana se clampa y las filas extra se destruyen/aparcan", () => {
        const { ops, handlers, items, clear, removes } = createHarness(virtIR());
        const scrollHandler =
            handlers[ops.find(isAttachScroll)!.handler];
        batch(() => scrollHandler({ y: 500, vh: 30 })); // ventana ~[48,55)
        clear();
        batch(() => { items.value = makeItems(10); });
        // La ventana clampea a [0..10]: todas las filas 48.. salen
        expect(removes()).toBe(7);
        const heights = ops.filter(isStyleOp).map(heightOf)
            .filter((h): h is number => typeof h === "number");
        expect(heights[heights.length - 1]).toBe(10 * ROW_H);
    });
});
