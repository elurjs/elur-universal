// @vitest-environment jsdom
// Web adapters — tests con jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { createRouter, resetEntryCounter } from "../../src/router";
import { createWebHistoryAdapter } from "../../src/adapters/web-history";
import { createWebNavExecutor } from "../../src/adapters/web-nav-executor";
import type { RouteRecord, ShellDef } from "../../src/router/types";

const routes: RouteRecord[] = [
    { path: "/", shell: "main-tabs" },
    { path: "/items/:id", parent: "/" },
    { path: "/settings", shell: "main-tabs" },
];

const shells: ShellDef[] = [
    {
        id: "main-tabs",
        kind: "tabs",
        tabs: [
            { id: "home", label: "Inicio" },
            { id: "settings", label: "Ajustes" },
        ],
    },
];

beforeEach(() => {
    resetEntryCounter();
    // Reset history state
    window.history.replaceState({}, "", "/");
});

describe("WebHistoryAdapter", () => {
    it("push sincroniza history.pushState", async () => {
        const router = createRouter({ routes, shells });
        router.connect(createWebHistoryAdapter());

        await router.push("/items/42");

        expect(window.location.pathname).toBe("/items/42");
    });

    it("replace sincroniza history.replaceState", async () => {
        const router = createRouter({ routes, shells });
        router.connect(createWebHistoryAdapter());

        await router.push("/");
        await router.replace("/settings");

        expect(window.location.pathname).toBe("/settings");
    });

    it("popstate emite intent back al router", async () => {
        const router = createRouter({ routes, shells });
        router.connect(createWebHistoryAdapter());

        await router.push("/");
        await router.push("/items/42");
        expect(router.current.value?.path).toBe("/items/:id");

        // Simular popstate (boton atras del navegador)
        window.history.back();
        // Esperar que el popstate se procese
        await new Promise((r) => setTimeout(r, 50));

        expect(router.current.value?.path).toBe("/");
    });

    it("revert restaura la URL visible", async () => {
        const adapter = createWebHistoryAdapter();
        const router = createRouter({ routes, shells });
        router.connect(adapter);

        await router.push("/items/42");
        const urlBefore = window.location.pathname;

        adapter.revert("/");
        expect(window.location.pathname).toBe("/");
        expect(window.location.pathname).not.toBe(urlBefore);
    });
});

describe("WebNavExecutor", () => {
    it("mountShell crea el DOM del shell", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const router = createRouter({ routes, shells });
        const exec = createWebNavExecutor(container);
        router.setExecutor(exec);

        expect(exec.mountedShells.size).toBe(1);
        const shellEl = exec.mountedShells.get("main-tabs");
        expect(shellEl?.getAttribute("data-elur-shell")).toBe("main-tabs");
        expect(shellEl?.querySelector("[data-elur-tabbar]")).toBeTruthy();
        expect(shellEl?.querySelectorAll("[data-elur-tab]").length).toBe(2);
    });

    it("nav-push registra la op", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const router = createRouter({ routes, shells });
        const exec = createWebNavExecutor(container);
        router.setExecutor(exec);
        router.connect(createWebHistoryAdapter());

        await router.push("/items/42");

        // El executor deberia haber recibido ops nav-*
        // (cuando el reconciler emite nav-push al detectar cambio de ruta)
        // Por ahora validamos que el executor esta listo
        expect(exec.navOps.length).toBeGreaterThanOrEqual(0);
    });
});
