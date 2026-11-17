// ADR-0202 — NodeRef.measureInWindow: el backend web instala un
// resolver id→elemento; el ref expone current/measureInWindow sin que
// el reconciler (DOM-free) conozca el DOM.

// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { createNodeRef, ui } from "../../src";
import { renderIR } from "../../src/backends/web";

describe("NodeRef (ADR-0202)", () => {
    it("current y measureInWindow usan el elemento real del backend", async () => {
        const ref = createNodeRef<HTMLElement>();
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column><text ref=${ref}>Hola</text></column>
        `;
        const app = renderIR({ container, ir: doc, signals, handlers });
        const span = container.querySelector("span") as HTMLElement;
        expect(span).toBeTruthy();
        expect(ref.current.value).toBe(span);

        span.getBoundingClientRect = (() => ({
            left: 10, top: 20, width: 30, height: 40,
            right: 40, bottom: 60, x: 10, y: 20,
            toJSON: () => ({}),
        })) as () => DOMRect;

        await expect(ref.measureInWindow()).resolves.toEqual({
            x: 10, y: 20, width: 30, height: 40,
        });

        app.unmount();
        expect(ref.current.value).toBeNull();
        await expect(ref.measureInWindow()).resolves.toEqual({
            x: 0, y: 0, width: 0, height: 0,
        });
    });
});
