// @vitest-environment jsdom
// Text-input completo (ADR-0021): keyboard → type+inputmode,
// autocomplete/enterkey/maxlength attrs, selection write-only,
// evento select → handler con el DOM event (lee selectionStart/End).

import { describe, it, expect } from "vitest";
import { renderIR } from "../../src/backends/web";
import { ui } from "../../src/ir/ui";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createIdMap, toId, type DisplayOp } from "../../src/transport/format";

function render(app: ReturnType<typeof ui>) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    renderIR({ container, ir: app.document, signals: app.signals, handlers: app.handlers });
    return container;
}

describe("text-input props (ADR-0021)", () => {
    it("keyboard=email → type=email + inputmode", () => {
        const c = render(ui`<text-input keyboard="email"/>`);
        const i = c.querySelector("input")!;
        expect(i.type).toBe("email");
        expect(i.getAttribute("inputmode")).toBe("email");
        c.remove();
    });

    it("keyboard=decimal → type=text + inputmode=decimal", () => {
        const c = render(ui`<text-input keyboard="decimal"/>`);
        const i = c.querySelector("input")!;
        expect(i.type).toBe("text");
        expect(i.getAttribute("inputmode")).toBe("decimal");
        c.remove();
    });

    it("keyboard=password → type=password", () => {
        const c = render(ui`<text-input keyboard="password"/>`);
        expect(c.querySelector("input")!.type).toBe("password");
        c.remove();
    });

    it("autocomplete + enterkey + maxlength → attrs DOM", () => {
        const c = render(ui`<text-input autocomplete="email" enterkey="done" maxlength=${20}/>`);
        const i = c.querySelector("input")!;
        expect(i.getAttribute("autocomplete")).toBe("email");
        expect(i.getAttribute("enterkeyhint")).toBe("done");
        expect(i.maxLength).toBe(20);
        c.remove();
    });

    it("selection prop → setSelectionRange (write-only)", () => {
        const c = render(ui`<text-input value="abcdef" selection=${{ start: 2, end: 5 }}/>`);
        const i = c.querySelector("input")!;
        expect(i.selectionStart).toBe(2);
        expect(i.selectionEnd).toBe(5);
        c.remove();
    });

    it("evento select → handler invocado al cambiar selección", () => {
        // ADR-0047: el handler recibe el envelope — data {start,end}.
        let got: { s?: number; e?: number } = {};
        const app = ui`<text-input value="hola mundo" @select=${(e: any) => {
            got = { s: e?.data?.start, e: e?.data?.end };
        }}/>`;
        const c = render(app);
        const i = c.querySelector("input")!;
        i.setSelectionRange(1, 4);
        i.dispatchEvent(new Event("select"));
        expect(got).toEqual({ s: 1, e: 4 });
        c.remove();
    });

    it("SSR: keyboard/autocomplete/enterkey serializan como attrs", () => {
        const app = ui`<column><text-input keyboard="decimal" autocomplete="off" enterkey="next" maxlength=${8}/></column>`;
        const ops: DisplayOp[] = [];
        const idMap = createIdMap();
        const rec = createReconciler({
            ir: app.document, signals: app.signals,
            emit: (op) => ops.push(op), idMap, idPrefix: "t:", handlers: {},
        });
        const applicator = createHtmlApplicator();
        for (const op of ops) applicator.apply(op);
        rec.dispose();
        const html = applicator.serialize(1);
        expect(html).toContain('type="text"');
        expect(html).toContain('inputmode="decimal"');
        expect(html).toContain('autocomplete="off"');
        expect(html).toContain('enterkeyhint="next"');
        expect(html).toContain('maxlength="8"');
    });
});
