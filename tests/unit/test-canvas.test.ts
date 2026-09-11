// @vitest-environment jsdom
// Canvas draw-list (ADR-0020): prop `draw` (CanvasCmd[]) → update-props
// → replay sobre CanvasRenderingContext2D. Reactivo: signal en `draw`
// re-emite la prop → re-replay. jsdom no implementa 2d — se stub
// getContext con un fake que graba las llamadas.

import { describe, it, expect, beforeAll } from "vitest";
import { renderIR } from "../../src/backends/web";
import { ui } from "../../src/ir/ui";
import { signal } from "@elurjs/core/signals";
import type { CanvasCmd } from "../../src/ir/schema";

const calls: Array<{ m: string; a: unknown[] }> = [];

beforeAll(() => {
    // Fake 2D context: graba método + args (fillRect, arc, fillText…).
    const proto = new Proxy({ canvas: null }, {
        get(t, prop) {
            if (prop === "canvas") return null;
            if (!(prop in t)) {
                (t as Record<string, unknown>)[prop as string] =
                    (...a: unknown[]) => { calls.push({ m: String(prop), a }); };
            }
            return (t as Record<string, unknown>)[prop as string];
        },
        set(t, prop, v) {
            calls.push({ m: `set:${String(prop)}`, a: [v] });
            return true;
        },
    });
    HTMLCanvasElement.prototype.getContext = () => proto as never;
});

function lastOps(m: string) {
    const list = calls.filter((c) => c.m === m);
    return list[list.length - 1];
}

describe("canvas draw-list (ADR-0020)", () => {
    it("draw prop estático → replay de comandos en el contexto 2d", () => {
        calls.length = 0;
        const container = document.createElement("div");
        document.body.appendChild(container);
        const app = ui`
            <canvas width=${200} height=${100} draw=${[
                { op: "clear", color: "#fff" },
                { op: "rect", x: 4, y: 4, w: 40, h: 20, fill: "#f00" },
                { op: "circle", x: 60, y: 30, r: 10, stroke: "#00f", lineWidth: 2 },
                { op: "line", x1: 0, y1: 0, x2: 10, y2: 10, stroke: "#000" },
                { op: "text", text: "hola", x: 5, y: 50, color: "#123", size: 12 },
            ] satisfies CanvasCmd[]}/>`;
        renderIR({ container, ir: app.document, signals: app.signals, handlers: {} });

        const cv = container.querySelector("canvas")!;
        expect(cv.getAttribute("width")).toBe("200");
        expect(cv.getAttribute("height")).toBe("100");

        const fills = calls.filter((c) => c.m === "fillRect");
        expect(fills[0]?.a).toEqual([0, 0, 200, 100]); // clear
        expect(fills[fills.length - 1]?.a).toEqual([4, 4, 40, 20]); // rect fill
        expect(calls.some((c) => c.m === "arc" && c.a[2] === 10)).toBe(true);
        expect(calls.some((c) => c.m === "moveTo" && c.a[0] === 0)).toBe(true);
        expect(lastOps("fillText")?.a.slice(0, 3)).toEqual(["hola", 5, 50]);
        expect(calls.some((c) => c.m === "set:fillStyle" && c.a[0] === "#f00")).toBe(true);
        container.remove();
    });

    it("draw bound a signal → update-props re-replay en cada cambio", async () => {
        calls.length = 0;
        const container = document.createElement("div");
        document.body.appendChild(container);
        const draw = signal<CanvasCmd[]>([
            { op: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#aaa" },
        ]);
        const app = ui`<canvas width=${50} height=${50} draw=${draw}/>`;
        renderIR({ container, ir: app.document, signals: app.signals, handlers: {} });

        expect(lastOps("fillRect")?.a).toEqual([0, 0, 10, 10]);

        draw.value = [{ op: "circle", x: 9, y: 9, r: 4, fill: "#0f0" }];
        await new Promise((r) => requestAnimationFrame(() => r(null)));

        expect(lastOps("arc")?.a.slice(0, 3)).toEqual([9, 9, 4]);
        container.remove();
    });

    it("canvas sin getContext (jsdom puro) no lanza", () => {
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = () => null;
        const container = document.createElement("div");
        document.body.appendChild(container);
        const app = ui`<canvas draw=${[{ op: "rect", x: 0, y: 0, w: 1, h: 1 }]}/>`;
        expect(() => renderIR({
            container, ir: app.document, signals: app.signals, handlers: {},
        })).not.toThrow();
        HTMLCanvasElement.prototype.getContext = real;
        container.remove();
    });
});
