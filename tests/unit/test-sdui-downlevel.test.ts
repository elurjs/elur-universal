// @vitest-environment jsdom
// Downlevelers de IR (ADR-0182 §P1): cadena de escalones por versión.
// 10→9 hornéa la semántica ADR-0127 (herencia tipográfica + shorthand
// flex) — exacta: el binding heredado se copia como valor propio y el
// descendiente se suscribe a la misma signal, como en v10.

import { describe, it, expect } from "vitest";
import { IR_VERSION } from "../../src/ir/schema";
import type { IRDocument, IRNode } from "../../src/ir/schema";
import {
    downlevelDocument, SDUI_VERSION, serveEnvelope,
    type RichNode, type SduiEnvelope, type SduiProfile,
} from "../../src/sdui/index";

const DOC = (root: IRNode): IRDocument => ({ irVersion: IR_VERSION, root });

const col = (style: Record<string, unknown>, children: IRNode[]): IRNode => ({
    type: "column", style: style as IRNode["style"], children,
});

describe("sdui downlevel (ADR-0182 P1)", () => {
    it("target = IR_VERSION → identidad", () => {
        const doc = DOC({ type: "text", text: "h" });
        const r = downlevelDocument(doc, IR_VERSION);
        expect(r.document).toBe(doc);
        expect(r.diagnostics).toHaveLength(0);
    });

    it("target futuro → error sdui.downlevel.version", () => {
        const r = downlevelDocument(DOC({ type: "text" }),
            IR_VERSION + 1);
        expect(r.document).toBeNull();
        expect(r.diagnostics[0].rule).toBe("sdui.downlevel.version");
    });

    it("target bajo el piso (ir<1) → error sdui.downlevel.version", () => {
        const r = downlevelDocument(DOC({ type: "text" }), 0);
        expect(r.document).toBeNull();
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.version")).toBe(true);
    });

    it("cadena completa hasta ir=1: todos los escalones existen", () => {
        const r = downlevelDocument(DOC({ type: "text", text: "x" }), 1);
        expect(r.document).not.toBeNull();
        expect(r.document!.irVersion).toBe(1);
        expect(r.diagnostics).toHaveLength(0);
    });

    it("9→8: list.materialization se retira con warn (ADR-0056)", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: {
                    renderItem: { type: "text", text: "i" },
                    materialization: "js",
                },
            } as IRNode,
        };
        const r = downlevelDocument(doc, 8);
        expect(r.document).not.toBeNull();
        expect(r.document!.irVersion).toBe(8);
        expect(r.document!.root.list!.materialization).toBeUndefined();
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.materialization" &&
                d.severity === "warn")).toBe(true);
    });

    it("8→7: transforms de compositor se retiran con warn (ADR-0038)",
        () => {
            const doc = DOC(col({}, [
                {
                    type: "row",
                    style: { translateX: 5, rotate: 10, width: 9 },
                } as IRNode,
            ]));
            const r = downlevelDocument(doc, 7);
            const row = r.document!.root.children![0];
            expect(row.style).toEqual({ width: 9 });
            const warns = r.diagnostics.filter(
                (d) => d.rule === "sdui.downlevel.styleKey");
            expect(warns).toHaveLength(2);
        });

    it("7→6: renderItem factory id → error (ADR-0037)", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: { renderItem: "f3" },
            } as IRNode,
        };
        const r = downlevelDocument(doc, 6);
        // El doc baja pero la fila es irrepresentable — error visible.
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.factory" &&
                d.severity === "error")).toBe(true);
        // 9→8 ya advirtió de la misma factory (contexto distinto).
        const a9 = downlevelDocument(doc, 8);
        expect(a9.document).not.toBeNull();
    });

    it("6→5: list.virtual se retira con warn (ADR-0033)", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: {
                    renderItem: { type: "text", text: "i" },
                    virtual: { rowHeight: 44, overscan: 3 },
                },
            } as IRNode,
        };
        const r = downlevelDocument(doc, 5);
        expect(r.document!.root.list!.virtual).toBeUndefined();
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.virtual" &&
                d.severity === "warn")).toBe(true);
    });

    it("5→4: list.poolSize se retira con warn (ADR-0031)", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: {
                    renderItem: { type: "text", text: "i" },
                    poolSize: 8,
                },
            } as IRNode,
        };
        const r = downlevelDocument(doc, 4);
        expect(r.document!.root.list!.poolSize).toBeUndefined();
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.poolSize")).toBe(true);
    });

    it("4→3: binding en style → error; clave v4 → warn (ADR-0024)",
        () => {
            const doc = DOC(col({ display: "flex" }, [
                {
                    type: "text", text: "a",
                    style: {
                        color: { kind: "signal", signal: "accent" },
                        fontSize: 12,
                    },
                } as IRNode,
                { type: "text", text: "b", style: { opacity: 0.5 } },
            ]));
            const r = downlevelDocument(doc, 3);
            const kids = r.document!.root.children!;
            expect(r.diagnostics.some(
                (d) => d.rule === "sdui.downlevel.styleBinding" &&
                    d.severity === "error")).toBe(true);
            // display/opacity son vocabulario v4 → warn + retiradas.
            expect(r.document!.root.style).toEqual({});
            expect(kids[1].style).toEqual({});
            const styleKeyWarns = r.diagnostics.filter(
                (d) => d.rule === "sdui.downlevel.styleKey");
            expect(styleKeyWarns.length).toBeGreaterThanOrEqual(2);
            // el binding queda — lo decide el lector viejo; la
            // geometría estática (fontSize) sobrevive.
            expect((kids[0].style as Record<string, unknown>).fontSize)
                .toBe(12);
        });

    it("3→2: props/evento select de text-input → warn (ADR-0021)",
        () => {
            const doc = DOC(col({}, [
                {
                    type: "text-input",
                    props: { keyboard: "email", maxlength: 10, hint: "x" },
                    events: {
                        select: { handler: "h1" },
                        change: { handler: "h2" },
                    },
                } as IRNode,
            ]));
            const r = downlevelDocument(doc, 2);
            const ti = r.document!.root.children![0];
            expect(ti.props).toEqual({ hint: "x" });
            expect(ti.events).toEqual({ change: { handler: "h2" } });
            expect(r.diagnostics.filter(
                (d) => d.rule === "sdui.downlevel.prop" ||
                    d.rule === "sdui.downlevel.event").length).toBe(3);
        });

    it("2→1: renderItem no-IRNode → error (ADR-0014)", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: { renderItem: 42 },
            } as unknown as IRNode,
        };
        const r = downlevelDocument(doc, 1);
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.factory" &&
                d.severity === "error")).toBe(true);
    });

    it("cadena acumulativa: un doc v10 con features de cada era llega " +
        "a ir=1 con diagnósticos por cada escalón tocado", () => {
            const doc: IRDocument = {
                irVersion: IR_VERSION,
                root: col({ color: "red" }, [
                    {
                        type: "list",
                        list: {
                            renderItem: { type: "text", text: "i" },
                            materialization: "host",
                            virtual: { rowHeight: 30 },
                            poolSize: 4,
                        },
                    } as IRNode,
                ]),
            };
            const r = downlevelDocument(doc, 1);
            expect(r.document!.irVersion).toBe(1);
            const rules = r.diagnostics.map((d) => d.rule);
            expect(rules).toContain("sdui.downlevel.materialization");
            expect(rules).toContain("sdui.downlevel.virtual");
            expect(rules).toContain("sdui.downlevel.poolSize");
        });

    it("10→9: herencia tipográfica horneada en text/button/text-input",
        () => {
            const doc = DOC(col({ color: "red", fontSize: 20 }, [
                { type: "text", text: "a" },
                { type: "button", text: "b", style: { color: "blue" } },
                { type: "row", children: [{ type: "text", text: "c" }] },
            ]));
            const r = downlevelDocument(doc, 9);
            expect(r.document!.irVersion).toBe(9);
            const kids = r.document!.root.children!;
            // text hereda color+fontSize del column.
            expect(kids[0].style).toEqual({ color: "red", fontSize: 20 });
            // el propio gana por clave; fontSize sigue heredado.
            expect(kids[1].style).toEqual({
                color: "blue", fontSize: 20,
            });
            // la herencia atraviesa el row (que no la recibe a sí misma).
            const row = kids[2];
            expect(row.style).toBeUndefined();
            expect(row.children![0].style).toEqual({
                color: "red", fontSize: 20,
            });
        });

    it("10→9: binding heredado se copia como valor propio (exacto)",
        () => {
            const bound = { kind: "signal", signal: "accent" };
            const doc = DOC(col({ color: bound }, [
                { type: "text", text: "a" },
                { type: "text", text: "b", style: { fontSize: 14 } },
            ]));
            const r = downlevelDocument(doc, 9);
            const kids = r.document!.root.children!;
            // El binding viaja a los descendientes — en v9 se suscriben
            // a "accent" directamente, misma semántica que v10.
            expect(kids[0].style).toEqual({ color: bound });
            expect(kids[1].style).toEqual({
                color: bound, fontSize: 14,
            });
        });

    it("10→9: shorthand flex expandido a longhands", () => {
        const doc = DOC(col({}, [
            { type: "text", text: "a", style: { flex: 2 } },
            { type: "row", style: { flex: 0 } },
        ]));
        const r = downlevelDocument(doc, 9);
        const kids = r.document!.root.children!;
        expect(kids[0].style).toEqual({
            flexGrow: 2, flexShrink: 1, flexBasis: 0,
        });
        expect(kids[1].style).toEqual({ flexGrow: 0, flexShrink: 0 });
    });

    it("10→9: renderItem template hereda; factory id → warn", () => {
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list", style: { color: "green" } as IRNode["style"],
                list: {
                    renderItem: { type: "text", text: "item" },
                },
            } as IRNode,
        };
        const r = downlevelDocument(doc, 9);
        const list = r.document!.root.list!;
        expect((list.renderItem as IRNode).style).toEqual({
            color: "green",
        });
        expect(r.diagnostics).toHaveLength(0);

        const doc2: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                type: "list",
                list: { renderItem: "f7" },
            } as IRNode,
        };
        const r2 = downlevelDocument(doc2, 9);
        expect(r2.document).not.toBeNull();
        expect(r2.diagnostics.some(
            (d) => d.rule === "sdui.downlevel.factory" &&
                d.severity === "warn")).toBe(true);
    });
});

