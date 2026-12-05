// @vitest-environment jsdom
// Oráculo de layout SDUI (ADR-0182 P2): irToOracleInput convierte el
// IRDocument bajado a la entrada del yoga_oracle host-side; las reglas
// layout/a11y corren sobre rects. Los tests que invocan el binario real
// cubren la cadena completa (mismo Yoga + applyStyleProp del host).

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
    a11yRules, contrastRatio, irToOracleInput, layoutRules, mountEnvelope,
    parseOracleRects, SDUI_VERSION,
    type SduiEnvelope,
} from "../../src/sdui/index";
import type { IRNode } from "../../src/ir/schema";

const here = dirname(fileURLToPath(import.meta.url));
const BIN = [
    join(here, "../../native/layout-oracle/prebuilt/linux-x64/layout_oracle"),
    join(here, "../../native/layout-taffy/target/release/layout_oracle"),
    join(here, "../../native/layout-oracle/build/yoga_oracle"),
].find((p) => existsSync(p)) ?? join(here, "../../native/layout-oracle/build/yoga_oracle");

function env(root: IRNode, signals?: Record<string, unknown>): SduiEnvelope {
    return { sdui: SDUI_VERSION, doc: { root }, signals };
}

function render(env: SduiEnvelope, vp = { w: 390, h: 844 }) {
    const m = mountEnvelope(env, {});
    const input = irToOracleInput(m.document.root, m.signals, vp);
    const r = spawnSync(BIN, [],
        { input: input.lines.join("\n") + "\n", encoding: "utf8" });
    expect(r.status).toBe(0);
    return { input, rects: parseOracleRects(r.stdout) };
}

describe("sdui oracle — conversión (ADR-0182 P2)", () => {
    it("emite node/layout con props resueltos", () => {
        const { lines, nodes } = irToOracleInput({
            type: "column", id: "r",
            style: { flexDirection: "column", gap: 8, width: 390 },
            children: [{ type: "text", id: "t", text: "hola" }],
        }, {}, { w: 390, h: 844 });
        expect(lines[0]).toContain("node r - ");
        expect(lines[0]).toContain("gap=8");
        expect(lines[1]).toContain("node t r ");
        expect(lines[1]).toContain("measure=");
        expect(lines[2]).toBe("layout r 390 844");
        expect(nodes[1].est).toBe(true);
        expect(nodes[1].text).toBe("hola");
    });

    it("bindings de style/text se resuelven al valor de la signal", () => {
        const { lines, nodes } = irToOracleInput({
            type: "column",
            style: {
                width: { kind: "signal", signal: "w" },
            },
            children: [{
                type: "text",
                text: { binding: { kind: "signal", signal: "s" }, initial: "?" },
            }],
        }, { w: { value: 100 }, s: { value: "dinámico" } },
            { w: 390, h: 844 });
        expect(lines[0]).toContain("width=100");
        expect(nodes[1].text).toBe("dinámico");
    });

    it("binding a signal ausente → info sdui.oracle.binding", () => {
        const { diags } = irToOracleInput({
            type: "column",
            style: { width: { kind: "signal", signal: "fantasma" } },
        }, {}, { w: 100, h: 100 });
        expect(diags.some((d) => d.rule === "sdui.oracle.binding"))
            .toBe(true);
    });

    it("type:row sin style → flexDirection=row implícito (parity aplicadores)", () => {
        const { lines } = irToOracleInput({
            type: "row", id: "r",
            children: [
                { type: "text", id: "a", text: "x" },
                { type: "text", id: "b", text: "y" },
            ],
        }, {}, { w: 390, h: 844 });
        expect(lines[0]).toContain("flexDirection=row");
        // Un style explícito gana sobre la inferencia del tipo.
        const { lines: l2 } = irToOracleInput({
            type: "row", id: "r",
            style: { flexDirection: "column" },
        }, {}, { w: 390, h: 844 });
        expect(l2[0]).toContain("flexDirection=column");
        expect(l2[0]).not.toContain("flexDirection=row");
    });

    it("display:none resuelto viaja al oráculo (montado pero oculto)", () => {
        const { lines } = irToOracleInput({
            type: "column",
            children: [{
                type: "text", id: "h",
                style: { display: { kind: "signal", signal: "d" } },
                text: "x",
            }],
        }, { d: { value: "none" } }, { w: 100, h: 100 });
        expect(lines[1]).toContain("display=none");
    });

    it("widget sin tamaño explícito → info sdui.oracle.unmeasured", () => {
        const { diags } = irToOracleInput({
            type: "column",
            children: [{ type: "switch", id: "sw" }],
        }, {}, { w: 100, h: 100 });
        expect(diags.some((d) => d.rule === "sdui.oracle.unmeasured"))
            .toBe(true);
    });

    it("fontSize hereda por ADR-0127 al estimar medida", () => {
        const { nodes } = irToOracleInput({
            type: "column", style: { fontSize: 24 },
            children: [{ type: "text", id: "t", text: "abc" }],
        }, {}, { w: 390, h: 844 });
        expect(nodes[1].fontSize).toBe(24);
    });
});

