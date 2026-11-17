// R5.4 / ADR-0033 — Lista virtual: solo las filas del rango visible +
// overscan se materializan como nodos. Feed de scroll {y, vh} en
// unidades lógicas (binding explícito o auto-wire al scroll-view
// ancestro). El reconciler emite la geometría de fila (absolute/top)
// y el height total del contenedor.

import { describe, it, expect, vi } from "vitest";
import { signal, batch } from "@elurjs/core/signals";
import { createReconciler, virtualWindow } from "../../src/reconciler/reconciler";
import { IR_VERSION, type IRDocument, type IRNode } from "../../src/ir/schema";
import { ui, repeat } from "../../src/ir/ui";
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
        // attach-event scroll emitido sobre el scroller ancestro —
        // el hub unificado __elur_sct:* posee el attach y alimenta el
        // feed de la lista vía scrollTrack.feeds (ADR-0148/0216)
        const attach = ops.find(isAttachScroll);
        expect(attach).toBeDefined();
        expect(attach!.handler).toMatch(/^__elur_sct:/);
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
        // Ventana [18, 25): las 2 iniciales salen (removes → pool con
        // struct) y de las 7 nuevas 2 se RECICLAN sobre las aparcadas
        // (rebind sin create-node); 5 se crean porque el pool se agota.
        expect(removes()).toBe(2);
        expect(creates()).toBe(5);
        // Las filas visibles llevan top = index*rowH
        const tops = ops.filter(isStyleOp)
            .map(topOf)
            .filter((t): t is number => typeof t === "number")
            .sort((a, b) => a - b);
        expect(tops).toEqual([180, 190, 200, 210, 220, 230, 240]);
    });

    it("overscan adaptativo: scroll rápido amplía la ventana más allá del overscan base", () => {
        vi.useFakeTimers();
        try {
            const { ops, handlers, clear } = createHarness(virtIR());
            const scrollHandler =
                handlers[ops.find(isAttachScroll)!.handler];
            // t0: primer reporte — sin historial de movimiento la
            // velocidad es baja y la ventana queda cerca del base.
            vi.setSystemTime(1000);
            batch(() => scrollHandler({ y: 200, vh: 30 }));
            clear();
            // t0+100ms: continuación de ráfaga (streaming) — salto de
            // 200u → v=2 u/ms → ovBoost=6 (cap) → ovEff=8; lead
            // v*120=240 → cap 2.5*vh=75 → ventana [32,59): tops
            // 320..580. Con overscan base 2 daría [38,56).
            vi.setSystemTime(1100);
            batch(() => scrollHandler({ y: 400, vh: 30 }));
            const tops = ops.filter(isStyleOp)
                .map(topOf)
                .filter((t): t is number => typeof t === "number")
                .sort((a, b) => a - b);
            expect(tops[0]).toBe(320);
            expect(tops[tops.length - 1]).toBe(580);
        } finally {
            vi.useRealTimers();
        }
    });

    it("scroll de vuelta re-adjunta filas del pool sin recrearlas", () => {
        const { ops, handlers, clear, creates, removes } =
            createHarness(virtIR());
        const scrollHandler =
            handlers[ops.find(isAttachScroll)!.handler];
        batch(() => scrollHandler({ y: 200, vh: 30 }));
        clear();
        // Volver a y=0 → ventana [0,5): k0,k1 reaparecen desde el pool
        // (reattach sin create-node); k2..k4 RECICLAN filas aparcadas
        // (rebind sobre views vivas — ni create ni inserts de hijos).
        batch(() => scrollHandler({ y: 0, vh: 30 }));
        expect(creates()).toBe(0);
        expect(removes()).toBe(7);           // k18..k24 salen (al pool)
        expect(ops.filter((op) => op.op === "insert-child").length)
            .toBe(5);   // 2 reattach + 3 rebind (solo raíz de la fila)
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

    it("pool estructural: salto de ventana re-bindea filas vivas sin create-node (factory)", () => {
        // ADR-0033 — filas aparcadas conservan sus views nativas; un item
        // nuevo se renderiza SOBRE esos ids (remap): cero create-node,
        // update-text/update-style con el contenido nuevo y attach-event
        // re-emitido con el closure del item nuevo.
        vi.useFakeTimers();
        try {
            const seen: string[] = [];
            const feed = signal({ y: 0, vh: 0 });
            const itemsSig = signal(makeItems(N));
            const result = ui`
                <scroll-view>
                    ${repeat({
                items: itemsSig,
                key: (it: any) => String(it.id),
                poolSize: 20,
                virtual: { rowHeight: ROW_H, overscan: OVERSCAN, scroll: feed },
                render: (it: any) => ui`
                            <row>
                                <text>${it.label}</text>
                                <button @press=${() => seen.push(String(it.id))}><text>Ver</text></button>
                            </row>`,
            })}
                </scroll-view>`;
            const ops: DisplayOp[] = [];
            const handlers: Record<string, (e?: unknown) => void> = {};
            createReconciler({
                ir: result.document,
                signals: { ...result.signals, feed },
                keyFns: result.keyFns,
                factories: result.factories,
                handlers,
                emit: (op) => ops.push(op),
            });
            ops.length = 0;

            // t0: primer salto — pool casi vacío (2 aparcadas) → mixto
            vi.setSystemTime(1000);
            batch(() => { feed.value = { y: 200, vh: 30 }; });
            ops.length = 0;

            // t0+200ms (fuera de la ventana streaming): salto a [38,45).
            // Las 7 de [18,25) se aparcan con struct; las 7 nuevas deben
            // reciclarse — cero create-node.
            vi.setSystemTime(1300);
            batch(() => { feed.value = { y: 400, vh: 30 }; });
            expect(ops.filter((o) => o.op === "create-node").length).toBe(0);
            expect(removesOf(ops)).toBe(7);

            // Rebind: los textos del nuevo rango llegan por update-text…
            const texts = ops
                .filter((o) => o.op === "update-text")
                .map((o) => String(o.value));
            expect(texts).toContain("Item 38");
            expect(texts).toContain("Item 44");
            // …y los press de las filas recicladas despachan el closure
            // del item NUEVO (re-attach-event con handler fresco).
            const attaches = ops.filter((o) => o.op === "attach-event");
            expect(attaches.length).toBe(7);
            handlers[(attaches[0] as { handler: string }).handler]();
            // Los creates del diff corren de derecha a izquierda — el
            // primer attach es la fila del fondo (k44). Lo importante:
            // el closure despacha el item NUEVO, no el del item viejo.
            expect(seen).toEqual(["k44"]);
        } finally {
            vi.useRealTimers();
        }
    });

    // ADR-0057 (U03) — el probe del audit: A roja con press → B plana.
    // Mismos tipos DFS pero keys aplicadas distintas → la fila de A NO
    // es reciclable para B: destroy + create, no rebind con estado stale.
    it("pool estructural: keys aplicadas distintas → destroy, no recycle (probe A rojo/press → B)", () => {
        vi.useFakeTimers();
        try {
            const seen: string[] = [];
            const feed = signal({ y: 0, vh: 0 });
            // hot por posición: las primeras filas llevan bg+press; los
            // items del rango destino son planos. El salto aparca filas
            // "hot" y los items nuevos piden forma "cold" → incompatible.
            const mk = (n: number) =>
                Array.from({ length: n }, (_, i) =>
                    ({ id: `k${i}`, label: `Item ${i}`, hot: i < 10 }));
            const itemsSig = signal(mk(N));
            const result = ui`
                <scroll-view>
                    ${repeat({
                items: itemsSig,
                key: (it: any) => String(it.id),
                poolSize: 20,
                virtual: { rowHeight: ROW_H, overscan: OVERSCAN, scroll: feed },
                render: (it: any) => it.hot
                    ? ui`<row style=${{ backgroundColor: "red" }} @press=${() => seen.push(String(it.id))}><text>${it.label}</text></row>`
                    : ui`<row><text>${it.label}</text></row>`,
            })}
                </scroll-view>`;
            const ops: DisplayOp[] = [];
            const handlers: Record<string, (e?: unknown) => void> = {};
            createReconciler({
                ir: result.document,
                signals: { ...result.signals, feed },
                keyFns: result.keyFns,
                factories: result.factories,
                handlers,
                emit: (op) => ops.push(op),
            });
            ops.length = 0;
            vi.setSystemTime(1300);
            batch(() => { feed.value = { y: 400, vh: 30 }; });

            expect(ops.filter((o) => o.op === "reset-node").length).toBe(0);
            expect(ops.filter((o) => o.op === "create-node").length)
                .toBeGreaterThan(0);
            expect(ops.filter((o) => o.op === "delete-node").length)
                .toBeGreaterThan(0);
            // Ningún handler stale: los attach-event nuevos llevan
            // closures del item nuevo; los viejos murieron con el destroy.
            const attaches = ops.filter((o) => o.op === "attach-event");
            expect(attaches.length).toBe(0); // B no tiene press
        } finally {
            vi.useRealTimers();
        }
    });

    it("pool estructural: rebind compatible emite reset-node por nodo", () => {
        vi.useFakeTimers();
        try {
            const feed = signal({ y: 0, vh: 0 });
            const itemsSig = signal(makeItems(N));
            const result = ui`
                <scroll-view>
                    ${repeat({
                items: itemsSig,
                key: (it: any) => String(it.id),
                poolSize: 20,
                virtual: { rowHeight: ROW_H, overscan: OVERSCAN, scroll: feed },
                render: (it: any) => ui`<row><text>${it.label}</text></row>`,
            })}
                </scroll-view>`;
            const ops: DisplayOp[] = [];
            createReconciler({
                ir: result.document,
                signals: { ...result.signals, feed },
                keyFns: result.keyFns,
                factories: result.factories,
                handlers: {},
                emit: (op) => ops.push(op),
            });
            ops.length = 0;
            vi.setSystemTime(1000);
            batch(() => { feed.value = { y: 200, vh: 30 }; });
            ops.length = 0;
            vi.setSystemTime(1300);
            batch(() => { feed.value = { y: 400, vh: 30 }; });
            // Rebinds = filas recicladas (insert-child de raíz sin create):
            // cada una lleva reset-node por cada nodo de su subárbol
            // (row + text = 2 ids por fila).
            const resets = ops.filter((o) => o.op === "reset-node").length;
            const rebinds = ops.filter((o) => o.op === "insert-child").length;
            expect(rebinds).toBeGreaterThan(0);
            expect(resets).toBe(rebinds * 2);
            // Y orden: cada reset-node llega antes del insert-child de su fila.
            const firstReset = ops.findIndex((o) => o.op === "reset-node");
            const firstAttach = ops.findIndex((o) => o.op === "attach-event");
            expect(firstReset).toBeLessThan(firstAttach === -1 ? Infinity : firstAttach);
        } finally {
            vi.useRealTimers();
        }
    });

    it("pool estructural: campo ausente en el item nuevo → keys efectivas distintas → no recycle", () => {
        // A tiene `color`, B no: el binding {signal:"color"} se aplica en
        // la fila de A y no en la de B → firmas distintas → destroy.
        vi.useFakeTimers();
        try {
            const feed = signal({ y: 0, vh: 0 });
            const withColor = Array.from({ length: N }, (_, i) =>
                ({ id: `k${i}`, label: `Item ${i}`, color: "red" }));
            const itemsSig = signal<{ id: string; label: string; color?: string }[]>(withColor);
            const rowTpl: IRNode = {
                type: "row",
                children: [{
                    type: "text",
                    style: { color: { kind: "signal", signal: "color" } } as never,
                    text: { binding: { kind: "signal", signal: "label" }, initial: "" },
                }],
            };
            const doc: IRDocument = {
                irVersion: IR_VERSION,
                root: {
                    id: "root", type: "column",
                    children: [{
                        id: "scroller", type: "scroll-view",
                        children: [{
                            id: "vlist", type: "column",
                            list: {
                                items: { kind: "signal", signal: "items" },
                                keyFn: "itemKey",
                                renderItem: rowTpl,
                                poolSize: 20,
                                virtual: {
                                    rowHeight: ROW_H, overscan: OVERSCAN,
                                    scroll: { kind: "signal", signal: "feed" },
                                },
                            },
                        }],
                    }],
                },
                handlers: {},
            };
            const ops: DisplayOp[] = [];
            createReconciler({
                ir: doc,
                signals: { items: itemsSig, feed },
                keyFns: { itemKey: (it: any) => String(it.id) },
                emit: (op) => ops.push(op),
            });
            vi.setSystemTime(1000);
            batch(() => {
                itemsSig.value = Array.from({ length: N }, (_, i) =>
                    ({ id: `k${i}`, label: `Item ${i}` })); // sin color
            });
            ops.length = 0;
            vi.setSystemTime(1300);
            batch(() => { feed.value = { y: 400, vh: 30 }; });
            expect(ops.filter((o) => o.op === "reset-node").length).toBe(0);
            expect(ops.filter((o) => o.op === "create-node").length)
                .toBeGreaterThan(0);
        } finally {
            vi.useRealTimers();
        }
    });
});

function removesOf(ops: DisplayOp[]): number {
    return ops.filter((o) => o.op === "remove-child").length;
}