describe("gateway + downlevel", () => {
    const PROFILE = (over?: Partial<SduiProfile>): SduiProfile => ({
        platform: "web", ir: IR_VERSION, sdui: SDUI_VERSION, ...over,
    });

    it("sdui+ir antiguo → static + downlevel (live exige ambas)", () => {
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "column", style: { color: "red" },
                    children: [
                        {
                            when: { lit: true },
                            then: { type: "text", text: "x" }
                        },
                    ],
                } as unknown as RichNode,
            },
        };
        const r = serveEnvelope(env, PROFILE({ ir: 9 }));
        expect(r.mode).toBe("static");
        if (r.mode === "static") {
            expect(r.document.irVersion).toBe(9);
            // El when se evaluó (static) y la herencia se horneó.
            const kids = r.document.root.children!;
            expect(kids[0].type).toBe("text");
            expect(kids[0].style).toEqual({ color: "red" });
        }
    });

    it("perfil sin dialecto e ir vigente → static sin downlevel", () => {
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "x" } as IRNode },
        };
        const r = serveEnvelope(env, { platform: "web", ir: IR_VERSION });
        expect(r.mode).toBe("static");
        if (r.mode === "static") {
            expect(r.document.irVersion).toBe(IR_VERSION);
        }
    });

    it("perfil ir futuro → rechazo sdui.gateway.version", () => {
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "x" } as IRNode },
        };
        try {
            serveEnvelope(env, { platform: "web", ir: IR_VERSION + 1 });
            expect.unreachable();
        } catch (e) {
            const diags = (e as { diagnostics?: { rule: string }[] })
                .diagnostics ?? [];
            expect(diags.some((d) => d.rule === "sdui.gateway.version"))
                .toBe(true);
        }
    });
});
