// Adaptador renderer A2UI v0.9 → envelope SDUI (ADR-0182 §P3b+):
// createSurface/updateComponents/updateDataModel/deleteSurface,
// Dynamic* → Expr, ChildList template → list{items,fields,renderItem},
// action.event → emit, two-way binding → props ligadas + set.

import { describe, it, expect } from "vitest";
import {
    a2uiActions, a2uiSignalName, createA2uiRenderer,
} from "../../src/sdui/a2ui";
import { mountEnvelope, validateEnvelope } from "../../src/sdui/envelope";
import { lowerDocument } from "../../src/sdui/lower";
import { renderTestScreen } from "../../src/testing";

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
        // el handler de input hace set contact.name = event.data.text —
        // el backend despacha el EventEnvelope completo (src/events.ts)
        for (const fn of fns) {
            await fn({
                v: 5, event: "input", origin: "user", ts: 0,
                data: { text: "Marie" },
            });
        }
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
        expect(r.envelopeDiagnostics("s").some((d) =>
            d.rule === "sdui.a2ui.component")).toBe(true);
        const d3 = r.apply({ version: "v0.9", deleteSurface: { surfaceId: "s" } });
        expect(r.surfaces()).toEqual([]);
        expect(d3).toEqual([]);
    });

    it("a2uiSignalName — RFC 6901 escapes y root", () => {
        expect(a2uiSignalName("/a/b/c")).toBe("a.b.c");
        expect(a2uiSignalName("/a~1b/c~0d")).toBe("a/b.c~d");
        expect(a2uiSignalName("/")).toBe("");
    });

    it("Image emite src + label en props (no url/semantics)", () => {
        const r = createA2uiRenderer();
        r.apply({
            version: "v0.9",
            createSurface: { surfaceId: "img", catalogId: CAT },
        });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "img",
                components: [
                    { id: "root", component: "Column", children: ["pic"] },
                    {
                        id: "pic", component: "Image",
                        url: "https://x.test/a.png",
                        description: "Foto de puerto",
                        fit: "scaleDown",
                    },
                ],
            },
        });
        const env = r.envelope("img")!;
        const img = (env.doc!.root as Record<string, unknown>)
            .children as Array<Record<string, unknown>>;
        const node = img[0];
        expect(node.props).toMatchObject({
            src: "https://x.test/a.png",
            label: "Foto de puerto",
        });
        expect((node.props as Record<string, unknown>).url).toBeUndefined();
        expect(node.semantics).toBeUndefined();

        const lowered = lowerDocument(env.doc!, {
            signals: {}, intents: { signals: {} }, mode: "static",
        });
        const out = (lowered.document.root as Record<string, unknown>)
            .children as Array<Record<string, unknown>>;
        expect(out[0].props).toMatchObject({
            src: "https://x.test/a.png",
            label: "Foto de puerto",
        });
    });

    it("CheckBox/TextField/DateTimeInput materializan variantes portables", () => {
        const r = createA2uiRenderer();
        r.apply({
            version: "v0.9",
            createSurface: { surfaceId: "form", catalogId: CAT },
        });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "form",
                components: [
                    {
                        id: "root", component: "Column",
                        children: ["cb", "tf", "dt"],
                    },
                    {
                        id: "cb", component: "CheckBox",
                        label: "Acepto", value: { path: "/ok" },
                    },
                    {
                        id: "tf", component: "TextField",
                        label: "Notas", variant: "longText", rows: 4,
                    },
                    {
                        id: "dt", component: "DateTimeInput",
                        label: "Hora", type: "time",
                    },
                ],
            },
        });
        const root = (r.envelope("form")!.doc!.root as Record<string, unknown>)
            .children as Array<Record<string, unknown>>;
        const sw = (root[0].children as Array<Record<string, unknown>>)[0];
        expect(sw.props).toMatchObject({ variant: "checkbox" });
        expect(root[1].props).toMatchObject({ multiline: true, rows: 4 });
        expect(root[2].props).toMatchObject({ keyboard: "time" });
    });

    it("el alias `semantics` se fusiona en props y no pisa el valor explícito", () => {
        const lowered = lowerDocument({
            root: {
                type: "text", text: "Hola",
                props: { label: "explícito" },
                semantics: { label: "alias", hint: "pista" },
            },
        }, { signals: {}, intents: { signals: {} }, mode: "static" });
        expect(lowered.document.root.props).toMatchObject({
            label: "explícito",
            hint: "pista",
        });
    });

    it("Tabs: tablist/tab/tabpanel con estado local y cambio de panel", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "t", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "t",
                components: [
                    { id: "root", component: "Column", children: ["tabs"] },
                    {
                        id: "tabs", component: "Tabs",
                        tabs: [
                            { title: "Uno", child: "p1" },
                            { title: "Dos", child: "p2" },
                        ],
                    },
                    { id: "p1", component: "Text", text: "Panel A" },
                    { id: "p2", component: "Text", text: "Panel B" },
                ],
            },
        });
        const env = r.envelope("t")!;
        expect(JSON.stringify(env.doc).includes("no soportado")).toBe(false);
        expect(env.signals!["__a2ui_tab_tabs"]).toBe(0);
        const m = mountEnvelope(env, { warn: () => { } });
        const screen = renderTestScreen(m);
        const tabs = screen.byRole("tab");
        const panels = screen.byRole("tabpanel");
        expect(tabs.length).toBe(2);
        expect(panels.length).toBe(2);
        expect(tabs[0].semantics.selected).toBe(true);
        expect(panels[0].style.display).not.toBe("none");
        expect(panels[1].style.display).toBe("none");

        screen.fire.press(tabs[1]);
        expect(m.signals["__a2ui_tab_tabs"].value).toBe(1);
        expect(tabs[1].semantics.selected).toBe(true);
        expect(panels[1].style.display).not.toBe("none");
        expect(panels[0].style.display).toBe("none");
        expect(screen.text(panels[1])).toContain("Panel B");
    });

    it("Modal: trigger abre dialog y Cerrar lo cierra", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "m", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "m",
                components: [
                    { id: "root", component: "Column", children: ["modal"] },
                    {
                        id: "modal", component: "Modal",
                        trigger: "open", content: "box",
                    },
                    {
                        id: "open", component: "Button", child: "openlbl",
                        action: { event: { name: "open" } },
                    },
                    { id: "openlbl", component: "Text", text: "Abrir" },
                    {
                        id: "box", component: "Column",
                        children: ["boxtxt"],
                    },
                    { id: "boxtxt", component: "Text", text: "Contenido" },
                ],
            },
        });
        const env = r.envelope("m")!;
        expect(JSON.stringify(env.doc).includes("no soportado")).toBe(false);
        expect(env.signals!["__a2ui_modal_modal"]).toBe(0);
        const m = mountEnvelope(env, {
            actions: a2uiActions({ onAction: () => { } }),
            warn: () => { },
        });
        const screen = renderTestScreen(m);
        const dialog = screen.byRole("dialog")[0];
        const buttons = screen.findAll((n) => n.type === "button");
        expect(dialog.style.display).toBe("none");

        screen.fire.press(buttons[0]);
        expect(m.signals["__a2ui_modal_modal"].value).toBe(1);
        expect(dialog.style.display).not.toBe("none");
        expect(screen.text(dialog)).toContain("Contenido");

        screen.fire.press(screen.byLabel("Cerrar")[0]);
        expect(m.signals["__a2ui_modal_modal"].value).toBe(0);
        expect(dialog.style.display).toBe("none");
    });

    it("ChoicePicker exclusivo y múltiple escriben el data model", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "c", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "c",
                components: [
                    { id: "root", component: "Column", children: ["one", "many"] },
                    {
                        id: "one", component: "ChoicePicker",
                        label: "Color",
                        options: [
                            { label: "Rojo", value: "red" },
                            { label: "Azul", value: "blue" },
                        ],
                        value: { path: "/color" },
                    },
                    {
                        id: "many", component: "ChoicePicker",
                        variant: "multipleSelection",
                        label: "Extras",
                        options: [
                            { label: "Uno", value: "a" },
                            { label: "Dos", value: "b" },
                            { label: "Tres", value: "c" },
                        ],
                        value: { path: "/tags" },
                    },
                ],
            },
        });
        r.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "c", path: "/",
                value: { color: ["red"], tags: ["a"] },
            },
        });
        const env = r.envelope("c")!;
        expect(JSON.stringify(env.doc).includes("no soportado")).toBe(false);
        const m = mountEnvelope(env, { warn: () => { } });
        const screen = renderTestScreen(m);
        const radios = screen.byRole("radio");
        const checks = screen.byRole("checkbox");
        expect(radios.length).toBe(2);
        expect(checks.length).toBe(3);
        expect(radios[0].semantics.checked).toBe(true);

        screen.fire.press(radios[1]);
        expect(m.signals["color"].value).toEqual(["blue"]);
        expect(radios[1].semantics.checked).toBe(true);
        expect(radios[0].semantics.checked).toBe(false);

        screen.fire.press(checks[2]);
        expect(m.signals["tags"].value).toEqual(["a", "c"]);
        expect(checks[2].semantics.checked).toBe(true);
        screen.fire.press(checks[0]);
        expect(m.signals["tags"].value).toEqual(["c"]);
        expect(checks[0].semantics.checked).toBe(false);
    });

    it("checks → invalid semántico + mensaje del primer fallo", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "f", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "f",
                components: [
                    { id: "root", component: "Column", children: ["email"] },
                    {
                        id: "email", component: "TextField",
                        label: "Correo", value: { path: "/form/email" },
                        checks: [
                            {
                                call: "required",
                                args: { value: { path: "/form/email" } },
                                message: "Obligatorio",
                            },
                            {
                                call: "email",
                                args: { value: { path: "/form/email" } },
                                message: "Email inválido",
                            },
                        ],
                    },
                ],
            },
        });
        const env = r.envelope("f")!;
        expect(JSON.stringify(env.doc).includes("no soportado")).toBe(false);
        const m = mountEnvelope(env, { warn: () => { } });
        const screen = renderTestScreen(m);
        const input = screen.find((n) => n.type === "text-input")!;
        const requiredMsg = screen.findAll((n) =>
            n.type === "text" && n.text === "Obligatorio")[0];
        const emailMsg = screen.findAll((n) =>
            n.type === "text" && n.text === "Email inválido")[0];
        // `when` anidado: la visibilidad efectiva incluye ancestros.
        const visible = (n: typeof requiredMsg): boolean => {
            let cur: typeof n | null = n;
            while (cur) {
                if (cur.style.display === "none") return false;
                cur = cur.parent;
            }
            return true;
        };
        expect(input.semantics.invalid).toBe(true);
        expect(visible(requiredMsg)).toBe(true);
        expect(visible(emailMsg)).toBe(false);

        m.signals["form.email"].value = "ada@example.com";
        expect(input.semantics.invalid).toBe(false);
        expect(visible(requiredMsg)).toBe(false);
        expect(visible(emailMsg)).toBe(false);

        m.signals["form.email"].value = "no-es-email";
        expect(input.semantics.invalid).toBe(true);
        expect(visible(requiredMsg)).toBe(false);
        expect(visible(emailMsg)).toBe(true);
    });

    it("funciones de formato usan formatters inyectados", () => {
        const fmt = {
            number: (v: number, o: { decimals?: number }) =>
                `N${v.toFixed(o.decimals ?? 0)}`,
            currency: (v: number, o: { currency: string }) =>
                `${o.currency} ${v.toFixed(2)}`,
            date: () => "15/01/2026",
            plural: (n: number, forms: Record<string, string>) =>
                n === 1 ? forms.one : forms.other,
        };
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "fmt", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "fmt",
                components: [
                    {
                        id: "root", component: "Column",
                        children: ["n", "c", "d", "p"],
                    },
                    {
                        id: "n", component: "Text",
                        text: {
                            call: "formatNumber",
                            args: { value: { path: "/n" }, decimals: 2 },
                        },
                    },
                    {
                        id: "c", component: "Text",
                        text: {
                            call: "formatCurrency",
                            args: {
                                value: { path: "/n" },
                                currency: "EUR",
                            },
                        },
                    },
                    {
                        id: "d", component: "Text",
                        text: {
                            call: "formatDate",
                            args: {
                                value: { path: "/day" },
                                format: "dd/MM/yyyy",
                            },
                        },
                    },
                    {
                        id: "p", component: "Text",
                        text: {
                            call: "pluralize",
                            args: {
                                value: { path: "/count" },
                                one: "un elemento",
                                other: "elementos",
                            },
                        },
                    },
                ],
            },
        });
        r.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "fmt", path: "/",
                value: {
                    n: 12.345, day: Date.UTC(2026, 0, 15),
                    count: 1,
                },
            },
        });
        const env = r.envelope("fmt")!;
        expect(r.envelopeDiagnostics("fmt").some((d) =>
            d.rule === "sdui.a2ui.func")).toBe(false);
        const m = mountEnvelope(env, { warn: () => { }, format: fmt });
        const screen = renderTestScreen(m);
        const text = screen.text(screen.root);
        expect(text).toContain("N12.35");
        expect(text).toContain("EUR 12.35");
        expect(text).toContain("15/01/2026");
        expect(text).toContain("un elemento");

        m.signals["n"].value = 3.5;
        m.signals["count"].value = 2;
        expect(screen.text(screen.root)).toContain("N3.50");
        expect(screen.text(screen.root)).toContain("elementos");
    });

    it("Icon: glifo estático y switch dinámico", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "i", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "i",
                components: [
                    { id: "root", component: "Row", children: ["s", "d"] },
                    { id: "s", component: "Icon", name: "search" },
                    { id: "d", component: "Icon", name: { path: "/icon" } },
                ],
            },
        });
        r.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "i", path: "/icon", value: "home" },
        });
        const env = r.envelope("i")!;
        const root = env.doc!.root as Record<string, unknown>;
        const children = root.children as Array<Record<string, unknown>>;
        expect(children[0].text).toBe("🔍");
        expect(children[0].props).toMatchObject({ role: "img", label: "search" });
        expect(children[1].switch).toEqual({ ref: "icon" });
        expect((children[1].cases as Record<string, unknown>).home)
            .toBeTruthy();
        expect(JSON.stringify(env.doc).includes("no soportado")).toBe(false);
    });
