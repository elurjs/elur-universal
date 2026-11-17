// @vitest-environment jsdom
// ADR-0204 — `load`/`error` de imagen y `fallbackSrc` en web.
//
// El fallback corre en captura: un error primario que el fallback va a
// recuperar no llega a la app. `error` solo se despacha si no hay
// fallback o si el fallback también falló (data.fallback=true).

import { describe, it, expect } from "vitest";
import { createWebApplier } from "../../src/backends/web";
import type { EventEnvelope } from "../../src/events";

function setup(props: Record<string, unknown>) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const calls: EventEnvelope[] = [];
    const applier = createWebApplier(container, {
        onLoad: (e) => calls.push(e as EventEnvelope),
        onError: (e) => calls.push(e as EventEnvelope),
    });
    applier.emit({ op: "create-node", id: 1, type: "image" });
    applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
    applier.emit({ op: "update-props", id: 1, changedProps: props });
    applier.emit({ op: "attach-event", id: 1, event: "load", handler: "onLoad" });
    applier.emit({ op: "attach-event", id: 1, event: "error", handler: "onError" });
    applier.flush();
    const img = container.querySelector("img") as HTMLImageElement;
    return { container, applier, calls, img };
}

function fail(img: HTMLImageElement): void {
    img.dispatchEvent(new Event("error"));
}

function load(img: HTMLImageElement, width: number, height: number): void {
    Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
    img.dispatchEvent(new Event("load"));
}

describe("imagen load/error + fallbackSrc (ADR-0204)", () => {
    it("load despacha {width,height,y fallback}", () => {
        const { container, applier, calls, img } = setup({
            src: "broken.png",
            fallbackSrc: "fallback.png",
        });
        fail(img);
        expect(calls).toEqual([]);          // el fallback aún puede recuperar
        expect(img.getAttribute("src")).toBe("fallback.png");

        load(img, 12, 8);
        expect(calls).toHaveLength(1);
        expect(calls[0].event).toBe("load");
        expect(calls[0].origin).toBe("user");
        expect(calls[0].data).toEqual({
            width: 12, height: 8, fallback: true,
        });

        container.remove();
        applier.destroy();
    });

    it("error solo se despacha cuando el fallback también falla", () => {
        const { container, applier, calls, img } = setup({
            src: "broken.png",
            fallbackSrc: "fallback.png",
        });
        fail(img);
        fail(img);
        expect(calls).toHaveLength(1);
        expect(calls[0].event).toBe("error");
        expect(calls[0].data).toEqual({
            message: "image load failed", fallback: true,
        });

        container.remove();
        applier.destroy();
    });

    it("sin fallback, el primer error llega a la app", () => {
        const { container, applier, calls, img } = setup({ src: "broken.png" });
        fail(img);
        expect(calls).toHaveLength(1);
        expect(calls[0].event).toBe("error");
        expect(calls[0].data).toEqual({ message: "image load failed" });

        container.remove();
        applier.destroy();
    });

    it("retirar src limpia el atributo sin pedir la URL del documento", () => {
        const { container, applier, calls, img } = setup({ src: "one.png" });
        applier.emit({
            op: "update-props", id: 1, changedProps: { src: null },
        });
        applier.flush();
        expect(img.hasAttribute("src")).toBe(false);
        expect(calls).toEqual([]);

        container.remove();
        applier.destroy();
    });

    it("un src nuevo re-arma el fallback usado", () => {
        const { container, applier, calls, img } = setup({
            src: "one.png",
            fallbackSrc: "fallback.png",
        });
        fail(img);
        expect(img.getAttribute("src")).toBe("fallback.png");
        load(img, 1, 1);

        applier.emit({
            op: "update-props", id: 1, changedProps: { src: "two.png" },
        });
        applier.flush();
        expect(img.getAttribute("src")).toBe("two.png");
        fail(img);
        expect(img.getAttribute("src")).toBe("fallback.png");
        expect(calls.filter((c) => c.event === "load")).toHaveLength(1);

        container.remove();
        applier.destroy();
    });
});