describe("sdui oracle — binario yoga real", () => {
    it("rects de cajas fieles (gap/padding)", () => {
        const { rects } = render(env({
            type: "column", id: "r",
            style: { padding: 16, gap: 8, width: 390 },
            children: [
                { type: "button", id: "a", style: { height: 44 } },
                { type: "button", id: "b", style: { height: 44 } },
            ],
        }));
        expect(rects.a).toMatchObject({ x: 16, y: 16, w: 358, h: 44 });
        expect(rects.b.y).toBeCloseTo(68, 1);
    });

    it("texto estimado envuelve con width fijo (est)", () => {
        const { input, rects } = render(env({
            type: "column",
            children: [{
                type: "text", id: "t",
                style: { width: 40, fontSize: 10 },
                text: "una línea bastante larga para envolver",
            }],
        }));
        const r = rects.t;
        expect(r.w).toBeCloseTo(40, 1);
        // 38 chars × 5.2 ≈ 198 → en 40pt ≈ 5 líneas × 12.5
        expect(r.h).toBeGreaterThan(30);
        expect(input.nodes.find((n) => n.id === "t")!.est).toBe(true);
    });
});

describe("sdui oracle — reglas", () => {
    it("overflow del viewport → error", () => {
        const nodes = [{
            id: "x", type: "column" as const, parent: null,
            interactive: false, accessible: true,
        }];
        const diags = layoutRules(nodes,
            { x: { x: 0, y: 0, w: 500, h: 20 } }, { w: 390, h: 844 });
        expect(diags.some((d) =>
            d.rule === "sdui.layout.overflow" && d.severity === "error"))
            .toBe(true);
    });

    it("overflow vertical bajo scroll-view → sin error; borde negativo → error", () => {
        const nodes = [
            {
                id: "sv", type: "scroll-view" as const, parent: null,
                interactive: false, accessible: true, scroll: "y" as const,
            },
            {
                id: "fila", type: "column" as const, parent: "sv",
                interactive: false, accessible: true,
            },
            {
                id: "bad", type: "text" as const, parent: "sv",
                interactive: false, accessible: true, text: "x",
            },
        ];
        const diags = layoutRules(nodes, {
            sv: { x: 0, y: 0, w: 390, h: 844 },
            fila: { x: 0, y: 800, w: 390, h: 500 },
            bad: { x: 0, y: -10, w: 100, h: 20 },
        }, { w: 390, h: 844 });
        const rules = diags.filter((d) => d.rule === "sdui.layout.overflow");
        expect(rules.map((d) => d.nodeId)).toEqual(["bad"]);
    });

    it("scroll-view horizontal recorta en x, no en y", () => {
        const nodes = [
            {
                id: "sv", type: "scroll-view" as const, parent: null,
                interactive: false, accessible: true, scroll: "x" as const,
            },
            {
                id: "page", type: "column" as const, parent: "sv",
                interactive: false, accessible: true,
            },
            {
                id: "tall", type: "column" as const, parent: "sv",
                interactive: false, accessible: true,
            },
        ];
        const diags = layoutRules(nodes, {
            sv: { x: 0, y: 0, w: 390, h: 844 },
            page: { x: 390, y: 0, w: 390, h: 300 },
            tall: { x: 0, y: 0, w: 390, h: 2000 },
        }, { w: 390, h: 844 });
        const rules = diags.filter((d) => d.rule === "sdui.layout.overflow");
        expect(rules.map((d) => d.nodeId)).toEqual(["tall"]);
    });

    it("irToOracleInput marca el eje de scroll según props.horizontal", () => {
        const input = irToOracleInput({
            type: "scroll-view", id: "sv",
            children: [{ type: "text", id: "t", text: "hola" }],
        }, {}, { w: 390, h: 844 });
        expect(input.nodes.find((n) => n.id === "sv")!.scroll).toBe("y");
        const inputX = irToOracleInput({
            type: "scroll-view", id: "sv",
            props: { horizontal: true },
            children: [{ type: "text", id: "t", text: "hola" }],
        }, {}, { w: 390, h: 844 });
        expect(inputX.nodes.find((n) => n.id === "sv")!.scroll).toBe("x");
    });

    it("hermanos solapados → warn", () => {
        const nodes = [
            { id: "p", type: "column" as const, parent: null, interactive: false, accessible: true },
            { id: "a", type: "text" as const, parent: "p", interactive: false, accessible: true },
            { id: "b", type: "text" as const, parent: "p", interactive: false, accessible: true },
        ];
        const r = { x: 0, y: 0, w: 100, h: 20 };
        const diags = layoutRules(nodes,
            { p: { x: 0, y: 0, w: 390, h: 844 }, a: r, b: r },
            { w: 390, h: 844 });
        expect(diags.some((d) => d.rule === "sdui.layout.overlap"))
            .toBe(true);
    });

    it("interactivo <44pt → touch-target; con label → sin label warn", () => {
        const nodes = [{
            id: "b", type: "button" as const, parent: "p",
            interactive: true, accessible: true, label: "OK",
        }];
        const diags = a11yRules(nodes,
            { b: { x: 0, y: 0, w: 30, h: 30 } });
        expect(diags.map((d) => d.rule))
            .toEqual(["sdui.a11y.touch-target"]);
    });

    it("interactivo con texto descendiente → sin sdui.a11y.label", () => {
        const nodes = [
            {
                id: "b", type: "button" as const, parent: "p",
                interactive: true, accessible: true,
            },
            {
                id: "t", type: "text" as const, parent: "b",
                interactive: false, accessible: true, text: "ir",
            },
        ];
        const diags = a11yRules(nodes, {
            b: { x: 0, y: 0, w: 100, h: 48 },
            t: { x: 0, y: 0, w: 20, h: 20 },
        });
        expect(diags.some((d) => d.rule === "sdui.a11y.label")).toBe(false);
    });

    it("fontSize <12 → legibility", () => {
        const nodes = [{
            id: "t", type: "text" as const, parent: null,
            interactive: false, accessible: true, fontSize: 9, text: "x",
        }];
        const diags = a11yRules(nodes,
            { t: { x: 0, y: 0, w: 10, h: 11 } });
        expect(diags.some((d) => d.rule === "sdui.a11y.legibility"))
            .toBe(true);
    });
});

