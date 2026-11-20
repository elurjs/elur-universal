// Adaptador A2UI v1.0 (ADR-0222): dialecto por superficie, directivas
// @path/@call/@index, {path}/{call} literales, escape @@, mixins
// @checks/@accessibility/@catalogId, createSurface inline, null-delete,
// theme rechazado, userMessage y RPC bidireccional.

import { describe, it, expect } from "vitest";
import {
    A2UI_BASIC_CATALOG_V1, a2uiActions, createA2uiRenderer,
} from "../../src/sdui/a2ui";

const CAT1 = A2UI_BASIC_CATALOG_V1;
const CAT0 = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

const create = (
    r: ReturnType<typeof createA2uiRenderer>, extra?: object,
): unknown => ({
    version: "1.0",
    createSurface: {
        surfaceId: "s1", catalogId: CAT1, ...extra,
    },
});

const comps = (components: object[]): unknown => ({
    version: "1.0",
    updateComponents: { surfaceId: "s1", components },
});

describe("A2UI v1.0 — detección de dialecto por superficie", () => {
    it("version 1.0 fija el dialecto; sin pistas cae a 0.9", () => {
        const r = createA2uiRenderer();
        r.apply({ createSurface: { surfaceId: "a", catalogId: CAT0 } });
        r.apply({ createSurface: { surfaceId: "b", catalogId: CAT1 } });
        r.apply(create(r, undefined) as never);
        expect(r.specVersion("a")).toBe("0.9");
        expect(r.specVersion("b")).toBe("1.0");
        expect(r.specVersion("s1")).toBe("1.0");
        expect(r.specVersion("nope")).toBeNull();
    });

    it("superficies 0.9 y 1.0 conviven en el mismo renderer", () => {
        const r = createA2uiRenderer();
        r.apply({
            createSurface: { surfaceId: "old", catalogId: CAT0 },
        });
        r.apply(create(r) as never);
        r.apply({
            updateComponents: {
                surfaceId: "old",
                components: [
                    { id: "root", component: "Text", text: { path: "/x" } },
                ],
            },
        });
        r.apply(comps([
            { id: "root", component: "Text", text: { "@path": "/x" } },
        ]) as never);
        const envOld = r.envelope("old");
        const envNew = r.envelope("s1");
        expect(JSON.stringify(envOld)).toContain('"ref":"x"');
        expect(JSON.stringify(envNew)).toContain('"ref":"x"');
    });
});

describe("A2UI v1.0 — directivas @ y literales", () => {
    it("@path resuelve a ref; {path} plano es literal", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Column", children: ["a", "b"] },
            { id: "a", component: "Text", text: { "@path": "/user/name" } },
            { id: "b", component: "Text", text: { path: "/user/name" } },
        ]) as never);
        const env = r.envelope("s1");
        const root = env!.doc!.root as {
            children: Array<{ text: unknown }>;
        };
        expect(root.children[0].text).toEqual({
            expr: { ref: "user.name" },
        });
        // literal object → {lit:{...}} sin resolver
        expect(root.children[1].text).toEqual({
            expr: { lit: { path: "/user/name" } },
        });
    });

    it("@@ escapa a @ literal en objetos", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text",
                text: { "@@path": "literal-at" } },
        ]) as never);
        const env = r.envelope("s1");
        expect(JSON.stringify(env!.doc!.root)).toContain('"@path"');
    });

    it("directiva @ desconocida → diagnóstico + literal, nunca silencio", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: { "@hack": "x" } },
        ]) as never);
        r.envelope("s1");
        const diags = r.envelopeDiagnostics("s1");
        expect(diags.some((d) => d.rule === "sdui.a2ui.directive"))
            .toBe(true);
    });

    it("@call invoca funciones del catálogo (and/required)", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: {
                "@call": "formatString",
                args: { value: "Hola ${/user/name}" },
            } },
        ]) as never);
        const env = r.envelope("s1");
        expect(JSON.stringify(env!.doc!.root)).toContain('"ref":"user.name"');
    });

    it("@index fuera de colección → diagnóstico", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: { "@index": 0 } },
        ]) as never);
        r.envelope("s1");
        expect(r.envelopeDiagnostics("s1").some(
            (d) => d.rule === "sdui.a2ui.directive")).toBe(true);
    });
});

