// @vitest-environment jsdom
// Estilos reactivos (ADR-0024): style=${{ key: signal }} → binding por
// clave → update-style parcial en cada cambio del signal.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { renderIR } from "../../src/backends/web";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { DisplayOp } from "../../src/transport/format";
import { IR_VERSION } from "../../src/ir/schema";

const raf = () => new Promise((res) => requestAnimationFrame(() => res(null)));

describe("style reactivo (ADR-0024)", () => {
    it("ui`` convierte un signal dentro de style en binding por clave", () => {
        const color = signal("#111");
        const { document: doc, signals } = ui`
            <text style=${{ color, fontSize: 14 }}>hola</text>
        `;
        const style = doc.root.style as Record<string, unknown>;
        expect(style.fontSize).toBe(14);
        const b = style.color as { kind: string; signal: string };
        expect(b.kind).toBe("signal");
        expect(signals[b.signal]).toBe(color);
    });

    it("reconciler emite update-style con el valor inicial + parcial al cambiar", async () => {
        const color = signal("#111");
        const { document: doc, signals } = ui`
            <text style=${{ color, fontSize: 14 }}>hola</text>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({ ir: doc, signals, emit: (op) => ops.push(op) });

        const styles = ops.filter((o) => o.op === "update-style");
        // inicial: estático (fontSize) + valor resuelto del binding (color)
        const merged = Object.assign({}, ...styles.map((o) => (o as any).style));
        expect(merged.fontSize).toBe(14);
        expect(merged.color).toBe("#111");

        const before = ops.length;
        color.value = "#e34";
        await Promise.resolve(); // effect → emit síncrono
        const after = ops.slice(before).filter((o) => o.op === "update-style");
        expect(after.length).toBe(1);
        expect((after[0] as any).style).toEqual({ color: "#e34" });
    });

    it("el backend web aplica el parcial reactivo a el.style", async () => {
        const bg = signal("#fff");
        const { document: doc, signals } = ui`
            <column style=${{ backgroundColor: bg, padding: 8 }}><text>x</text></column>
        `;
        const container = document.createElement("div");
        renderIR({ ir: doc, signals, container, handlers: {} });
        const col = container.firstElementChild as HTMLElement;
        expect(col.style.backgroundColor).not.toBe("");
        expect(col.style.padding).toBe("8px");

        bg.value = "rgb(1, 2, 3)";
        await raf(); // signal → effect → emit → batcher → rAF
        expect(col.style.backgroundColor).toBe("rgb(1, 2, 3)");
        expect(col.style.padding).toBe("8px"); // el resto intacto (merge parcial)
    });

    it("nuevas claves ADR-0024 pasan a CSS en web (opacity/position/display)", () => {
        const container = document.createElement("div");
        renderIR({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "r", type: "column",
                    style: { opacity: 0.5, position: "absolute", top: 10, display: "none" },
                    children: [],
                },
            },
            container, handlers: {},
        });
        const el = container.firstElementChild as HTMLElement;
        expect(el.style.opacity).toBe("0.5");   // unitless
        expect(el.style.position).toBe("absolute");
        expect(el.style.top).toBe("10px");
        expect(el.style.display).toBe("none");
    });
});
