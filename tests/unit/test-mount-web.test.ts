// @vitest-environment jsdom
// U16 — mountWebApp (ADR-0070): composition root web. Cubre los fixes
// del entry manual: la URL inicial conserva el query y la
// restauración de scroll espera a host.settled().
import { describe, it, expect } from "vitest";
import { mountWebApp } from "../../src/app/web";
import { defineApp } from "../../src/app/types";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";

function routedApp() {
    const routes = defineRoutes([
        {
            path: "/", component: async () => ({
                default: () => ui`<column><text>home</text></column>`
            })
        },
        {
            path: "/search", component: async () => ({
                default: (ctx: { query: Record<string, string> }) =>
                    ui`<text>q=${ctx.query.q ?? ""}</text>`
            })
        },
    ]);
    return {
        router: createRouter({ routes }), routes,
        handlers: {} as Record<string, (e?: unknown) => void>
    };
}

describe("U16 — mountWebApp", () => {
    it("documento: renderIR directo, sin ScreenHost", async () => {
        const container = document.createElement("div");
        const h = await mountWebApp(
            defineApp(ui`<column><text>hola</text></column>`), container);
        expect(h.screenHost).toBeNull();
        expect(container.textContent).toContain("hola");
    });

    it("routed: la URL inicial conserva path + query", async () => {
        window.history.replaceState({}, "", "/search?q=elur");
        const container = document.createElement("div");
        document.body.appendChild(container);
        const h = await mountWebApp(defineApp(routedApp()), container);
        expect(h.screenHost).not.toBeNull();
        const top = h.screenHost!.topEntry;
        expect(top?.match.url).toBe("/search?q=elur");
        expect(top?.match.query.q).toBe("elur");
        await h.screenHost!.settled();
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        expect(container.textContent).toContain("q=elur");
        h.dispose();
        window.history.replaceState({}, "", "/");
    });

    it("routed: respeta services.initialUrl sobre location", async () => {
        window.history.replaceState({}, "", "/search?q=ignorado");
        const container = document.createElement("div");
        const h = await mountWebApp(defineApp(routedApp()), container,
            { initialUrl: "/" });
        expect(h.screenHost!.topEntry?.match.url).toBe("/");
        h.dispose();
    });
});
