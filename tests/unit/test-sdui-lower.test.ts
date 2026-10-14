// @vitest-environment jsdom
// Lowering del dialecto SDUI (ADR-0182): when/switch → display ligado a
// computed (montado pero oculto), {expr} → computed bindings, do-blocks
// → handlers locales. Monta por createReconciler con ops colectadas.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import {
    mountEnvelope, validateEnvelope, SDUI_VERSION,
} from "../../src/sdui/index";
import type { DisplayOp } from "../../src/transport/format";

const collect = () => {
    const ops: DisplayOp[] = [];
    return { ops, emit: (o: DisplayOp) => ops.push(o) };
};
const styleOf = (ops: DisplayOp[]) =>
    Object.assign({}, ...ops
        .filter((o) => o.op === "update-style")
        .map((o) => (o as { style?: object }).style));
/** Último display emitido por nodo (los effects re-emiten el valor
 *  inicial al suscribirse — interesa el estado final). */
const displaysByNode = (ops: DisplayOp[]): string[] => {
    const last = new Map<number, string>();
    for (const o of ops) {
        if (o.op !== "update-style") continue;
        const s = (o as { id: number; style: { display?: string } });
        if (s.style.display !== undefined) last.set(s.id, s.style.display);
    }
    return [...last.values()];
};

describe("sdui lower (ADR-0182)", () => {
    it("nodo plano pasa tal cual", () => {
        const { document, signals } = mountEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "hola" } },
        }, {});
        expect(document.irVersion).toBeGreaterThan(0);
        expect(document.root.type).toBe("text");
        expect(document.root.text).toBe("hola");
        expect(Object.keys(signals)).toHaveLength(0);
    });

    it("{expr} en text → computed binding que reacciona", async () => {
        const { document, signals } = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { name: "marea" },
            doc: {
                root: {
                    type: "text",
                    text: { expr: { concat: ["hola ", { ref: "name" }] } },
                },
            },
        }, {});
        const text = document.root.text as {
            binding: { kind: string; signal: string }; initial: string;
        };
        // la derivada viaja como kind:"signal" — props/style solo
        // suscriben ese kind (ADR-0182)
        expect(text.binding.kind).toBe("signal");
        expect(text.initial).toBe("hola marea");
        // la derivada vive en el mapa de signals y reacciona
        const sig = signals[text.binding.signal];
        signals.name.value = "sol";
        expect(sig.value).toBe("hola sol");
    });

    it("when sin else → nodo montado con display ligado al guardia", async () => {
        const { document, signals, emit, ops } = (() => {
            const r = mountEnvelope({
                sdui: SDUI_VERSION,
                signals: { granted: false },
                doc: {
                    root: {
                        type: "column",
                        children: [{
                            when: { not: { ref: "granted" } },
                            then: { type: "button", props: { label: "Usar mi ubicación" } },
                        }],
                    },
                },
            }, {});
            const c = collect();
            createReconciler({ ir: r.document, signals: r.signals, emit: c.emit });
            return { ...r, ...c };
        })();
        expect(document.root.type).toBe("column");
        expect(styleOf(ops).display).toBe("flex");       // granted=false → visible
        (signals.granted as { value: unknown }).value = true;
        await Promise.resolve();
        expect(displaysByNode(ops)).toEqual(["none"]);   // toggle → oculto
        expect(ops.filter((o) => o.op === "delete-node")).toHaveLength(0);
    });

    it("when+else → column wrapper, ramas ligadas a guardias opuestas", async () => {
        const r = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { on: true },
            doc: {
                root: {
                    when: { ref: "on" },
                    then: { type: "text", text: "si" },
                    else: { type: "text", text: "no" },
                },
            },
        }, {});
        expect(r.document.root.type).toBe("column");
        const c = collect();
        createReconciler({ ir: r.document, signals: r.signals, emit: c.emit });
        expect(displaysByNode(c.ops)).toEqual(["flex", "none"]);
        (r.signals.on as { value: unknown }).value = false;
        await Promise.resolve();
        expect(displaysByNode(c.ops)).toEqual(["none", "flex"]);
    });

    it("switch → column con una rama por caso + default", async () => {
        const r = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { tab: "a" },
            doc: {
                root: {
                    switch: { ref: "tab" },
                    cases: {
                        a: { type: "text", text: "A" },
                        b: { type: "text", text: "B" },
                    },
                    default: { type: "text", text: "?" },
                },
            },
        }, {});
        const c = collect();
        createReconciler({ ir: r.document, signals: r.signals, emit: c.emit });
        expect(displaysByNode(c.ops)).toEqual(["flex", "none", "none"]);
        (r.signals.tab as { value: unknown }).value = "zzz";
        await Promise.resolve();
        expect(displaysByNode(c.ops)).toEqual(["none", "none", "flex"]);
    });

    it("do-block → EventBinding + handler materializado que ejecuta intents", async () => {
        const calls: string[] = [];
        const r = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { q: "" },
            doc: {
                root: {
                    type: "text-input",
                    events: {
                        change: {
                            do: [{
                                set: "q",
                                value: { get: [{ ref: "event" }, "text"] },
                            }],
                        },
                    },
                },
            },
        }, { warn: (m) => calls.push(m) });
        const ev = r.document.root.events?.change as { handler: string };
        expect(typeof ev.handler).toBe("string");
        const fn = r.handlers[ev.handler];
        expect(typeof fn).toBe("function");
        await fn({ text: "escrito" });
        expect(r.signals.q.value).toBe("escrito");
        expect(r.document.handlers?.[ev.handler]?.kind).toBe("js");
    });

    it("envelope handlers kind:\"js\" remoto → error de esquema", () => {
        const { ok, diagnostics } = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: {
                root: { type: "button" },
                handlers: { h1: { kind: "js" } },
            },
        });
        expect(ok).toBe(false);
        expect(diagnostics.some((d) => d.rule === "sdui.handlers.js"))
            .toBe(true);
    });

    it("sdui version distinta → mountEnvelope lanza", () => {
        expect(() => mountEnvelope({
            sdui: 999, doc: { root: { type: "text" } },
        }, {})).toThrow(/rechazado/);
    });

    it("ref no declarada → error con hint", () => {
        const { ok, diagnostics } = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "text",
                    text: { expr: { ref: "fantasma" } },
                },
            },
        });
        expect(ok).toBe(false);
        const d = diagnostics.find((x) => x.rule === "sdui.ref.undeclared");
        expect(d?.hint).toContain("fantasma");
    });

    it("type fuera de ELEMENT_CATALOG → error de capability", () => {
        const { ok, diagnostics } = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "nodo-inventado" as never } },
        });
        expect(ok).toBe(false);
        expect(diagnostics.some((d) => d.rule === "sdui.node.catalog"))
            .toBe(true);
    });
});
