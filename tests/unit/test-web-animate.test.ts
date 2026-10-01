// @vitest-environment jsdom
// Animación declarativa (ADR-0023): prop `animate` → WAAPI en web.

import { describe, it, expect, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import { renderIR, createWebApplier } from "../../src/backends/web";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";

const fadeIn = {
    keyframes: [{ opacity: 0 }, { opacity: 1 }],
    duration: 200,
};

function irWithAnimate(animate: unknown): IRDocument {
    return {
        irVersion: IR_VERSION,
        root: {
            id: "root",
            type: "column",
            children: [
                { id: "card", type: "text", text: "hi", props: { animate } },
            ],
        },
    };
}

async function withWAAPI(fn: (animate: ReturnType<typeof vi.fn>) => void | Promise<void>) {
    const animate = vi.fn();
    (HTMLElement.prototype as any).animate = animate;
    try {
        await fn(animate);
    } finally {
        delete (HTMLElement.prototype as any).animate;
    }
}

describe("prop animate (ADR-0023)", () => {
    it("spec estático → el.animate con keyframes y opciones", () =>
        withWAAPI((animate) => {
            renderIR({ ir: irWithAnimate(fadeIn), container: document.createElement("div"), handlers: {} });
            expect(animate).toHaveBeenCalledTimes(1);
            const [keyframes, opts] = animate.mock.calls[0];
            expect(keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
            expect(opts.duration).toBe(200);
            expect(opts.iterations).toBe(1);
        }));

    it("iterations:-1 → Infinity (JSON no transporta Infinity)", () =>
        withWAAPI((animate) => {
            renderIR({
                ir: irWithAnimate({ ...fadeIn, iterations: -1 }),
                container: document.createElement("div"), handlers: {},
            });
            expect(animate.mock.calls[0][1].iterations).toBe(Infinity);
        }));

    it("animate bound a signal → replay al cambiar el spec", () =>
        withWAAPI(async (animate) => {
            const spec = signal<any>(fadeIn);
            const doc: IRDocument = {
                irVersion: IR_VERSION,
                root: {
                    id: "root", type: "column",
                    children: [{
                        id: "c", type: "text", text: "x",
                        props: { animate: { kind: "signal", signal: "anim" } },
                    }],
                },
            };
            const r = renderIR({
                ir: doc, container: document.createElement("div"),
                signals: { anim: spec }, handlers: {},
            });
            const before = animate.mock.calls.length;
            expect(before).toBeGreaterThan(0); // valor inicial aplicado
            spec.value = { keyframes: [{ transform: "scale(0)" }, { transform: "scale(1)" }], duration: 100 };
            // effect (signal) → emit → cola del batcher → flush por rAF
            await new Promise((res) => requestAnimationFrame(() => res(null)));
            expect(animate.mock.calls.length).toBeGreaterThan(before);
            expect(animate.mock.calls[animate.mock.calls.length - 1][1].duration).toBe(100);
        }));

    it("animate-exit → delete-node anima y remueve tras finished", async () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        let resolveFinished!: () => void;
        const finished = new Promise<void>((r) => { resolveFinished = r; });
        (HTMLElement.prototype as any).animate = vi.fn(() => ({ finished }));
        try {
            applier.emit({ op: "create-node", id: 1, type: "text" });
            applier.emit({
                op: "update-props", id: 1,
                changedProps: { "animate-exit": { keyframes: [{ opacity: 1 }, { opacity: 0 }], duration: 150 } },
            });
            applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
            applier.flush();
            expect(container.children.length).toBe(1);

            applier.emit({ op: "delete-node", id: 1 });
            applier.flush();
            // Aún en el DOM: la exit animation corre con fill:forwards
            expect(container.children.length).toBe(1);
            expect(applier.elementMap.has(1)).toBe(true);

            resolveFinished();
            await finished;
            await Promise.resolve(); // .then chain
            expect(container.children.length).toBe(0);
            expect(applier.elementMap.has(1)).toBe(false);
        } finally {
            delete (HTMLElement.prototype as any).animate;
        }
    });

    it("delete-node sin animate-exit → remoción inmediata", () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "text" });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "delete-node", id: 1 });
        applier.flush();
        expect(container.children.length).toBe(0);
        expect(applier.elementMap.has(1)).toBe(false);
    });

    it("remove-child + delete-node en un batch → exit anima con el nodo aún en DOM", async () => {
        // Regresión ADR-0023: el reconciler emite remove-child ANTES de
        // delete-node; si el detach fuera inmediato la animación correría
        // sobre un elemento fuera del DOM (invisible).
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        let resolveFinished!: () => void;
        const finished = new Promise<void>((r) => { resolveFinished = r; });
        const animate = vi.fn(() => ({ finished }));
        (HTMLElement.prototype as any).animate = animate;
        try {
            applier.emit({ op: "create-node", id: 1, type: "text" });
            applier.emit({
                op: "update-props", id: 1,
                changedProps: { "animate-exit": { keyframes: [{ opacity: 1 }, { opacity: 0 }], duration: 150 } },
            });
            applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
            applier.emit({ op: "remove-child", parentId: 0, childId: 1 });
            applier.emit({ op: "delete-node", id: 1 });
            applier.flush();
            expect(container.children.length).toBe(1);
            expect(animate).toHaveBeenCalledTimes(1);

            resolveFinished();
            await finished;
            await Promise.resolve();
            expect(container.children.length).toBe(0);
            expect(applier.elementMap.has(1)).toBe(false);
        } finally {
            delete (HTMLElement.prototype as any).animate;
        }
    });

    it("remove-child con exit pero sin delete-node (pool/detach) → microtask lo remueve", async () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "text" });
        applier.emit({
            op: "update-props", id: 1,
            changedProps: { "animate-exit": { keyframes: [{ opacity: 1 }, { opacity: 0 }], duration: 150 } },
        });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "remove-child", parentId: 0, childId: 1 });
        applier.flush();
        expect(container.children.length).toBe(1);
        await Promise.resolve();
        await Promise.resolve();
        expect(container.children.length).toBe(0);
    });

    it("sin animate prop → no se llama; spec inválido → no-op", () =>
        withWAAPI((animate) => {
            const container = document.createElement("div");
            renderIR({
                ir: { irVersion: IR_VERSION, root: { id: "r", type: "text", text: "x" } },
                container, handlers: {},
            });
            renderIR({ ir: irWithAnimate({ keyframes: [] }), container, handlers: {} });
            renderIR({ ir: irWithAnimate(null), container, handlers: {} });
            expect(animate).not.toHaveBeenCalled();
        }));
});
