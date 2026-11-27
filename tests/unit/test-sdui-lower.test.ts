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
                                value: {
                                    get: [{ get: [{ ref: "event" }, "data"] },
                                        "text"],
                                },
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
        // El backend despacha el EventEnvelope completo — el payload
        // llega bajo `data` (src/events.ts).
        await fn({ v: 5, event: "change", origin: "user", ts: 0, data: { text: "escrito" } });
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

    it("ADR-0226: when+else propaga flex de ramas y valida props.text / style kebab-case", async () => {
        const r = mountEnvelope({
            sdui: SDUI_VERSION,
            signals: { vw: 390 },
            doc: {
                root: {
                    when: { gte: [{ ref: "vw" }, 840] },
                    then: { type: "row", style: { flex: 1 }, children: [{ type: "text", text: "wide" }] },
                    else: { type: "scroll-view", style: { flex: 1 }, children: [{ type: "text", text: "compact" }] },
                },
            },
        }, {});
        expect(r.document.root.style?.flex).toBe(1);

        const vText = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", props: { text: "equivocado" } } },
        });
        expect(vText.ok).toBe(false);
        expect(vText.diagnostics.some((d) => d.rule === "sdui.prop.text")).toBe(true);

        const vStyleInProps = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "ok", props: { fontSize: 16 } } },
        });
        expect(vStyleInProps.ok).toBe(false);
        expect(vStyleInProps.diagnostics.some((d) => d.rule === "sdui.prop.style_in_props")).toBe(true);

        const vKebab = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "column", style: { "background-color": "#111" } as never } },
        });
        expect(vKebab.ok).toBe(false);
        expect(vKebab.diagnostics.some((d) => d.rule === "sdui.style.kebab")).toBe(true);
    });
});

describe("sdui list — each/listas del dialecto (ADR-0182 §each)", () => {
    const listDoc = () => ({
        sdui: SDUI_VERSION,
        signals: {
            puertos: [
                { id: "cor", nombre: "A Coruña", estado: "abierto" },
                { id: "vgo", nombre: "Vigo", estado: "abierto" },
            ],
        },
        doc: {
            root: {
                type: "column" as const,
                children: [{
                    type: "list" as const,
                    list: {
                        items: { expr: { ref: "puertos" } },
                        fields: ["id", "nombre", "estado"],
                        renderItem: {
                            type: "row" as const,
                            children: [{
                                type: "text" as const,
                                text: { expr: { ref: "nombre" } },
                            }],
                        },
                    },
                }],
            },
        },
    });
    const mountDiags = (d: unknown): { rule: string }[] => {
        try {
            const r = mountEnvelope(d as never, {});
            return r.diagnostics;
        } catch (e) {
            return (e as { diagnostics?: { rule: string }[] })
                .diagnostics ?? [];
        }
    };

    it("list baja a IR nativo: items binding + template con campos", () => {
        const { document } = mountEnvelope(listDoc() as never, {});
        const list = document.root.children![0];
        expect(list.type).toBe("list");
        expect(list.list!.items).toEqual({
            kind: "signal", signal: "puertos",
        });
        // keyFn ausente → "" = extractor por defecto (id ?? key)
        expect(list.list!.keyFn).toBe("");
        const row = list.list!.renderItem as {
            children: { text: { binding: { kind: string; signal: string } } }[];
        };
        // ref de campo → binding signal directo (rebind por campo, U06)
        expect(row.children[0].text.binding).toEqual({
            kind: "signal", signal: "nombre",
        });
        // `fields` se consumió — no cruza al IR
        expect((list.list as Record<string, unknown>).fields)
            .toBeUndefined();
    });

    it("la lista monta filas reales por el reconciler (js)", () => {
        const sink = collect();
        const { document, signals, handlers } =
            mountEnvelope(listDoc() as never, {});
        createReconciler({
            ir: document, emit: sink.emit, signals, handlers,
        } as never);
        const texts = sink.ops.filter((o) =>
            o.op === "create-node" && (o as { type?: string }).type === "text");
        expect(texts.length).toBe(2);
    });

    it("expr compuesta en template → sdui.template.expr", () => {
        const d = listDoc();
        (d.doc.root.children![0].list!.renderItem as { children: unknown[] })
            .children![0] = {
            type: "text",
            text: { expr: { concat: [{ ref: "nombre" }, "!"] } },
        };
        expect(mountDiags(d).some((x) => x.rule === "sdui.template.expr"))
            .toBe(true);
    });

    it("ref no declarada en fields ni signals → sdui.ref.undeclared", () => {
        const d = listDoc();
        (d.doc.root.children![0].list!.renderItem as { children: unknown[] })
            .children![0] = {
            type: "text",
            text: { expr: { ref: "inventado" } },
        };
        // validateEnvelope corre primero — el campo no declarado es
        // error de esquema antes de llegar al lowering
        expect(mountDiags(d).some((x) => x.rule === "sdui.ref.undeclared"))
            .toBe(true);
    });

    it("when dentro de template → sdui.template.wrapper", () => {
        const d = listDoc();
        d.doc.root.children![0].list!.renderItem = {
            when: { ref: "estado" },
            then: { type: "text", text: "on" },
        } as never;
        expect(mountDiags(d).some((x) => x.rule === "sdui.template.wrapper"))
            .toBe(true);
    });

    it("validateEnvelope: ref de fila sin fields → sdui.ref.undeclared", () => {
        const d = listDoc();
        delete (d.doc.root.children![0].list as { fields?: string[] })
            .fields;
        const { ok, diagnostics } = validateEnvelope(d as never);
        expect(ok).toBe(false);
        expect(diagnostics.some((x) => x.rule === "sdui.ref.undeclared"))
            .toBe(true);
    });

    it("validateEnvelope: con fields declarados → refs de fila válidas", () => {
        const { ok, diagnostics } = validateEnvelope(listDoc() as never);
        expect(ok).toBe(true);
        expect(diagnostics.every((x) => x.severity !== "error")).toBe(true);
    });

    it("list sin items → sdui.list.items; sin renderItem → sdui.list.renderItem", () => {
        const d = listDoc();
        delete (d.doc.root.children![0].list as { items?: unknown }).items;
        expect(mountDiags(d).some((x) => x.rule === "sdui.list.items"))
            .toBe(true);
        const d2 = listDoc();
        delete (d2.doc.root.children![0].list as { renderItem?: unknown })
            .renderItem;
        expect(mountDiags(d2).some((x) => x.rule === "sdui.list.renderItem"))
            .toBe(true);
    });
});

