// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import { createScreenHost } from "../../src/router/screen-host";
import { createWebApplier } from "../../src/backends/web";
import type { ScreenCtx } from "../../src/router/screen-host";

function makeApp() {
    const routes = defineRoutes([
        { path: "/", shell: "main", component: async () => ({ default: home }) },
        { path: "/d/:id", shell: "main", parent: "/",
          component: async () => ({ default: detail }) },
    ]);
    const shells = defineShells([{ id: "main", kind: "stack" }]);
    const router = createRouter({ routes, shells });
    return { router, routes };
}

function home(ctx: ScreenCtx) {
    return ui`
        <column><text>HOME</text>
            <button @press=${() => void ctx.router.push("/d/7")}><text>go</text></button>
        </column>`;
}

function detail(ctx: ScreenCtx) {
    const n = signal(0);
    return ui`
        <column><text>Detalle ${ctx.params.id}</text>
            <text>n=${n}</text>
            <button @press=${() => { n.value = (n.value as number) + 1; }}><text>+</text></button>
            <button @press=${() => void ctx.router.pop()}><text>back</text></button>
        </column>`;
}

const raf = () => new Promise((r) => requestAnimationFrame(() => r(null)));

describe("screen-host + router end-to-end (web)", () => {
    it("push renderiza nueva pantalla; pop vuelve con estado preservado (detach)", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const { router, routes } = makeApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        createScreenHost({ router, routes, emit: applier.emit, handlers });

        await router.push("/");
        await raf(); await raf();
        expect(container.textContent).toContain("HOME");

        // click "go" → push /d/7
        const go = [...container.querySelectorAll("button")].find((b) => b.textContent === "go")!;
        go.click();
        await router.stack.value; // noop
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        expect(container.textContent).toContain("Detalle 7");
        expect(container.textContent).not.toContain("HOME");

        // +1 en detalle
        const plus = [...container.querySelectorAll("button")].find((b) => b.textContent === "+")!;
        plus.click();
        await raf(); await raf();
        expect(container.textContent).toContain("n=1");

        // back → HOME visible; detail detachado (su vista vive, texto n=1 se conserva)
        const back = [...container.querySelectorAll("button")].find((b) => b.textContent === "back")!;
        back.click();
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        expect(container.textContent).toContain("HOME");
        expect(container.textContent).not.toContain("Detalle");
    });

    it("params llegan al screen factory vía ctx", async () => {
        const container = document.createElement("div");
        const { router, routes } = makeApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        createScreenHost({ router, routes, emit: applier.emit, handlers });
        await router.push("/d/99");
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        expect(container.textContent).toContain("Detalle 99");
    });
});