describe("sdui oracle — strict flex smells (paridad con warnLayoutSmells del reconciler)", () => {
    it("hijo de row+wrap con flexBasis sin flexShrink → warn; con flexShrink no", () => {
        const { diags } = irToOracleInput({
            type: "row", id: "r",
            style: { flexWrap: "wrap" },
            children: [
                { type: "column", id: "bad", style: { flexBasis: "30%" }, children: [] },
                { type: "column", id: "ok", style: { flexBasis: "58%", flexShrink: 1 }, children: [] },
            ],
        } as never, {}, { w: 390, h: 844 });
        const flex = diags.filter((d) => d.rule === "sdui.oracle.flexstrict");
        expect(flex.length).toBe(1);
        expect(flex[0].severity).toBe("warn");
        expect(flex[0].nodeId).toBe("bad");
        expect(flex[0].message).toContain("flexBasis");
    });

    it("texto largo dentro de row sin flexShrink → warn", () => {
        const { diags } = irToOracleInput({
            type: "row", id: "r",
            children: [
                { type: "text", id: "t", text: "x".repeat(40) },
                { type: "text", id: "s", text: "corto" },
            ],
        } as never, {}, { w: 390, h: 844 });
        const flex = diags.filter((d) => d.rule === "sdui.oracle.flexstrict");
        expect(flex.length).toBe(1);
        expect(flex[0].nodeId).toBe("t");
        expect(flex[0].message).toContain("texto largo");
    });
});

