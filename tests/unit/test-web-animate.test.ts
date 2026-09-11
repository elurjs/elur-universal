// @vitest-environment jsdom
// Animación declarativa (ADR-0023): prop `animate` → WAAPI en web.

import { describe, it, expect, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import { renderIR } from "../../src/backends/web";
import type { IRDocument } from "../../src/ir/schema";

const fadeIn = {
    keyframes: [{ opacity: 0 }, { opacity: 1 }],
    duration: 200,
};

function irWithAnimate(animate: unknown): IRDocument {
    return {
        irVersion: 3,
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
                irVersion: 3,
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
            expect(animate.mock.calls.at(-1)![1].duration).toBe(100);
        }));

    it("sin animate prop → no se llama; spec inválido → no-op", () =>
        withWAAPI((animate) => {
            const container = document.createElement("div");
            renderIR({
                ir: { irVersion: 3, root: { id: "r", type: "text", text: "x" } },
                container, handlers: {},
            });
            renderIR({ ir: irWithAnimate({ keyframes: [] }), container, handlers: {} });
            renderIR({ ir: irWithAnimate(null), container, handlers: {} });
            expect(animate).not.toHaveBeenCalled();
        }));
});
