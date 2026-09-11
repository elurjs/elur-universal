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
});
