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
                            flexDirection: "diagonal", // valor fuera de ENUMS.flexDirection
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
        expect(warns.filter((w) => w.includes("diagonal"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("mucho"))).toHaveLength(1);
    });
});

// R4.6 / ADR-0086 — el modo estricto extendido a props y eventos:
// claves fuera de la matriz o marcadas `no` en algún backend se
// eliminan con warn. `approx` pasa (aproximación documentada).
describe("strictProps / strictEvents (R4.6, ADR-0086)", () => {
    it("prop desconocida o no portable se elimina; las portables pasan", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; changedProps?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictProps: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "in", type: "text-input",
                        props: {
                            placeholder: "nombre",   // exact ambos ✓
                            url: "https://x.test",   // web: no → eliminada
                            inventada: 1,            // fuera de la matriz
                        } as never,
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const propsOp = ops.find((op) => op.op === "update-props");
        expect(propsOp?.changedProps).toEqual({ placeholder: "nombre" });
        expect(warns.filter((w) => w.includes("'url'"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("'inventada'"))).toHaveLength(1);
    });

    it("props de platform-view están exentas del modo estricto", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; changedProps?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictProps: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "cam", type: "platform-view",
                        props: {
                            module: "camera", view: "preview",
                            zoom: 2, lens: "wide",   // vocabulario del módulo
                        } as never,
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const pvOp = ops.find((op) => op.op === "update-platform-view-props");
        expect(pvOp?.changedProps).toEqual({ zoom: 2, lens: "wide" });
        expect(warns).toHaveLength(0);
    });

    it("evento no portable se descarta; los portables emiten", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; event?: string }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictEvents: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "b", type: "button",
                        events: {
                            press: { handler: "h1" },     // exact en todos ✓
                            input: { handler: "h2" },      // approx windows → portable ✓
                            action: { handler: "h3" },     // no en windows → no portable
                            inventado: { handler: "h4" },  // fuera del vocabulario
                        } as never,
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const attaches = ops.filter((op) => op.op === "attach-event");
        expect(attaches.map((a) => a.event)).toEqual(["press", "input"]);
        expect(warns.filter((w) => w.includes("'action'"))).toHaveLength(1);
        expect(warns.filter((w) => w.includes("'inventado'"))).toHaveLength(1);
        expect(warns).toHaveLength(2);
    });

    it("eventos de platform-view están exentos (vocabulario del módulo)", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; event?: string }[] = [];
        createReconciler({
            strictEvents: true,
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "map", type: "platform-view",
                    props: { module: "map", view: "view" } as never,
                    events: { markerTap: { handler: "h" } } as never,
                },
                handlers: {},
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        const attaches = ops.filter((op) => op.op === "attach-event");
        expect(attaches.map((a) => a.event)).toEqual(["markerTap"]);
    });

    it("sin flags estrictos todo pasa best-effort", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; event?: string; changedProps?: Record<string, unknown> }[] = [];
        createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "n", type: "text-input",
                    props: { cualquierCosa: 1 } as never,
                    events: { eventoRaro: { handler: "h" } } as never,
                },
                handlers: {},
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        expect(ops.find((op) => op.op === "update-props")?.changedProps).toEqual({
            cualquierCosa: 1,
        });
        expect(ops.find((op) => op.op === "attach-event")?.event).toBe("eventoRaro");
    });
});