describe("A2UI v1.0 — mixins de componente", () => {
    it("@checks valida con DynamicBoolean", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "TextField", label: "N",
                value: { path: "/n" },
                "@checks": [
                    { "@call": "required", args: { value: { "@path": "/n" } },
                        message: "Requerido" },
                ] },
        ]) as never);
        const env = r.envelope("s1");
        const s = JSON.stringify(env!.doc!.root);
        expect(s).toContain('"invalid"');
        expect(s).toContain("Requerido");
    });

    it("checks bare en v1.0 NO se leen (son props literales)", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "TextField", label: "N",
                value: { path: "/n" },
                checks: [
                    { call: "required", args: { value: { path: "/n" } },
                        message: "Requerido" },
                ] },
        ]) as never);
        const env = r.envelope("s1");
        expect(JSON.stringify(env!.doc!.root)).not.toContain('"invalid"');
    });

    it("@accessibility mapea label/role/description a props", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: "x",
                "@accessibility": {
                    label: "Etiqueta accesible", role: "header",
                    description: "Descripción",
                } },
        ]) as never);
        const root = r.envelope("s1")!.doc!.root as {
            props: Record<string, unknown>;
        };
        expect(root.props.label).toBe("Etiqueta accesible");
        expect(root.props.role).toBe("header");
        expect(root.props.description).toBe("Descripción");
    });

    it("@catalogId desconocido → fallback con diagnóstico", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: "x",
                "@catalogId": "https://evil.example/catalog.json" },
        ]) as never);
        r.envelope("s1");
        const diags = r.envelopeDiagnostics("s1");
        expect(diags.some((d) => d.rule === "sdui.a2ui.catalog"))
            .toBe(true);
        expect(JSON.stringify(r.envelope("s1")!.doc!.root))
            .toContain("no soportado");
    });

    it("@catalogId de otra versión → error de mezcla", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Text", text: "x",
                "@catalogId": CAT0 },
        ]) as never);
        r.envelope("s1");
        expect(r.envelopeDiagnostics("s1").some(
            (d) => d.rule === "sdui.a2ui.catalog" &&
                d.message.includes("versión"))).toBe(true);
    });
});

describe("A2UI v1.0 — mensajes", () => {
    it("createSurface inline con components + dataModel", () => {
        const r = createA2uiRenderer();
        r.apply(create(r, {
            components: [
                { id: "root", component: "Text", text: { "@path": "/n" } },
            ],
            dataModel: { n: "inline" },
        }) as never);
        const env = r.envelope("s1");
        expect(env).not.toBeNull();
        expect(env!.signals!.n).toBe("inline");
        expect(JSON.stringify(env!.doc!.root)).toContain('"ref":"n"');
    });

    it("updateDataModel null borra en v1.0 pero no en 0.9", () => {
        const r = createA2uiRenderer();
        r.apply(create(r, { dataModel: { n: 1 } }) as never);
        r.apply({
            createSurface: { surfaceId: "old", catalogId: CAT0 },
        });
        r.apply({
            updateDataModel: { surfaceId: "s1", path: "/n", value: null },
        });
        r.apply({
            updateDataModel: {
                surfaceId: "old", path: "/n", value: "x",
            },
        });
        r.apply({
            updateDataModel: { surfaceId: "old", path: "/n", value: null },
        });
        expect(r.model("s1")!.n).toBeUndefined();
        expect(r.model("old")!.n).toBeNull();
    });

    it("updateDataModel sin value en v1.0 → error de esquema", () => {
        const r = createA2uiRenderer();
        r.apply(create(r, { dataModel: { n: 1 } }) as never);
        const diags = r.apply({
            updateDataModel: { surfaceId: "s1", path: "/n" },
        });
        expect(diags.some((d) => d.rule === "sdui.a2ui.data")).toBe(true);
        expect(r.model("s1")!.n).toBe(1);
    });

    it("theme en v1.0 → warn e ignorado", () => {
        const r = createA2uiRenderer();
        const diags = r.apply(create(r, {
            theme: { primaryColor: "#f00" },
        }) as never);
        expect(diags.some((d) => d.rule === "sdui.a2ui.theme")).toBe(true);
    });

    it("surfaceId duplicado → diagnóstico (norma v1.0)", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        const diags = r.apply(create(r) as never);
        expect(diags.some((d) => d.rule === "sdui.a2ui.surface"))
            .toBe(true);
    });
});

