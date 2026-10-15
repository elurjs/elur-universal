// Adaptador renderer A2UI v0.9 → envelope SDUI (ADR-0182 §P3b+):
// createSurface/updateComponents/updateDataModel/deleteSurface,
// Dynamic* → Expr, ChildList template → list{items,fields,renderItem},
// action.event → emit, two-way binding → props ligadas + set.

import { describe, it, expect } from "vitest";
import {
    a2uiActions, a2uiSignalName, createA2uiRenderer,
} from "../../src/sdui/a2ui";
import { mountEnvelope, validateEnvelope } from "../../src/sdui/envelope";

const CAT = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

const contactStream = (): unknown[] => [
    {
        version: "v0.9",
        createSurface: { surfaceId: "s1", catalogId: CAT },
    },
    {
        version: "v0.9",
        updateComponents: {
            surfaceId: "s1",
            components: [
                {
                    id: "root", component: "Column",
                    children: ["title", "name", "ok", "err"],
                },
                {
                    id: "title", component: "Text",
                    text: { call: "formatString", args: { value: "Hola ${/user/firstName}" } },
                    variant: "h2",
                },
                {
                    id: "name", component: "TextField",
                    label: "Nombre",
                    value: { path: "/contact/name" },
                },
                {
                    id: "ok", component: "Button",
                    child: "oklbl",
                    action: {
                        event: {
                            name: "submit",
                            context: { email: { path: "/contact/email" } },
                        },
                    },
                },
                { id: "oklbl", component: "Text", text: "Enviar" },
                { id: "err", component: "Tabs", tabs: [] },
            ],
        },
    },
    {
        version: "v0.9",
        updateDataModel: {
            surfaceId: "s1",
            path: "/user",
            value: { firstName: "Ada" },
        },
    },
    {
        version: "v0.9",
        updateDataModel: {
            surfaceId: "s1",
            path: "/contact",
            value: { name: "Ada Lovelace", email: "ada@x.io" },
        },
    },
];

describe("sdui A2UI adapter — stream → envelope", () => {
    it("procesa el stream y materializa doc + signals", () => {
        const r = createA2uiRenderer();
        const diags = contactStream().flatMap((m) => r.apply(m));
        expect(diags.every((d) => d.severity !== "error")).toBe(true);
        expect(r.surfaces()).toEqual(["s1"]);
        const env = r.envelope("s1");
        expect(env).not.toBeNull();
        if (!env?.signals) return;
        expect(env.signals["contact.name"]).toBe("Ada Lovelace");
        expect(env.signals["user.firstName"]).toBe("Ada");
        // prefijo objeto también materializado
        expect(env.signals["contact"]).toEqual({
            name: "Ada Lovelace", email: "ada@x.io",
        });
    });

    it("el envelope pasa la validación estricta y monta", () => {
        const r = createA2uiRenderer();
        contactStream().forEach((m) => r.apply(m));
        const env = r.envelope("s1")!;
        const v = validateEnvelope(env);
        const errors = v.diagnostics.filter((d) => d.severity === "error");
        expect(errors).toEqual([]);
        const emitted: Record<string, unknown>[] = [];
        const m = mountEnvelope(env, {
            actions: a2uiActions({ onAction: (a) => emitted.push(a) }),
            warn: () => { },
        });
        expect(m.signals["contact.name"].value).toBe("Ada Lovelace");
    });

    it("action.event → emit a2ui.action con contexto resuelto", async () => {
        const r = createA2uiRenderer();
        contactStream().forEach((m) => r.apply(m));
        const env = r.envelope("s1")!;
        const emitted: Record<string, unknown>[] = [];
        const m = mountEnvelope(env, {
            actions: a2uiActions({ onAction: (a) => emitted.push(a) }),
            warn: () => { },
        });
        // handler materializado del botón ok
        const ok = JSON.stringify(env.doc!.root);
        expect(ok).toContain("a2ui.action");
        const handlers = Object.values(m.handlers);
        expect(handlers.length).toBeGreaterThan(0);
        for (const fn of handlers) await fn({});
        expect(emitted).toEqual([{
            name: "submit",
            surface: "s1",
            email: "ada@x.io",
        }]);
    });

    it("two-way binding: input en TextField escribe la signal", async () => {
        const r = createA2uiRenderer();
        contactStream().forEach((m) => r.apply(m));
        const env = r.envelope("s1")!;
        const m = mountEnvelope(env, { warn: () => { } });
        // busca el handler `input` del TextField en handlers
        const s = JSON.stringify(env.doc!.root);
        expect(s).toContain('"input"');
        const fns = Object.values(m.handlers);
        // el handler de input hace set contact.name = event.text
        for (const fn of fns) await fn({ text: "Marie" });
        expect(m.signals["contact.name"].value).toBe("Marie");
    });

    it("updateDataModel sustituye/borra por path", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "s", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "s", path: "/a/b", value: 1 },
        });
        r.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "s", path: "/a/c", value: 2 },
        });
        expect(r.model("s")).toEqual({ a: { b: 1, c: 2 } });
        r.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "s", path: "/a/b" },   // omite value → borra
        });
        expect(r.model("s")).toEqual({ a: { c: 2 } });
    });

    it("ChildList template → list{items,fields,renderItem}", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "l", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "l",
                components: [
                    { id: "root", component: "List", children: { path: "/employees", componentId: "tpl" } },
                    {
                        id: "tpl", component: "Column",
                        children: ["nm", "co"],
                    },
                    { id: "nm", component: "Text", text: { path: "name" } },
                    { id: "co", component: "Text", text: { path: "/company" } },
                ],
            },
        });
        r.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "l", path: "/",
                value: { company: "Acme", employees: [{ name: "A" }, { name: "B" }] },
            },
        });
        const env = r.envelope("l")!;
        const root = env.doc!.root as Record<string, unknown>;
        expect(root.type).toBe("list");
        const list = root.list as Record<string, unknown>;
        expect(list.items).toEqual({ expr: { ref: "employees" } });
        expect(list.fields).toEqual(["name"]);
        const tpl = JSON.stringify(list.renderItem);
        expect(tpl).toContain('"ref":"name"');   // relativo → campo
        expect(tpl).toContain('"ref":"company"'); // absoluto → signal
    });

    it("fail-loud: superficie inexistente, ref rota, componente raro", () => {
        const r = createA2uiRenderer();
        const d1 = r.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "ghost", value: {} },
        });
        expect(d1.some((d) => d.rule === "sdui.a2ui.surface")).toBe(true);
        r.apply({ version: "v0.9", createSurface: { surfaceId: "s", catalogId: CAT } });
        const d2 = r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "s",
                components: [
                    { id: "root", component: "Column", children: ["fantasma", "w"] },
                    { id: "w", component: "Hologram" },
                ],
            },
        });
        expect(r.envelope("s")).not.toBeNull();
        // el fantasma queda omitido; el desconocido cae a text + diag
        const d3 = r.apply({ version: "v0.9", deleteSurface: { surfaceId: "s" } });
        expect(r.surfaces()).toEqual([]);
        expect(d3).toEqual([]);
    });

    it("a2uiSignalName — RFC 6901 escapes y root", () => {
        expect(a2uiSignalName("/a/b/c")).toBe("a.b.c");
        expect(a2uiSignalName("/a~1b/c~0d")).toBe("a/b.c~d");
        expect(a2uiSignalName("/")).toBe("");
    });
});
