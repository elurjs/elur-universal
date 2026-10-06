// ADR-0133 — href sin @press: el ScreenHost instala el navegador de
// enlaces; internas → router.push, externas → openUrl del host (en web
// el <a> navega solo y no llega aquí).
import { describe, it, expect, vi } from "vitest";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import { createScreenHost } from "../../src/router/screen-host";
import type { DisplayOp } from "../../src/transport/format";

function makeApp(openUrl: (u: string) => void) {
    const routes = defineRoutes([
        {
            path: "/",
            component: async () => ({ default: () => ui`<text>home</text>` }),
        },
        {
            path: "/detalle",
            component: async () => ({ default: () => ui`<text>d</text>` }),
        },
    ]);
    const router = createRouter({ routes });
    const host = createScreenHost({
        router, routes, emit: (_op: DisplayOp) => { },
        handlers: {}, openUrl,
    });
    return { router, host };
}

describe("ADR-0133 — navegación por href", () => {
    it("href interno → router.push (current cambia)", async () => {
        const openUrl = vi.fn();
        const { router } = makeApp(openUrl);
        const res = ui`<text href="/detalle">ir</text>`;
        res.handlers[res.document.root.events!.press.handler]!({});
        await vi.waitFor(() => expect(router.current.value?.path).toBe("/detalle"));
        expect(openUrl).not.toHaveBeenCalled();
    });

    it("href externo → openUrl del host, no router", async () => {
        const openUrl = vi.fn();
        const { router } = makeApp(openUrl);
        const res = ui`<text href="https://example.com/x">web</text>`;
        res.handlers[res.document.root.events!.press.handler]!({});
        expect(openUrl).toHaveBeenCalledWith("https://example.com/x");
        expect(router.current.value).toBeNull();
    });

    it("href con query relativa (?a=1) → router.push", async () => {
        const openUrl = vi.fn();
        const { router } = makeApp(openUrl);
        const res = ui`<text href="?tab=2">q</text>`;
        res.handlers[res.document.root.events!.press.handler]!({});
        await vi.waitFor(() => expect(router.current.value).not.toBeNull());
        expect(router.current.value?.query.tab).toBe("2");
        expect(openUrl).not.toHaveBeenCalled();
    });
});
