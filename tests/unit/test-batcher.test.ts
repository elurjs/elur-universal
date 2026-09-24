// @vitest-environment jsdom
// F13/R2.1 — coalescencia estable: el stream coalescido debe producir el
// mismo árbol que la ejecución secuencial. Las barreras estructurales
// (create/delete/reparent/attach y cambios de identidad `as`) impiden
// que una op de update cruce hacia atrás sobre ellas.
import { describe, it, expect, vi } from "vitest";
import { createDisplayListBatcher } from "../../src/backends/web/batcher";
import { createWebApplier } from "../../src/backends/web";
import type { DisplayOp } from "../../src/transport/format";

/** Aplica ops ya coalescidas por el batcher y devuelve el orden aplicado. */
function appliedOrder(ops: DisplayOp[]): DisplayOp[] {
    const applied: DisplayOp[] = [];
    const b = createDisplayListBatcher((o) => applied.push(o));
    for (const op of ops) b.emit(op);
    b.flushSync();
    b.destroy();
    return applied;
}

describe("coalescer web — orden estable (F13/R2.1)", () => {
    it("update-props(as) NO se reordena tras attach-event", () => {
        // El bug auditado: create → update(as) → attach → insert
        // quedaba create → attach → insert → update(as): el listener se
        // enlazaba al <button> y el swap a <a> lo perdía.
        const ops: DisplayOp[] = [
            { op: "create-node", id: 1, type: "button" },
            { op: "update-props", id: 1, changedProps: { as: "a" } },
            { op: "attach-event", id: 1, event: "press", handler: "h1" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
        ];
        const applied = appliedOrder(ops);
        const idxAs = applied.findIndex((o) => o.op === "update-props");
        const idxAttach = applied.findIndex((o) => o.op === "attach-event");
        expect(idxAs).toBeGreaterThanOrEqual(0);
        expect(idxAttach).toBeGreaterThanOrEqual(0);
        expect(idxAs).toBeLessThan(idxAttach);
    });

    it("listener sobrevive al swap de tag en el stream coalescido", () => {
        const spy = vi.fn();
        const container = document.createElement("div");
        const app = createWebApplier(container, { h1: spy });
        for (const op of [
            { op: "create-node", id: 1, type: "button" },
            { op: "update-props", id: 1, changedProps: { as: "a" } },
            { op: "attach-event", id: 1, event: "press", handler: "h1" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
        ] as DisplayOp[]) app.emit(op);
        app.flush();

        const el = container.querySelector("a");
        expect(el).toBeTruthy();
        el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(spy).toHaveBeenCalledTimes(1);
        app.destroy();
    });

    it("equivalencia: stream coalescido ≡ secuencial (árbol y listeners)", () => {
        const spy = vi.fn();
        const ops: DisplayOp[] = [
            { op: "create-node", id: 1, type: "column" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
            { op: "create-node", id: 2, type: "text" },
            { op: "update-text", id: 2, value: "primero" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "update-text", id: 2, value: "segundo" },
            { op: "update-style", id: 2, style: { color: "red" } as never },
            { op: "update-style", id: 2, style: { color: "blue" } as never },
            { op: "create-node", id: 3, type: "button" },
            { op: "update-props", id: 3, changedProps: { as: "a", label: "go" } },
            { op: "attach-event", id: 3, event: "press", handler: "h1" },
            { op: "insert-child", parentId: 1, childId: 3, index: 1 },
            { op: "update-text", id: 2, value: "final" },
        ];

        const run = (coalesced: boolean) => {
            const c = document.createElement("div");
            const app = createWebApplier(c, { h1: spy });
            for (const op of ops) {
                app.emit(op);
                if (!coalesced) app.flush();   // flush por op = secuencial
            }
            app.flush();
            return { c, destroy: () => app.destroy() };
        };

        const seq = run(false);
        const coal = run(true);
        try {
            expect(coal.c.innerHTML).toBe(seq.c.innerHTML);
            expect(coal.c.querySelector("span")!.textContent).toBe("final");

            // U10: dispatch ANTES de destroy — tras el teardown los
            // listeners DOM están retirados explícitamente.
            coal.c.querySelector("a")!.dispatchEvent(
                new MouseEvent("click", { bubbles: true }));
            expect(spy).toHaveBeenCalled();
        } finally {
            seq.destroy();
            coal.destroy();
        }
    });

    it("updates del mismo nodo coalescean solo dentro de su segmento", () => {
        const ops: DisplayOp[] = [
            { op: "create-node", id: 1, type: "text" },
            { op: "update-text", id: 1, value: "a" },
            { op: "update-text", id: 1, value: "b" },   // merge → "b"
            { op: "attach-event", id: 1, event: "press", handler: "h" },
            { op: "update-text", id: 1, value: "c" },   // no cruza el attach
            { op: "update-text", id: 1, value: "d" },   // merge → "d"
        ];
        const applied = appliedOrder(ops);
        const texts = applied.filter((o) => o.op === "update-text");
        expect(texts).toHaveLength(2);
        expect((texts[0] as { value: string }).value).toBe("b");
        expect((texts[1] as { value: string }).value).toBe("d");
        // y el attach queda entre ambos segmentos de update
        const idxAttach = applied.findIndex((o) => o.op === "attach-event");
        expect(applied.indexOf(texts[0])).toBeLessThan(idxAttach);
        expect(applied.indexOf(texts[1])).toBeGreaterThan(idxAttach);
    });
});
