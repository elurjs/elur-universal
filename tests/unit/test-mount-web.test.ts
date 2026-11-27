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

    it("ADR-0111: un refresh restaura el stack completo desde sessionStorage", async () => {
        // Mount 1 en / → push /search: el effect de persistencia
        // escribe {stack:[/,/search?q=x]} en sessionStorage (sync —
        // el bridge web despacha onCommand en el mismo stack).
        window.history.replaceState({}, "", "/");
        sessionStorage.clear();
        const app1 = routedApp();
        const c1 = document.createElement("div");
        const h1 = await mountWebApp(defineApp(app1), c1);
        await h1.screenHost!.settled();
        await app1.router.push("/search?q=x");
        await h1.screenHost!.settled();
        h1.dispose();
        // Refresh: location ya es el top persistido → restore gate
        // reconstruye el stack completo en vez de push fresco.
        window.history.replaceState({}, "", "/search?q=x");
        const app2 = routedApp();
        const c2 = document.createElement("div");
        const h2 = await mountWebApp(defineApp(app2), c2);
        const stack = app2.router.stack.value;
        expect(stack.length).toBe(2);
        expect(stack[0].match.url).toBe("/");
        expect(stack[1].match.url).toBe("/search?q=x");
        h2.dispose();
    });

    it("ADR-0111: mount en otra URL ignora el snapshot (no es refresh)", async () => {
        window.history.replaceState({}, "", "/");
        sessionStorage.clear();
        const app1 = routedApp();
        const h1 = await mountWebApp(defineApp(app1), document.createElement("div"));
        await h1.screenHost!.settled();
        await app1.router.push("/search?q=x");
        h1.dispose();
        // Segundo mount en / con el snapshot apuntando a /search —
        // no es una recreación: push fresco sobre la URL viva.
        const app2 = routedApp();
        const h2 = await mountWebApp(defineApp(app2), document.createElement("div"),
            { initialUrl: "/" });
        expect(app2.router.stack.value.length).toBe(1);
        expect(app2.router.stack.value[0].match.url).toBe("/");
        h2.dispose();
        sessionStorage.clear();
        window.history.replaceState({}, "", "/");
    });

});

describe("scroll-view web — contenedor columna (paridad Yoga)", () => {
    it("create-node aplica display:flex + flexDirection:column al scroll-view", async () => {
        const container = document.createElement("div");
        const h = await mountWebApp(
            defineApp(ui`<scroll-view><text>contenido</text></scroll-view>`),
            container);
        const sv = container.querySelector("[data-elur-scroll]") as HTMLElement;
        expect(sv).not.toBeNull();
        expect(sv.style.display).toBe("flex");
        expect(sv.style.flexDirection).toBe("column");
        expect(sv.style.overflow).toBe("auto");
        h.dispose();
    });
});
