import { describe, it, expect } from "vitest";
import { createIdMap, toId } from "../../src/transport/format";
import { IR_VERSION, STRICT_FLEXBOX_KEYS } from "../../src/ir/schema";
import type { IRDocument } from "../../src/ir/schema";
import irJson from "../fixtures/counter.ir.json";

describe("IR Parsing", () => {
    it("parses counter.ir.json with correct irVersion", () => {
        const ir = irJson as unknown as IRDocument;
        expect(ir.irVersion).toBe(2);
    });

    it("has root node of type column", () => {
        const ir = irJson as unknown as IRDocument;
        expect(ir.root.type).toBe("column");
        expect(ir.root.id).toBe("root");
    });

    it("root has 6 children", () => {
        const ir = irJson as unknown as IRDocument;
        expect(ir.root.children).toHaveLength(6);
    });

    it("has title text node with template binding to count signal", () => {
        const ir = irJson as unknown as IRDocument;
        const title = ir.root.children![0];
        expect(title.type).toBe("text");
        expect(title.id).toBe("title");
        expect(typeof title.text).toBe("object");
        const binding = (title.text as any).binding;
        expect(binding.kind).toBe("template");
        expect(binding.parts).toEqual(["Contador: "]);
        expect(binding.expressions).toEqual([{ signal: "count" }]);
    });

    it("has incButton with press event handler 'inc'", () => {
        const ir = irJson as unknown as IRDocument;
        const incButton = ir.root.children![1];
        expect(incButton.type).toBe("button");
        expect(incButton.events?.press?.handler).toBe("inc");
    });

    it("has extraInfo as static text (no binding)", () => {
        const ir = irJson as unknown as IRDocument;
        const extraInfo = ir.root.children![4];
        expect(extraInfo.type).toBe("text");
        expect(extraInfo.id).toBe("extraInfo");
        expect(typeof extraInfo.text).toBe("string");
    });

    it("has toggleButton with press event handler 'toggle'", () => {
        const ir = irJson as unknown as IRDocument;
        const toggleButton = ir.root.children![5];
        expect(toggleButton.type).toBe("button");
        expect(toggleButton.events?.press?.handler).toBe("toggle");
    });

    it("declares 3 handlers: inc, reset, toggle", () => {
        const ir = irJson as unknown as IRDocument;
        expect(ir.handlers).toBeDefined();
        expect(Object.keys(ir.handlers!)).toEqual(["inc", "reset", "toggle"]);
        expect(ir.handlers!.inc.kind).toBe("js");
    });

    it("root style only uses valid strict-flexbox keys", () => {
        const ir = irJson as unknown as IRDocument;
        const style = ir.root.style!;
        for (const key of Object.keys(style)) {
            expect(STRICT_FLEXBOX_KEYS.has(key)).toBe(true);
        }
    });
});

describe("IdMap", () => {
    it("createIdMap returns empty Map", () => {
        const map = createIdMap();
        expect(map.size).toBe(0);
    });

    it("toId assigns sequential numeric IDs starting at 1", () => {
        const map = createIdMap();
        expect(toId(map, "a")).toBe(1);
        expect(toId(map, "b")).toBe(2);
        expect(toId(map, "c")).toBe(3);
    });

    it("toId returns same ID for same string id", () => {
        const map = createIdMap();
        const id1 = toId(map, "title");
        const id2 = toId(map, "title");
        expect(id1).toBe(id2);
        expect(map.size).toBe(1);
    });

    it("toId for all IR nodes produces unique sequential IDs", () => {
        const map = createIdMap();
        const ir = irJson as unknown as IRDocument;
        const ids: number[] = [];

        function walk(node: any) {
            if (node.id) ids.push(toId(map, node.id));
            if (node.children) node.children.forEach(walk);
        }
        walk(ir.root);

        expect(ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

// R4.6 / ADR-0034 — modo estricto: claves fuera de STRICT_FLEXBOX_KEYS
// se eliminan del update-style con warn (no viajan al wire).
describe("strictStyles (R4.6)", () => {
    it("clave desconocida se elimina y avisa; las válidas pasan", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const { signal } = await import("@elurjs/core/signals");
        const ops: { op: string; style?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictStyles: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "root", type: "column",
                        style: { gap: 8, bogusKey: 1, otroInventado: "x" } as never,
                    },
                    handlers: {},
                },
                signals: { s: signal(0) },
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const styleOp = ops.find((op) => op.op === "update-style");
        expect(styleOp?.style).toEqual({ gap: 8 });
        expect(warns.filter((w) => w.includes("bogusKey"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("otroInventado"))).toHaveLength(1);
    });

    it("sin strictStyles las claves pasan tal cual (best-effort)", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; style?: Record<string, unknown> }[] = [];
        createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "root", type: "column",
                    style: { gap: 8, futureKey: 1 } as never,
                },
                handlers: {},
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        const styleOp = ops.find((op) => op.op === "update-style");
        expect(styleOp?.style).toEqual({ gap: 8, futureKey: 1 });
    });

    // V14 — el modo estricto también valida VALORES (no solo claves):
    // un valor no portable renderizaría en web y se ignoraría en Android.
    it("valor no portable se elimina; los portables pasan", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const { signal } = await import("@elurjs/core/signals");
        const ops: { op: string; style?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictStyles: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "root", type: "column",
                        style: {
                            width: "12em",          // unidad fuera del contrato (num|%|auto)
                            height: "50%",          // portable ✓
                            flexDirection: "row-reverse", // Yoga no lo mapea — no portable
                            gap: 8,                 // ✓
                            opacity: "mucho",       // num requerido
                            rotate: 45,             // ✓
                        } as never,
                    },
                    handlers: {},
                },
                signals: { s: signal(0) },
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const styleOp = ops.find((op) => op.op === "update-style");
        expect(styleOp?.style).toEqual({ height: "50%", gap: 8, rotate: 45 });
        expect(warns.filter((w) => w.includes("12em"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("row-reverse"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("mucho"))).toHaveLength(1);
    });
});