// ADR-0118 / §5.3 — vocabulario Yoga 3.2.1: boxSizing, position:static,
// display:contents, direction, bordes lógicos y widths por edge. La
// validación estricta acepta el contrato portátil completo.
describe("Vocabulario Yoga 3.2.1 (ADR-0118)", () => {
    it("validateStyleValue acepta los enums nuevos", async () => {
        const { validateStyleValue } = await import("../../src/ir/schema");
        expect(validateStyleValue("boxSizing", "border-box")).toBe(true);
        expect(validateStyleValue("boxSizing", "content-box")).toBe(true);
        expect(validateStyleValue("boxSizing", "padding-box")).toBe(false);
        expect(validateStyleValue("position", "static")).toBe(true);
        expect(validateStyleValue("position", "sticky")).toBe(false);
        expect(validateStyleValue("display", "contents")).toBe(true);
        expect(validateStyleValue("display", "grid")).toBe(true);
        expect(validateStyleValue("display", "block")).toBe(true);
        expect(validateStyleValue("display", "table-cell")).toBe(false);
        expect(validateStyleValue("direction", "rtl")).toBe(true);
        expect(validateStyleValue("direction", "auto")).toBe(false);
        expect(validateStyleValue("alignItems", "baseline")).toBe(true);
        expect(validateStyleValue("alignContent", "space-evenly")).toBe(true);
        expect(validateStyleValue("alignContent", "auto")).toBe(false);
        expect(validateStyleValue("justifyContent", "space-evenly")).toBe(true);
        expect(validateStyleValue("aspectRatio", 2)).toBe(true);
        expect(validateStyleValue("aspectRatio", "2")).toBe(false);
    });

    it("claves lógicas y por-edge validan dims como las físicas", async () => {
        const { validateStyleValue } = await import("../../src/ir/schema");
        for (const k of [
            "paddingInlineStart", "paddingBlockEnd", "inset",
            "insetInlineStart", "insetBlockEnd",
        ]) {
            expect(validateStyleValue(k, 8)).toBe(true);
            expect(validateStyleValue(k, "10%")).toBe(true);
            expect(validateStyleValue(k, "auto")).toBe(false);
        }
        for (const k of [
            "marginInlineStart", "marginBlockEnd", "marginInline",
        ]) {
            expect(validateStyleValue(k, "auto")).toBe(true);
        }
        for (const k of [
            "borderTopWidth", "borderInlineStartWidth", "borderBlockEndWidth",
        ]) {
            expect(validateStyleValue(k, 2)).toBe(true);
            expect(validateStyleValue(k, "2px")).toBe(false);
        }
    });

    it("las claves nuevas están en STRICT_FLEXBOX_KEYS", () => {
        for (const k of [
            "boxSizing", "direction", "alignContent",
            "paddingInlineStart", "paddingBlockEnd", "marginInlineStart",
            "inset", "insetInlineEnd", "borderInlineStartWidth",
        ]) {
            expect(STRICT_FLEXBOX_KEYS.has(k)).toBe(true);
        }
    });

    it("update-style estricto emite el vocabulario nuevo sin warnings", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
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
                            direction: "rtl",
                            boxSizing: "content-box",
                            display: "contents",
                            paddingInlineStart: 12,
                            marginBlockEnd: 4,
                            insetInlineStart: 8,
                            borderInlineStartWidth: 2,
                        } as never,
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const styleOp = ops.find((op) => op.op === "update-style");
        expect(styleOp?.style).toEqual({
            direction: "rtl",
            boxSizing: "content-box",
            display: "contents",
            paddingInlineStart: 12,
            marginBlockEnd: 4,
            insetInlineStart: 8,
            borderInlineStartWidth: 2,
        });
        expect(warns).toHaveLength(0);
    });
});

// ADR-0244 — fontVariant: variante numérica OpenType. "tabular-nums"
// (feature `tnum`) fija dígitos de ancho uniforme en web (CSS
// font-variant), Android (fontFeatureSettings) y Linux (CSS GTK
// font-variant-numeric); aditivo — no requiere bump de IR_VERSION.
describe("fontVariant tabular-nums (ADR-0244)", () => {
    it("validateStyleValue acepta el enum y rechaza el resto", async () => {
        const { validateStyleValue } = await import("../../src/ir/schema");
        expect(validateStyleValue("fontVariant", "tabular-nums")).toBe(true);
        expect(validateStyleValue("fontVariant", "normal")).toBe(true);
        expect(validateStyleValue("fontVariant", "small-caps")).toBe(false);
        expect(validateStyleValue("fontVariant", 1)).toBe(false);
        expect(validateStyleValue("fontVariant", null)).toBe(true); // retirada de parte
    });

    it("la clave está en STRICT_FLEXBOX_KEYS y en el catálogo D.4", async () => {
        const { STYLE_KEY_GROUPS } = await import("../../src/ir/catalog");
        expect(STRICT_FLEXBOX_KEYS.has("fontVariant")).toBe(true);
        const textGroup = STYLE_KEY_GROUPS.find((g) => g.group === "Texto/color");
        expect(textGroup?.keys).toContain("fontVariant");
    });

    it("update-style estricto emite fontVariant sin warnings", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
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
                        id: "root", type: "text",
                        style: { fontVariant: "tabular-nums" } as never,
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const styleOp = ops.find((op) => op.op === "update-style");
        expect(styleOp?.style).toEqual({ fontVariant: "tabular-nums" });
        expect(warns).toHaveLength(0);
    });
});

