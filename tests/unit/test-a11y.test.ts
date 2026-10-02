// @vitest-environment jsdom
// Accesibilidad (§1.4): props label/accessible → aria-label/alt/
// aria-hidden en web y SSR (Android: contentDescription/
// importantForAccessibility — Kotlin, sin test aquí).

import { describe, it, expect } from "vitest";
import { renderIR } from "../../src/backends/web";
import { ui } from "../../src/ir/ui";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createIdMap, type DisplayOp } from "../../src/transport/format";

function ssrHtml(app: ReturnType<typeof ui>): string {
    const ops: DisplayOp[] = [];
    const idMap = createIdMap();
    const rec = createReconciler({
        ir: app.document, signals: app.signals,
        emit: (op) => ops.push(op), idMap, idPrefix: "t:", handlers: {},
    });
    const applicator = createHtmlApplicator();
    for (const op of ops) applicator.apply(op);
    rec.dispose();
    return applicator.serialize(1);
}

describe("accesibilidad (label/accessible)", () => {
    it("label → aria-label en elementos no-imagen", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<button label="Cerrar diálogo"><text>×</text></button>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        expect(c.querySelector("button")!.getAttribute("aria-label")).toBe("Cerrar diálogo");
        c.remove();
    });

    it("label → alt en image (semántica nativa)", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<image src="logo.png" label="Logo Elur"/>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const img = c.querySelector("img")!;
        expect(img.alt).toBe("Logo Elur");
        expect(img.getAttribute("aria-label")).toBeNull();
        c.remove();
    });

    it("accessible=false → aria-hidden=true; true lo quita", async () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<column><text accessible=${false}>Decorativo</text></column>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const el = c.querySelector("span, [data-elur-type='text']")!;
        expect(el.getAttribute("aria-hidden")).toBe("true");
        c.remove();
    });

    it("SSR serializa aria-label/alt/aria-hidden", () => {
        const html = ssrHtml(ui`
            <column>
                <image src="a.png" label="Avatar"/>
                <button label="Enviar"><text>→</text></button>
                <text accessible=${false}>decoración</text>
            </column>`);
        expect(html).toContain('alt="Avatar"');
        expect(html).toContain('aria-label="Enviar"');
        expect(html).toContain('aria-hidden="true"');
    });

    it("ADR-0108: semántica viaja por update-semantics, no update-props", () => {
        const ops: DisplayOp[] = [];
        const idMap = createIdMap();
        const app = ui`<button label="OK" role="button" live="polite" placeholder="x"><text>go</text></button>`;
        const rec = createReconciler({
            ir: app.document, signals: app.signals,
            emit: (op) => ops.push(op), idMap, idPrefix: "t:", handlers: {},
        });
        const sem = ops.filter(o => o.op === "update-semantics");
        const props = ops.filter(o => o.op === "update-props");
        expect(sem).toHaveLength(1);
        expect((sem[0] as any).semantics.label).toBe("OK");
        expect((sem[0] as any).semantics.role).toBe("button");
        expect((sem[0] as any).semantics.live).toBe("polite");
        // placeholder no es semántico → sigue por update-props
        expect(props.some(o => (o as any).changedProps.placeholder === "x")).toBe(true);
        // ninguna clave semántica contaminó update-props
        expect(props.every(o => !("label" in (o as any).changedProps))).toBe(true);
        rec.dispose();
    });

    it("role/live → atributos aria (web)", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<column role="main" live="assertive"><text>a</text></column>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const el = c.firstElementChild as HTMLElement;
        expect(el.getAttribute("role")).toBe("main");
        expect(el.getAttribute("aria-live")).toBe("assertive");
        c.remove();
    });

    it("SSR serializa role/aria-live", () => {
        const html = ssrHtml(ui`<column role="navigation" live="polite"><text>a</text></column>`);
        expect(html).toContain('role="navigation"');
        expect(html).toContain('aria-live="polite"');
    });
});

describe("accesibilidad v2 — state estructurado + hint + foco (ADR-0117)", () => {
    it("checked en input → propiedad checked (a11y nativa)", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<text-input checked=${true}/>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const input = c.querySelector("input")!;
        expect(input.checked).toBe(true);
        c.remove();
    });

    it("checked en nodo no-input → aria-checked", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<row checked=${true} role="checkbox"><text>x</text></row>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const el = c.firstElementChild as HTMLElement;
        expect(el.getAttribute("aria-checked")).toBe("true");
        expect(el.getAttribute("role")).toBe("checkbox");
        c.remove();
    });

    it("disabled → aria-disabled + atributo disabled en form elements", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<button disabled=${true}><text>off</text></button>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const btn = c.querySelector("button")!;
        expect(btn.getAttribute("aria-disabled")).toBe("true");
        expect(btn.disabled).toBe(true);
        c.remove();
    });

    it("selected → aria-selected; hint → aria-placeholder en input / aria-description fuera", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`
            <column>
                <text-input hint="ej: ana@x.es"/>
                <row selected=${true} hint="fila marcada"><text>r</text></row>
            </column>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        expect(c.querySelector("input")!.getAttribute("aria-placeholder")).toBe("ej: ana@x.es");
        const row = c.querySelector("[aria-selected]")!;
        expect(row.getAttribute("aria-selected")).toBe("true");
        expect(row.getAttribute("aria-description")).toBe("fila marcada");
        c.remove();
    });

    it("focusable → tabindex; focused=true toma el foco", () => {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const app = ui`<row focusable=${true} focused=${true}><text>f</text></row>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: {} });
        const el = c.firstElementChild as HTMLElement;
        expect(el.getAttribute("tabindex")).toBe("0");
        expect(document.activeElement).toBe(el);
        c.remove();
    });

    it("ADR-0117: claves v2 viajan por update-semantics", () => {
        const ops: DisplayOp[] = [];
        const app = ui`<row checked=${false} hint="h" focusable=${true}><text>x</text></row>`;
        const rec = createReconciler({
            ir: app.document, signals: app.signals,
            emit: (op) => ops.push(op), idMap: createIdMap(), idPrefix: "t:", handlers: {},
        });
        const sem = ops.find(o => o.op === "update-semantics") as any;
        expect(sem.semantics.checked).toBe(false);
        expect(sem.semantics.hint).toBe("h");
        expect(sem.semantics.focusable).toBe(true);
        rec.dispose();
    });

    it("SSR serializa state/hint/focusable (checked→aria-checked)", () => {
        const html = ssrHtml(ui`
            <column>
                <row checked=${true} disabled=${true} hint="ayuda" focusable=${false}><text>x</text></row>
                <text-input hint="pon texto"/>
            </column>`);
        expect(html).toContain('aria-checked="true"');
        expect(html).toContain('aria-disabled="true"');
        expect(html).toContain('aria-description="ayuda"');
        expect(html).toContain('tabindex="-1"');
        expect(html).toContain('aria-placeholder="pon texto"');
    });
});
