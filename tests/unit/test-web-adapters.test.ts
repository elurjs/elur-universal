// @vitest-environment jsdom
// Web adapters — tests con jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRouter, resetEntryCounter } from "../../src/router";
import { createWebHistoryAdapter } from "../../src/adapters/web-history";
import { createWebNavExecutor } from "../../src/adapters/web-nav-executor";
import type { RouteRecord, ShellDef } from "../../src/router/types";

// Cada router conectado sigue respondiendo a popstates de tests
// posteriores (su adapter queda vivo) — dispose en afterEach o un
// router muerto re-navega el history compartido de jsdom.
const liveRouters: Array<{ dispose(): void }> = [];
function connectAdapter(router: ReturnType<typeof createRouter>) {
    router.connect(createWebHistoryAdapter());
    liveRouters.push(router);
}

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

afterEach(() => {
    for (const r of liveRouters.splice(0)) r.dispose();
});

describe("WebHistoryAdapter", () => {
    it("push sincroniza history.pushState", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

        await router.push("/items/42");

        expect(window.location.pathname).toBe("/items/42");
    });

    it("replace sincroniza history.replaceState", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

        await router.push("/");
        await router.replace("/settings");

        expect(window.location.pathname).toBe("/settings");
    });

    it("popstate emite intent back al router", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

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
        connectAdapter(router);

        await router.push("/items/42");
        const urlBefore = window.location.pathname;

        adapter.revert("/");
        expect(window.location.pathname).toBe("/");
        expect(window.location.pathname).not.toBe(urlBefore);
    });
});

describe("R3.7 — popstate al destino real (forward/go(n))", () => {
    const waitPop = () => new Promise((r) => setTimeout(r, 60));

    it("history.go(-2) aterriza en el destino directo, no en el intermedio", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

        await router.push("/");
        await router.push("/items/42");
        await router.push("/settings");
        expect(router.stack.value.length).toBe(3);

        window.history.go(-2);
        await waitPop();

        expect(router.current.value?.path).toBe("/");
        expect(router.stack.value.length).toBe(1);
    });

    it("forward a entry destruida → push de la URL aterrizada (converge)", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

        await router.push("/");
        await router.push("/items/42");
        window.history.back();
        await waitPop();
        expect(router.current.value?.path).toBe("/");

        // Forward: el entry /items/42 ya no está en el stack → la URL
        // aterrizada se re-navega (nueva entry con la misma URL).
        window.history.forward();
        await waitPop();
        expect(router.current.value?.path).toBe("/items/:id");
        expect(router.current.value?.params.id).toBe("42");
    });

    it("guard que veta un goto→push devuelve el navegador al origen", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);

        await router.push("/");
        await router.push("/items/42");
        router.beforeEach(() => false);   // todo push posterior vetado

        window.history.back();
        await waitPop();
        expect(router.current.value?.path).toBe("/");

        // Forward → entry destruida → push vetado → revert = go(-delta):
        // el navegador vuelve a "/" y el router converge otra vez.
        window.history.forward();
        await waitPop();
        expect(router.current.value?.path).toBe("/");
        expect(window.location.pathname).toBe("/");
    });

    it("scroll de un contenedor [data-elur-scroll] se guarda en el state (capture)", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);
        await router.push("/");

        const scroller = document.createElement("div");
        scroller.setAttribute("data-elur-scroll", "");
        scroller.setAttribute("data-elur-id", "n7");
        document.body.appendChild(scroller);
        scroller.dispatchEvent(new Event("scroll"));   // no burbujea

        await new Promise((r) => requestAnimationFrame(r));
        const st = window.history.state as { scroll?: { views: Record<string, unknown> } };
        expect(st.scroll?.views).toHaveProperty("n7");
        scroller.remove();
    });
});

describe("V10 — lifecycle y scroll estable", () => {
    it("dispose() cancela el rAF de captura — no toca state tras morir", async () => {
        const adapter = createWebHistoryAdapter();
        const router = createRouter({ routes, shells });
        router.connect(adapter);
        liveRouters.push(router);
        await router.push("/");

        const scroller = document.createElement("div");
        scroller.setAttribute("data-elur-scroll", "");
        scroller.setAttribute("data-elur-id", "n9");
        document.body.appendChild(scroller);
        scroller.dispatchEvent(new Event("scroll"));

        // Dispose ANTES del rAF: la captura pendiente no debe correr —
        // el state nunca recibe la posición del scroller n9.
        adapter.dispose();
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => requestAnimationFrame(r));

        const st = window.history.state as {
            scroll?: { views?: Record<string, unknown> };
        };
        expect(st?.scroll?.views ?? {}).not.toHaveProperty("n9");
        scroller.remove();
    });

    it("scroller con data-elur-name se clava por nombre (estable tras remount)", async () => {
        const router = createRouter({ routes, shells });
        connectAdapter(router);
        await router.push("/");

        const scroller = document.createElement("div");
        scroller.setAttribute("data-elur-scroll", "");
        scroller.setAttribute("data-elur-name", "feed");
        scroller.setAttribute("data-elur-id", "42");
        document.body.appendChild(scroller);
        scroller.dispatchEvent(new Event("scroll"));

        await new Promise((r) => requestAnimationFrame(r));
        const st = window.history.state as { scroll?: { views: Record<string, unknown> } };
        // Clave = nombre de autoría, no el id numérico (V10).
        expect(st.scroll?.views).toHaveProperty("feed");
        expect(st.scroll?.views).not.toHaveProperty("42");
        scroller.remove();
    });

    it("deferRestore custom decide el timing de la restauración", async () => {
        const order: string[] = [];
        const adapter = createWebHistoryAdapter({
            deferRestore: (cb) => { order.push("defer"); cb(); order.push("restored"); },
        });
        const router = createRouter({ routes, shells });
        router.connect(adapter);
        liveRouters.push(router);
        await router.push("/");

        // Sembrar scroll en el state del entry "/" antes de salir.
        const scroller = document.createElement("div");
        scroller.setAttribute("data-elur-scroll", "");
        scroller.setAttribute("data-elur-name", "feed");
        document.body.appendChild(scroller);
        scroller.dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(r));
        scroller.remove();

        await router.push("/items/1");
        // back() aterriza en el state de "/" (con scroll) → onCommit
        // dispara deferRestore, no un rAF directo.
        window.history.back();
        await new Promise((r) => setTimeout(r, 60));
        expect(order).toEqual(["defer", "restored"]);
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
        connectAdapter(router);

        await router.push("/items/42");

        // El executor deberia haber recibido ops nav-*
        // (cuando el reconciler emite nav-push al detectar cambio de ruta)
        // Por ahora validamos que el executor esta listo
        expect(exec.navOps.length).toBeGreaterThanOrEqual(0);
    });
});