// ADR-0122 / §5.8 — delegado de layout por subárbol: `layout` es StyleKey
// (viaja por update-style — el árbol Yoga es JsThread-confined), su valor
// es el nombre del delegado, `layoutParams` es prop portable opaca.
describe("Delegado de layout por subárbol (ADR-0122)", () => {
    it("`layout` es StyleKey válido y acepta nombre de delegado o null", async () => {
        const { validateStyleValue } = await import("../../src/ir/schema");
        expect(STRICT_FLEXBOX_KEYS.has("layout")).toBe(true);
        expect(validateStyleValue("layout", "masonry")).toBe(true);
        expect(validateStyleValue("layout", "acme.flow")).toBe(true);
        expect(validateStyleValue("layout", null)).toBe(true); // reset → caja opaca off
        expect(validateStyleValue("layout", 3)).toBe(false);
    });

    it("`layoutParams` es prop portable (web la ignora explícitamente)", async () => {
        const { isPortableProp, PROPS_CAPABILITY } = await import("../../src/ir/schema");
        expect(isPortableProp("layoutParams")).toBe(true);
        expect(PROPS_CAPABILITY["layoutParams"].android).toBe("exact");
        expect(PROPS_CAPABILITY["layoutParams"].web).toBe("approx");
    });

    it("update-style/update-props estrictos emiten el contrato completo", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; style?: Record<string, unknown>; changedProps?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictStyles: true,
                strictProps: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "root", type: "column",
                        style: { layout: "masonry" } as never,
                        props: { layoutParams: { columns: 3, gap: 8 } },
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        expect(ops.find((op) => op.op === "update-style")?.style).toEqual({ layout: "masonry" });
        const props = ops.find((op) => op.op === "update-props")?.changedProps;
        expect(props?.layoutParams).toEqual({ columns: 3, gap: 8 });
        expect(warns).toHaveLength(0);
    });
});

describe("canvas renderPolicy (ADR-0123)", () => {
    it("canvas + renderPolicy IR-field → update-props con la política", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; changedProps?: Record<string, unknown> }[] = [];
        createReconciler({
            skia: true,
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "cv", type: "canvas",
                    renderPolicy: "custom",
                    props: { draw: [] },
                },
                handlers: {},
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        const emitted = ops.filter((op) => op.op === "update-props")
            .flatMap((op) => Object.keys(op.changedProps ?? {}));
        expect(emitted).toContain("renderPolicy");
        const rp = ops.find((op) => op.changedProps?.renderPolicy !== undefined);
        expect(rp?.changedProps?.renderPolicy).toBe("custom");
    });

    it("custom sin cap skia → warn + no emite la prop (degrada a views)", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; changedProps?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                skia: false,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "cv", type: "canvas",
                        renderPolicy: "custom",
                        props: { draw: [] },
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const rp = ops.find((op) => op.changedProps?.renderPolicy !== undefined);
        expect(rp).toBeUndefined();
        expect(warns.some((w) => w.includes("skia"))).toBe(true);
    });

    it("renderPolicy como prop en canvas viaja por update-props (strictProps)", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: { op: string; changedProps?: Record<string, unknown> }[] = [];
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            createReconciler({
                strictProps: true,
                ir: {
                    irVersion: IR_VERSION,
                    root: {
                        id: "cv", type: "canvas",
                        props: { draw: [], renderPolicy: "custom" },
                    },
                    handlers: {},
                },
                signals: {},
                emit: (op) => ops.push(op as never),
            });
        } finally {
            console.warn = origWarn;
        }
        const props = ops.find((op) => op.op === "update-props")?.changedProps;
        expect(props?.renderPolicy).toBe("custom");
        // ADR-0178: `draw` no es portable desde que Linux tiene columna
        // (sin superficie canvas en el host GTK4) — strictProps lo quita.
        expect(props?.draw).toBeUndefined();
        expect(warns).toHaveLength(1);
        expect(warns[0]).toContain("'draw'");
    });
});
