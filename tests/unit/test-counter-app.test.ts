// @vitest-environment jsdom
// Tracer bullet M0.6 — end-to-end: ui`` → IR → reconciler → ops → web backend
// El mismo source que corre en Android (QuickJS) se verifica aquí en jsdom.
import { describe, it, expect } from "vitest";
import { renderIR } from "../../src/backends/web";
import { createCounterApp } from "../../examples/counter/app";

describe("counter app (tracer bullet)", () => {
    it("renderiza y el botón incrementa el contador", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const app = createCounterApp();

        renderIR({
            container,
            ir: app.document,
            signals: app.signals,
            handlers: app.handlers as Record<string, (e: Event) => void>,
        });

        // Estado inicial: "Contador: 0" — `as="h1"` materializa tag semántico
        const title = container.querySelector("h1");
        expect(title?.textContent).toContain("0");

        // Press el botón → handler → signal++ → update-text en el DOM
        const btn = container.querySelector("button");
        expect(btn).toBeTruthy();
        btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

        // el batcher flushea en rAF — esperar un frame
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        expect(title?.textContent).toContain("1");

        btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        expect(title?.textContent).toContain("2");

        container.remove();
    });
});
