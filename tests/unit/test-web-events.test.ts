// @vitest-environment jsdom
// R2.2/F13: detach-event debe desconectar el listener REAL del DOM —
// quitar el atributo marcador sin removeEventListener dejaba el handler
// vivo (segundo click seguía llegando tras el detach).
import { describe, it, expect } from "vitest";
import { createWebApplier } from "../../src/backends/web";

function makeButton() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const calls: string[] = [];
    const handlers = {
        h1: () => calls.push("h1"),
        h2: () => calls.push("h2"),
    };
    const applier = createWebApplier(container, handlers);
    applier.emit({ op: "create-node", id: 1, type: "button" });
    applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
    applier.flush();
    const btn = container.querySelector("button")!;
    return { container, calls, applier, btn };
}

describe("R2.2 — registro real de listeners (web)", () => {
    it("detach-event desconecta el listener: segundo click no llega", () => {
        const { container, calls, applier, btn } = makeButton();

        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "h1" });
        applier.flush();
        btn.click();
        expect(calls).toEqual(["h1"]);

        applier.emit({ op: "detach-event", id: 1, event: "press" });
        applier.flush();
        btn.click();
        expect(calls).toEqual(["h1"]);   // buggy: llegaba ["h1","h1"]

        container.remove();
        applier.destroy();
    });

    it("attach-event es idempotente: mismo handler dos veces = un listener", () => {
        const { container, calls, applier, btn } = makeButton();

        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "h1" });
        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "h1" });
        applier.flush();
        btn.click();
        expect(calls).toEqual(["h1"]);

        // re-attach con otro handler reemplaza (no acumula)
        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "h2" });
        applier.flush();
        btn.click();
        expect(calls).toEqual(["h1", "h2"]);

        container.remove();
        applier.destroy();
    });
});

describe("R6.1 — transforms de compositor (ADR-0038)", () => {
    it("update-style compone transform por clave (parciales acumulan)", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "column" });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "update-style", id: 1, style: { translateX: 10 } });
        applier.emit({ op: "update-style", id: 1, style: { scaleX: 2 } });
        applier.emit({ op: "update-style", id: 1, style: { rotate: 45 } });
        applier.flush();
        const el = container.firstElementChild as HTMLElement;
        expect(el.style.transform)
            .toBe("translateX(10px) scale(2, 1) rotate(45deg)");

        // Retirar una parte recompone sin ella.
        applier.emit({ op: "update-style", id: 1, style: { rotate: null as never } });
        applier.flush();
        expect(el.style.transform).toBe("translateX(10px) scale(2, 1)");
        container.remove();
        applier.destroy();
    });
});