it("ADR-0225 — tokens de diseño: Button filled, TextField boxed, acento en Slider/CheckBox", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "t", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "t",
                components: [
                    { id: "root", component: "Column", children: ["btn", "fld", "sld", "chk"] },
                    { id: "btn", component: "Button", child: "bl" },
                    { id: "bl", component: "Text", text: "Guardar" },
                    { id: "fld", component: "TextField", label: "Meta", value: { path: "/goal" } },
                    { id: "sld", component: "Slider", label: "Vasos", value: { path: "/n" } },
                    { id: "chk", component: "CheckBox", label: "Rec", value: { path: "/on" } },
                ],
            },
        });
        const env = r.envelope("t")!;
        const root = env.doc!.root as Record<string, unknown>;
        const kids = root.children as Array<Record<string, unknown>>;

        const btn = kids[0];
        expect(btn.type).toBe("button");
        expect(btn.style).toMatchObject({
            backgroundColor: "#2563EB", borderRadius: 999,
        });
        // label blanco propagado (Android no hereda color entre Views)
        const bl = (btn.children as Array<Record<string, unknown>>)[0];
        expect(bl.type).toBe("text");
        expect(bl.style).toMatchObject({ color: "#FFFFFF", fontWeight: "500" });

        const fld = kids[1];
        expect(fld.type).toBe("text-input");
        expect(fld.style).toMatchObject({
            borderWidth: 1, borderColor: "#64748B", borderRadius: 8,
            backgroundColor: "#FFFFFF", paddingInline: 12, paddingBlock: 8, minHeight: 44,
        });

        const sld = kids[2];
        expect(sld.type).toBe("slider");
        expect(sld.style).toMatchObject({ accentColor: "#2563EB", minHeight: 44 });

        // CheckBox: row con switch interno tintado
        const chk = kids[3];
        expect(chk.type).toBe("row");
        const sw = (chk.children as Array<Record<string, unknown>>)[0];
        expect(sw.type).toBe("switch");
        expect(sw.style).toMatchObject({ accentColor: "#2563EB" });
    });
});