describe("sdui worklets como dato (ADR-0165/0182)", () => {
    const fxDoc = () => ({
        sdui: SDUI_VERSION,
        signals: { off: 0, rows: [{ id: "a", nombre: "x" }] },
        doc: {
            worklets: {
                fade: {
                    src: "function(t) { headerY.value = -t * 0.35; }",
                    capture: { headerY: "off" },
                },
                drag: {
                    src: "function(dx, dy) { pos.value = dx; }",
                    capture: { pos: "off" },
                },
            },
            root: {
                type: "list" as const,
                id: "L",
                dragFx: "drag",
                list: {
                    items: { expr: { ref: "rows" } },
                    fields: ["id", "nombre"],
                    scrollFx: { worklet: "fade" },
                    renderItem: { type: "text" as const, text: { expr: { ref: "nombre" } } },
                },
            },
        },
    });

    it("marcadores por nombre resuelven a Worklet materializado", () => {
        const { document } = mountEnvelope(fxDoc() as never, {});
        const n = document.root;
        expect((n.list as { scrollFx?: { __isWorklet: true } }).scrollFx
            ?.__isWorklet).toBe(true);
        expect((n.dragFx as { __isWorklet: true }).__isWorklet).toBe(true);
    });

    it("capture liga local→signal del envelope (fn invocable)", () => {
        const { document, signals } = mountEnvelope(fxDoc() as never, {});
        const wk = document.root.dragFx as unknown as {
            signals: Record<string, { value: unknown }>;
            fn: (...a: unknown[]) => void;
        };
        // `pos` capturó la signal `off` — la fn evaluada la escribe
        // por nombre libre, mismo contrato que el contexto UI.
        expect(wk.signals.pos).toBeDefined();
        wk.fn(7, 0);
        expect(signals.off.value).toBe(7);
    });

    it("worklet no declarado → sdui.worklet.unknown (validate + lower)", () => {
        const d = fxDoc();
        (d.doc.root.list as { scrollFx?: unknown }).scrollFx = "ghost";
        const { ok, diagnostics } = validateEnvelope(d as never);
        expect(ok).toBe(false);
        expect(diagnostics.some((x) => x.rule === "sdui.worklet.unknown"))
            .toBe(true);
    });

    it("capture a signal no declarada → sdui.worklet.signal", () => {
        const d = fxDoc();
        d.doc.worklets.drag.capture = { pos: "inexistente" };
        const { ok, diagnostics } = validateEnvelope(d as never);
        expect(ok).toBe(false);
        expect(diagnostics.some((x) => x.rule === "sdui.worklet.signal"))
            .toBe(true);
    });

    it("src que no evalúa → sdui.worklet.src", () => {
        const d = fxDoc();
        // ADR-0185: "42" ni siquiera es función literal → form; el
        // diag src cubre el literal que el scanner admite y el parser
        // del motor rechaza (params con caracteres no-JS como `][`).
        d.doc.worklets.drag.src = "function(][){}";
        const diags = (() => {
            try {
                return mountEnvelope(d as never, {}).diagnostics;
            } catch (e) {
                return (e as { diagnostics?: { rule: string }[] })
                    .diagnostics ?? [];
            }
        })();
        expect(diags.some((x) => x.rule === "sdui.worklet.src")).toBe(true);
    });

    it("static omite el marcador con sdui.worklet.static", () => {
        const { document, diagnostics } = mountEnvelope(
            fxDoc() as never, {}, { mode: "static" });
        expect(document.root.list?.scrollFx).toBeUndefined();
        expect(diagnostics.some((x) => x.rule === "sdui.worklet.static"))
            .toBe(true);
    });

    it("dragFx en template de fila → sdui.template.wrapper", () => {
        const d = fxDoc();
        (d.doc.root.list!.renderItem as { dragFx?: string }).dragFx = "drag";
        const { ok, diagnostics } = mountDiagsCheck(d);
        expect(diagnostics.some((x) => x.rule === "sdui.template.wrapper"))
            .toBe(true);
        void ok;
    });

    it("doc.transitions se registra en el router por nombre", async () => {
        const { getTransitionDef, __clearTransitions } =
            await import("../../src/router/transitions");
        __clearTransitions();
        const d = fxDoc() as {
            doc: { transitions?: Record<string, object> };
        };
        d.doc.transitions = {
            zoom: {
                duration: 200, easing: "ease-out",
                incoming: { from: { scale: 0.5 }, to: { scale: 1 } },
            },
        };
        mountEnvelope(d as never, {});
        expect(getTransitionDef("zoom")?.duration).toBe(200);
    });
});

function mountDiagsCheck(d: unknown) {
    try {
        mountEnvelope(d as never, {});
        return { ok: true, diagnostics: [] as { rule: string }[] };
    } catch (e) {
        return {
            ok: false,
            diagnostics: (e as { diagnostics?: { rule: string }[] })
                .diagnostics ?? [],
        };
    }
}