describe("A2UI v1.0 — acciones y bindings", () => {
    it("action.event.userMessage viaja resuelto", () => {
        const r = createA2uiRenderer();
        const seen: Record<string, unknown>[] = [];
        const actions = a2uiActions({ onAction: (a) => seen.push(a) });
        expect(actions["a2ui.action"]).toBeDefined();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Button", child: "lbl",
                action: {
                    event: {
                        name: "send",
                        userMessage: { "@path": "/draft" },
                    },
                } },
            { id: "lbl", component: "Text", text: "Enviar" },
        ]) as never);
        const env = r.envelope("s1");
        const btn = env!.doc!.root as { events: Record<string, unknown> };
        const press = btn.events.press as {
            do: Array<{ args: Record<string, unknown> }>;
        };
        expect(press.do[0].args.userMessage).toEqual({ ref: "draft" });
    });

    it("two-way binding acepta {path} y {@path}", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply(comps([
            { id: "root", component: "Column", children: ["a", "b"] },
            { id: "a", component: "TextField", label: "A",
                value: { path: "/va" } },
            { id: "b", component: "TextField", label: "B",
                value: { "@path": "/vb" } },
        ]) as never);
        r.envelope("s1");
        const bp = r.boundPaths("s1");
        expect(bp.va).toBe("/va");
        expect(bp.vb).toBe("/vb");
    });
});

describe("A2UI v1.0 — RPC bidireccional", () => {
    it("callRendererFunction invoca handler registrado → response", () => {
        const out: Record<string, unknown>[] = [];
        const r = createA2uiRenderer({
            rendererFunctions: {
                getTime: (a) => `t:${a.tz ?? "utc"}`,
            },
            onOutbound: (m) => out.push(m),
        });
        r.apply(create(r) as never);
        const diags = r.apply({
            callRendererFunction: {
                surfaceId: "s1", callId: "c1",
                functionCall: { call: "getTime", args: { tz: "es" } },
            },
        });
        expect(diags).toEqual([]);
        expect(out).toEqual([{
            rendererFunctionResponse: { callId: "c1", value: "t:es" },
        }]);
    });

    it("función no registrada → error INVALID_FUNCTION_CALL", () => {
        const r = createA2uiRenderer();
        r.apply(create(r) as never);
        r.apply({
            callRendererFunction: {
                callId: "c2",
                functionCall: { call: "eval", args: { code: "1+1" } },
            },
        });
        const out = r.takeOutbound();
        const err = out[0].error as { code: string; functionCallId: string };
        expect(err.code).toBe("INVALID_FUNCTION_CALL");
        expect(err.functionCallId).toBe("c2");
    });

    it("handler que lanza → error FUNCTION_ERROR", () => {
        const r = createA2uiRenderer({
            rendererFunctions: {
                boom: () => {
                    throw new Error("kaput");
                },
            },
        });
        r.apply(create(r) as never);
        r.apply({
            callRendererFunction: {
                callId: "c3", functionCall: { call: "boom" },
            },
        });
        const err = r.takeOutbound()[0].error as { code: string };
        expect(err.code).toBe("FUNCTION_ERROR");
        expect(JSON.stringify(r.takeOutbound())).toBe("[]");
    });

    it("callAgentFunction encola mensaje; agentFunctionResponse lo resuelve", () => {
        const r = createA2uiRenderer({ nextCallId: () => "fix-1" });
        r.apply(create(r) as never);
        const callId = r.callAgentFunction("s1", "save", { n: 1 });
        expect(callId).toBe("fix-1");
        const out = r.takeOutbound();
        expect(out).toEqual([{
            callAgentFunction: {
                surfaceId: "s1", callId: "fix-1",
                functionCall: { call: "save", args: { n: 1 } },
            },
        }]);
        const got: [string, boolean, unknown][] = [];
        r.onAgentResult((id, ok, p) => got.push([id, ok, p]));
        r.apply({
            agentFunctionResponse: { callId: "fix-1", value: { ok: 1 } },
        });
        expect(got).toEqual([["fix-1", true, { ok: 1 }]]);
    });

    it("agentFunctionResponse con error → ok=false + payload error", () => {
        const r = createA2uiRenderer();
        const got: [string, boolean][] = [];
        r.onAgentResult((id, ok) => got.push([id, ok]));
        r.apply({
            agentFunctionResponse: {
                callId: "c9", error: { code: "FAILED", message: "x" },
            },
        });
        expect(got).toEqual([["c9", false]]);
    });
});

describe("A2UI v1.0 — regresión 0.9 intacta", () => {
    it("{path}/{call} planos siguen siendo directivas en 0.9", () => {
        const r = createA2uiRenderer();
        r.apply({
            createSurface: { surfaceId: "old", catalogId: CAT0 },
        });
        r.apply({
            updateComponents: {
                surfaceId: "old",
                components: [
                    { id: "root", component: "Text",
                        text: { path: "/x" } },
                ],
            },
        });
        const env = r.envelope("old");
        expect(JSON.stringify(env!.doc!.root)).toContain('"ref":"x"');
        // {path} en 0.9 no produce literal
        expect(JSON.stringify(env!.doc!.root)).not.toContain('"lit":{"path"');
    });
});