describe("sdui oracle — calidad visual automática (WCAG AA + texto truncado/comprimido)", () => {
    it("contrastRatio calcula WCAG 2.1 exacto (negro/blanco=21, gris claro/blanco falla AA)", () => {
        expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 2);
        expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 2);
        expect(contrastRatio("#999999", "#ffffff")!).toBeLessThan(4.5);
        expect(contrastRatio("#595959", "#ffffff")!).toBeGreaterThan(4.5);
    });

    it("a11yRules detecta contraste WCAG AA bajo heredando backgroundColor del padre y respeta texto grande", () => {
        const input = irToOracleInput({
            type: "column", id: "card",
            style: { backgroundColor: "#ffffff" },
            children: [
                { type: "text", id: "low", text: "Texto suave", style: { color: "#aaaaaa", fontSize: 14 } },
                { type: "text", id: "ok", text: "Texto legible", style: { color: "#222222", fontSize: 14 } },
                // #767676 sobre #ffffff ≈ 4.54:1; #8a8a8a sobre #ffffff ≈ 3.45:1 (falla normal 4.5, pasa grande 3.0)
                { type: "text", id: "largeOk", text: "Título grande", style: { color: "#8a8a8a", fontSize: 20 } },
            ],
        } as never, {}, { w: 390, h: 844 });
        const rects = {
            card: { x: 0, y: 0, w: 390, h: 200 },
            low: { x: 0, y: 0, w: 120, h: 20 },
            ok: { x: 0, y: 20, w: 120, h: 20 },
            largeOk: { x: 0, y: 40, w: 160, h: 28 },
        };
        const diags = a11yRules(input.nodes, rects).filter((d) => d.rule === "sdui.a11y.contrast");
        expect(diags.map((d) => d.nodeId)).toEqual(["low"]);
    });

    it("layoutRules detecta texto truncado por maxLines y caja con height insuficiente (text-cramped)", () => {
        const input = irToOracleInput({
            type: "column", id: "root",
            children: [
                {
                    type: "text", id: "trunc",
                    text: "Este es un texto muy largo que definitivamente supera una sola línea en 80pt",
                    props: { maxLines: 1 },
                    style: { width: 80, fontSize: 16 },
                },
                {
                    type: "text", id: "cramp",
                    text: "Texto de varias líneas forzado dentro de una caja fija diminuta de doce puntos",
                    style: { width: 80, height: 12, fontSize: 16 },
                },
                {
                    type: "text", id: "ok",
                    text: "Corto",
                    style: { width: 200, fontSize: 16 },
                },
            ],
        } as never, {}, { w: 390, h: 844 });
        const rects = {
            root: { x: 0, y: 0, w: 390, h: 300 },
            trunc: { x: 0, y: 0, w: 80, h: 20 },
            cramp: { x: 0, y: 20, w: 80, h: 12 },
            ok: { x: 0, y: 32, w: 200, h: 20 },
        };
        const diags = layoutRules(input.nodes, rects, { w: 390, h: 844 });
        expect(diags.some((d) => d.rule === "sdui.layout.text-truncated" && d.nodeId === "trunc")).toBe(true);
        expect(diags.some((d) => d.rule === "sdui.layout.text-cramped" && d.nodeId === "cramp")).toBe(true);
        expect(diags.some((d) => d.nodeId === "ok")).toBe(false);
    });
});