describe("A2UI theme — textos de componentes compuestos heredan textColor", () => {
    it("ChoicePicker/Tabs tiñen los textos internos con theme.textColor (tema oscuro)", () => {
        const r = createA2uiRenderer();
        r.apply({
            version: "v0.9",
            createSurface: {
                surfaceId: "t", catalogId: CAT,
                theme: { primaryColor: "#22C55E", textColor: "#F8FAFC" },
            } as never,
        });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "t",
                components: [
                    { id: "root", component: "Column", children: ["cp"] },
                    {
                        id: "cp", component: "ChoicePicker", label: "Eq",
                        displayStyle: "chips",
                        options: [
                            { label: "Mancuernas", value: "db" },
                            { label: "Barra", value: "bb" },
                        ],
                        value: { path: "/eq" }, variant: "multipleSelection",
                    },
                ],
            },
        });
        const env = r.envelope("t")!;
        const root = env.doc!.root as Record<string, unknown>;
        const col = (root.children as Array<Record<string, unknown>>)[0];
        // column contenedor → row de chips (o column) con botones de opción
        const findOptTexts = (n: Record<string, unknown>): Array<Record<string, unknown>> => {
            const out: Array<Record<string, unknown>> = [];
            const walk = (x: Record<string, unknown>) => {
                if (x.type === "text") out.push(x);
                for (const ch of (x.children as Array<Record<string, unknown>>) ?? []) walk(ch);
            };
            walk(n);
            return out;
        };
        const texts = findOptTexts(col).filter((t) =>
            typeof t.text === "string" && ["Mancuernas", "Barra"].includes(t.text as string));
        expect(texts.length).toBe(2);
        for (const t of texts) {
            expect((t.style as Record<string, unknown>).color).toBe("#F8FAFC");
        }
    });
});

describe("A2UI bindings — null coalesce en campos de texto", () => {
    it("TextField: value coalesce null→\"\"; Slider conserva ref directo", () => {
        const r = createA2uiRenderer();
        r.apply({ version: "v0.9", createSurface: { surfaceId: "t", catalogId: CAT } });
        r.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "t",
                components: [
                    { id: "root", component: "Column", children: ["fld", "sld"] },
                    { id: "fld", component: "TextField", label: "Notas", value: { path: "/notas" } },
                    { id: "sld", component: "Slider", label: "N", value: { path: "/n" } },
                ],
            },
        });
        const env = r.envelope("t")!;
        const kids = (env.doc!.root as Record<string, unknown>)
            .children as Array<Record<string, unknown>>;
        const fldVal = (kids[0].props as Record<string, unknown>).value as never;
        const sig = { ref: "notas" };
        expect(fldVal).toEqual({
            expr: { if: [{ neq: [sig, null] }, sig, { lit: "" }] },
        });
        // slider: ref directo, sin coalesce (progress numérico)
        const sldVal = (kids[1].props as Record<string, unknown>).value as never;
        expect(sldVal).toEqual({ expr: { ref: "n" } });
    });
});
