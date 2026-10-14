// @vitest-environment jsdom
// Lowering estático del dialecto SDUI (ADR-0182 §gateway): mode:"static"
// evalúa when/switch/{expr} UNA vez con las signals iniciales y emite IR
// plano — sin derivadas, sin wrappers. Es la función pura del gateway.

import { describe, it, expect } from "vitest";
import { createReconciler } from "../../src/reconciler/reconciler";
import {
    mountEnvelope, SDUI_VERSION, type SduiEnvelope,
} from "../../src/sdui/index";
import type { DisplayOp } from "../../src/transport/format";

const collect = () => {
    const ops: DisplayOp[] = [];
    return { ops, emit: (o: DisplayOp) => ops.push(o) };
};

describe("sdui static lowering (ADR-0182)", () => {
    const env: SduiEnvelope = {
        sdui: SDUI_VERSION,
        signals: { granted: true, name: "marea" },
        doc: {
            root: {
                type: "column",
                children: [
                    {
                        when: { not: { ref: "granted" } },
                        then: { type: "button", props: { label: "Ubicación" } },
                        else: {
                            type: "text",
                            text: { expr: { concat: ["ok ", { ref: "name" }] } },
                        },
                    },
                    {
                        switch: { ref: "name" },
                        cases: {
                            marea: { type: "text", text: "rama marea" },
                            otro: { type: "text", text: "rama otro" },
                        },
                        default: { type: "text", text: "default" },
                    },
                ],
            },
        },
    };

    it("when+else → solo la rama ganadora, sin wrapper ni binding", () => {
        const { document, signals } = mountEnvelope(env, {},
            { mode: "static" });
        const col = document.root;
        expect(col.type).toBe("column");
        // granted=true → rama else; el texto ya viene evaluado
        const first = col.children![0];
        expect(first.type).toBe("text");
        expect(first.text).toBe("ok marea");
        expect(first.style?.display).toBeUndefined();  // sin binding
        expect(Object.keys(signals).some((k) => k.startsWith("__sdui_")))
            .toBe(false);                                // sin derivadas
    });

    it("switch → solo el caso que matchea", () => {
        const { document } = mountEnvelope(env, {}, { mode: "static" });
        const second = document.root.children![1];
        expect(second.type).toBe("text");
        expect(second.text).toBe("rama marea");
    });

    it("{expr} en props → literal resuelto", () => {
        const { document } = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { n: 5 },
            doc: {
                root: {
                    type: "button",
                    props: { disabled: { expr: { gt: [{ ref: "n" }, 3] } } },
                },
            },
        }, {}, { mode: "static" });
        expect(document.root.props?.disabled).toBe(true);
    });

    it("IR estático monta por el pipeline estándar sin signals derivadas", () => {
        const { document, signals } = mountEnvelope(env, {},
            { mode: "static" });
        const c = collect();
        createReconciler({
            ir: document, signals, emit: c.emit,
        });
        const creates = c.ops.filter((o) => o.op === "create-node");
        expect(creates.length).toBeGreaterThan(0);
        // toggle de la signal NO cambia el display (estático)
        signals.name.value = "otro" as never;
        const styles = c.ops.filter((o) => o.op === "update-style" &&
            (o as { style: { display?: string } }).style.display);
        expect(styles).toHaveLength(0);
    });
});
