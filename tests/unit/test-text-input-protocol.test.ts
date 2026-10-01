// @vitest-environment jsdom
// ADR-0109 — protocolo composition-safe de text input.
// La máquina de estados es DOM-free (mismo archivo corre en el lane
// parity qjs); la parte jsdom certifica el deferral en el backend web.

import { describe, it, expect } from "vitest";
import { createTextInputProtocol } from "../../src/backends/textInputProtocol";
import { renderIR } from "../../src/backends/web";
import { ui } from "../../src/ir/ui";

describe("textInputProtocol — máquina de estados", () => {
    it("start→update→end; escritura diferida se aplica al end", () => {
        const p = createTextInputProtocol();
        expect(p.isComposing()).toBe(false);
        p.onPhase("start", "k");
        expect(p.isComposing()).toBe(true);
        expect(p.provisional()).toBe("k");
        // Program write durante composición → defer
        expect(p.onProgramWrite("reemplazo")).toBe("defer");
        p.onPhase("update", "ka");
        expect(p.provisional()).toBe("ka");
        // Última gana
        expect(p.onProgramWrite("final")).toBe("defer");
        const applied = p.onPhase("end", "かな");
        expect(applied).toBe("final"); // el último write diferido
        expect(p.isComposing()).toBe(false);
        expect(p.pending()).toBeUndefined();
    });

    it("write fuera de composición aplica directo", () => {
        const p = createTextInputProtocol();
        expect(p.onProgramWrite("x")).toBe("apply");
        expect(p.pending()).toBeUndefined();
    });

    it("input con composing=false drena pendiente (host sin evento dedicado)", () => {
        const p = createTextInputProtocol();
        p.onPhase("start", "a");
        p.onProgramWrite("v2");
        // El host no manda composition — input con flag false = commit
        expect(p.onInputFlag(false, "a")).toBe("v2");
        expect(p.isComposing()).toBe(false);
    });

    it("reset limpia estado", () => {
        const p = createTextInputProtocol();
        p.onPhase("start", "x");
        p.onProgramWrite("y");
        p.reset();
        expect(p.isComposing()).toBe(false);
        expect(p.pending()).toBeUndefined();
    });
});

describe("text input — backend web (ADR-0109)", () => {
    function mountInput() {
        const c = document.createElement("div");
        document.body.appendChild(c);
        const got: Array<{ phase: string; text: string }> = [];
        const app = ui`<text-input @composition=${(e: any) => got.push(e.data)} value=""/>`;
        renderIR({ container: c, ir: app.document, signals: app.signals, handlers: app.handlers });
        return { c, el: c.querySelector("input")!, got };
    }

    it("composition events → envelope {phase,text}", () => {
        const { c, el, got } = mountInput();
        el.dispatchEvent(new Event("compositionstart"));
        const upd = new Event("compositionupdate");
        (upd as any).data = "か";
        el.dispatchEvent(upd);
        el.dispatchEvent(new Event("compositionend"));
        expect(got.map(g => g.phase)).toEqual(["start", "update", "end"]);
        expect(got[1].text).toBe("か");
        c.remove();
    });
});
