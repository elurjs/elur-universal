// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import { createScreenHost } from "../../src/router/screen-host";
import { NAV_STATE_VERSION } from "../../src/router/types";
import { createWebApplier } from "../../src/backends/web";
import type { ScreenCtx } from "../../src/router/screen-host";

function makeApp() {
    const routes = defineRoutes([
        { path: "/", shell: "main", component: async () => ({ default: home }) },
        {
            path: "/d/:id", shell: "main", parent: "/",
            component: async () => ({ default: detail })
        },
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

    it("push a ruta cuyo parent es redirect: el parent visible se preserva", async () => {
        // "/detail" tiene parent "/" y "/" → redirect "/home2": el top
        // ya ES el parent resuelto → append (no synthetic rebuild) y al
        // volver se re-attacha la MISMA instancia con su estado.
        const homeState = signal(5);
        const routes = defineRoutes([
            { path: "/", redirect: "/home2" },
            {
                path: "/home2", shell: "main", component: async () => ({
                    default: (ctx: ScreenCtx) => ui`
                    <column><text>Casa ${homeState}</text>
                        <button @press=${() => void ctx.router.push("/detail")}>
                            <text>ir</text></button>
                    </column>`,
                })
            },
            {
                path: "/detail", shell: "main", parent: "/",
                component: async () => ({
                    default: () => ui`<column><text>Det</text></column>`,
                })
            },
        ]);
        const router = createRouter({
            routes, shells: defineShells([{ id: "main", kind: "stack" }]),
        });
        const container = document.createElement("div");
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        createScreenHost({ router, routes, emit: applier.emit, handlers });

        await router.push("/");
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        expect(container.textContent).toContain("Casa 5");

        await router.push("/detail");
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        expect(container.textContent).toContain("Det");

        await router.pop();
        await new Promise((r) => setTimeout(r, 0));
        await raf(); await raf();
        // La misma instancia re-attachada — no re-render (Casa 5 intacto)
        expect(container.textContent).toContain("Casa 5");
        expect(container.textContent).not.toContain("Det");
    });

    it("tab switch preserva el stack completo del tab (inbox→detail→sent→inbox→back)", async () => {
        const routes = defineRoutes([
            {
                path: "/inbox", shell: "main",
                component: async () => ({
                    default: (ctx: ScreenCtx) => ui`
                  <column><text>INBOX</text>
                      <button @press=${() => void ctx.router.push("/det/1")}>
                          <text>go</text></button>
                  </column>` })
            },
            {
                path: "/sent", shell: "main",
                component: async () => ({
                    default: () => ui`
                  <column><text>SENT</text></column>` })
            },
            {
                path: "/det/:id", shell: "main", parent: "/inbox",
                component: async () => ({
                    default: () => ui`
                  <column><text>DETAIL</text></column>` })
            },
        ]);
        const shells = defineShells([{
            id: "main", kind: "tabs",
            tabs: [{ id: "inbox", label: "In" }, { id: "sent", label: "Out" }],
        }]);
        const router = createRouter({ routes, shells });
        const container = document.createElement("div");
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        createScreenHost({ router, routes, shells, emit: applier.emit, handlers });

        const tick = async () => {
            await new Promise((r) => setTimeout(r, 0));
            await raf(); await raf();
        };

        await router.push("/inbox");
        await tick();
        expect(container.textContent).toContain("INBOX");

        // push detail dentro del tab inbox
        await router.push("/det/1");
        await tick();
        expect(container.textContent).toContain("DETAIL");

        // switch a sent y vuelta — vuelve al DETAIL (top del stack del tab)
        handlers["__elur_tab:sent"]!();
        await tick();
        expect(container.textContent).toContain("SENT");
        handlers["__elur_tab:inbox"]!();
        await tick();
        expect(container.textContent).toContain("DETAIL");

        // back desde el detail → INBOX debajo (el stack se preservó)
        await router.pop();
        await tick();
        expect(container.textContent).toContain("INBOX");
        expect(container.textContent).not.toContain("DETAIL");
    });

    it("activeTab se emite como update-props del shell al cambiar tab (ADR-0075)", async () => {
        const routes = defineRoutes([
            {
                path: "/inbox", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>INBOX</text></column>`
                })
            },
            {
                path: "/sent", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>SENT</text></column>`
                })
            },
        ]);
        const shells = defineShells([{
            id: "main", kind: "tabs",
            tabs: [{ id: "inbox", label: "In" }, { id: "sent", label: "Out" }],
        }]);
        const router = createRouter({ routes, shells });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        const ops: Array<{ op?: string; changedProps?: Record<string, unknown> }> = [];
        createScreenHost({
            router, routes, shells, handlers,
            emit: (op) => { ops.push(op); applier.emit(op); },
        });
        const tick = async () => {
            await new Promise((r) => setTimeout(r, 0));
            await raf(); await raf();
        };

        // Restaurar a un tab no-default: el prop llega al shell para que
        // el host seleccione el item correcto (el BNV nace en el item 0).
        await router.push("/sent");
        await tick();
        expect(ops.some((o) => o.op === "update-props" &&
            o.changedProps?.activeTab === "sent")).toBe(true);
        const sentBtn = container.querySelector('[data-elur-tab="sent"]');
        expect(sentBtn?.getAttribute("aria-current")).toBe("page");

        // Switch de vuelta: segundo emit con el tab entrante.
        ops.length = 0;
        handlers["__elur_tab:inbox"]!();
        await tick();
        expect(ops.some((o) => o.op === "update-props" &&
            o.changedProps?.activeTab === "inbox")).toBe(true);
        expect(sentBtn?.getAttribute("aria-current")).toBeNull();
        expect(container.querySelector('[data-elur-tab="inbox"]')
            ?.getAttribute("aria-current")).toBe("page");
        container.remove();
    });

    it("página no-universal (ElurTemplate) → onDelegate, sin instancia", async () => {
        const kitTemplate = { __isElurTemplate: true, mount() { }, _render() { } };
        const routes = defineRoutes([
            { path: "/", shell: "main", component: async () => ({ default: home }) },
            {
                path: "/kit", shell: "main",
                component: async () => ({ default: () => kitTemplate as any })
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        const delegated: string[] = [];
        createScreenHost({
            router, routes, shells, emit: applier.emit, handlers,
            onDelegate: (e) => delegated.push(e.match.url),
        });

        const tick = async () => {
            await new Promise((r) => setTimeout(r, 0));
            await raf(); await raf();
        };

        await router.push("/");
        await tick();
        expect(container.textContent).toContain("HOME");

        await router.push("/kit");
        await tick();
        // Delegó al host (web: location.assign) — la home sigue montada
        // (el entry kit queda en stack pero sin instancia renderizada).
        expect(delegated).toEqual(["/kit"]);
        expect(container.textContent).toContain("HOME");

        container.remove();
    });

    it("push(url, {transition}) propaga la transición a la op nav-push", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const { router, routes } = makeApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const ops: any[] = [];
        const host = createScreenHost({
            router, routes,
            shells: [{ id: "main", kind: "stack" }],
            emit: (op) => ops.push(op),
            handlers,
        });

        const tick = async () => {
            await host.settled();
            await new Promise((r) => setTimeout(r, 0));
        };

        await router.push("/");
        await tick();
        ops.length = 0;

        await router.push("/d/7", { transition: { kind: "none" } });
        await tick();
        const pushOp = ops.find((o) => o.op === "nav-push");
        expect(pushOp).toBeDefined();
        expect(pushOp.transition).toEqual({ kind: "none" });

        // La transición es de un solo uso: el siguiente push sin opts
        // no hereda la anterior.
        ops.length = 0;
        await router.push("/", { transition: { kind: "custom", name: "x" } });
        await tick();
        await router.pop();
        await tick();
        const popOp = ops.find((o) => o.op === "nav-pop");
        // pop sin opts → transition undefined (el custom era del push)
        expect(popOp).toBeDefined();
        expect(popOp.transition).toBeUndefined();

        container.remove();
        host.dispose();
    });

    it("ctx.restored entrega el stateSnapshot al factory tras pop", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const seen: unknown[] = [];
        const routes = defineRoutes([
            { path: "/", shell: "main", component: async () => ({ default: home }) },
            {
                path: "/d/:id", shell: "main", parent: "/",
                component: async () => ({
                    default: (ctx: ScreenCtx) => {
                        seen.push(ctx.restored);
                        return detail(ctx);
                    }
                })
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        const host = createScreenHost({
            router, routes, shells,
            emit: () => { }, handlers: {},
        });
        const tick = async () => {
            await host.settled();
            await new Promise((r) => setTimeout(r, 0));
        };

        await router.push("/");
        await tick();
        await router.push("/d/7");
        await tick();
        expect(seen).toEqual([undefined]);          // mount fresco: sin restored

        router.saveState({ scroll: 120, draft: "abc" });
        await router.pop();
        await tick();
        await router.push("/d/7");
        await tick();
        // Entry destruido al pop → el nuevo factory recibe… undefined
        // (el snapshot vivía en el entry anterior, no en la URL).
        expect(seen[seen.length - 1]).toBeUndefined();

        container.remove();
        host.dispose();
    });

    it("back({transition}) propaga a nav-pop", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const { router, routes } = makeApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const ops: any[] = [];
        const host = createScreenHost({
            router, routes,
            shells: [{ id: "main", kind: "stack" }],
            emit: (op) => ops.push(op),
            handlers,
        });

        const tick = async () => {
            await host.settled();
            await new Promise((r) => setTimeout(r, 0));
        };

        await router.push("/");
        await router.push("/d/7");
        await tick();
        ops.length = 0;

        await router.back({ transition: { kind: "system" } });
        await tick();
        const popOp = ops.find((o) => o.op === "nav-pop");
        expect(popOp).toBeDefined();
        expect(popOp.transition).toEqual({ kind: "system" });

        container.remove();
        host.dispose();
    });

    it("swipe-back nativo: handshake begin→preview, commit→back(none), cancel→re-detach", async () => {
        // Réplica del wiring de targets/android/entry.ts — el renderer
        // Kotlin llama estos handlers; aquí se fija su contrato.
        const container = document.createElement("div");
        document.body.appendChild(container);
        const { router, routes } = makeApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const ops: any[] = [];
        const host = createScreenHost({
            router, routes,
            shells: [{ id: "main", kind: "stack" }],
            emit: (op) => ops.push(op),
            handlers,
        });
        handlers["__elur_swipe_begin"] = () => { host.popPreview(); };
        handlers["__elur_swipe_commit"] = () => {
            void router.back({ transition: { kind: "none" } }).then((ok) => {
                if (!ok) host.cancelPopPreview();
            });
        };
        handlers["__elur_swipe_cancel"] = () => { host.cancelPopPreview(); };

        const tick = async () => {
            await host.settled();
            await new Promise((r) => setTimeout(r, 0));
        };

        await router.push("/");
        await router.push("/d/7");
        await tick();

        // begin → insert-child de la previa bajo la top, sin commit
        ops.length = 0;
        handlers["__elur_swipe_begin"]();
        const ins = ops.find((o) => o.op === "insert-child");
        expect(ins).toBeDefined();
        expect(ops.some((o) => o.op === "nav-pop")).toBe(false);
        expect(router.stack.value.length).toBe(2);      // stack intacto

        // cancel → remove-child de la previa, stack sigue en 2
        ops.length = 0;
        handlers["__elur_swipe_cancel"]();
        const rem = ops.find((o) => o.op === "remove-child");
        expect(rem).toBeDefined();
        expect(rem!.childId).toBe(ins!.childId);        // la misma previa
        expect(router.stack.value.length).toBe(2);

        // begin de nuevo + commit → back(none): top destruida; la op
        // nav-pop viaja con kind:none (los backends no la animan)
        handlers["__elur_swipe_begin"]();
        ops.length = 0;
        handlers["__elur_swipe_commit"]();
        await tick();
        const popOp2 = ops.find((o) => o.op === "nav-pop");
        expect(popOp2?.transition).toEqual({ kind: "none" });
        expect(ops.some((o) => o.op === "remove-child")).toBe(true);
        expect(ops.some((o) => o.op === "delete-node")).toBe(true);
        expect(router.stack.value.length).toBe(1);      // pop commiteado

        // begin con stack=1 → popPreview null → ninguna op
        ops.length = 0;
        handlers["__elur_swipe_begin"]();
        expect(ops.length).toBe(0);

        container.remove();
        host.dispose();
    });
});

describe("F07 — stale async render no gana a la ruta nueva", () => {
    it("loader lento resuelto tarde no pisa la top actual", async () => {
        let resolveSlow!: (v: { default: (ctx: ScreenCtx) => ReturnType<typeof ui> }) => void;
        const routes = defineRoutes([
            {
                path: "/", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>home</text></column>`,
                }),
            },
            {
                path: "/slow", shell: "main",
                component: () => new Promise((r) => { resolveSlow = r; }),
            },
            {
                path: "/fast", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>fast</text></column>`,
                }),
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        const host = createScreenHost({
            router, routes, emit: () => { }, handlers: {},
        });

        const tick = () => new Promise((r) => setTimeout(r, 0));
        await router.push("/");
        await router.push("/slow");   // nav commiteada; render pendiente
        await router.push("/fast");   // nav commiteada; render resuelve ya
        await tick(); await tick();   // settled() espera el render lento: no usar
        expect(host.topEntry?.match.url).toBe("/fast");

        // El render lento llega tarde — no debe reemplazar a /fast
        resolveSlow({
            default: () => ui`<column><text>slow</text></column>`,
        });
        await host.settled();
        expect(host.topEntry?.match.url).toBe("/fast");

        host.dispose();
    });
});

describe("F07 — replace emite nav-replace, no nav-push", () => {
    it("replace sobre stack de 1 mantiene la acción de navegación", async () => {
        const routes = defineRoutes([
            {
                path: "/", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>home</text></column>`,
                }),
            },
            {
                path: "/b", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>b</text></column>`,
                }),
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        const ops: { op: string }[] = [];
        const host = createScreenHost({
            router, routes, emit: (o) => ops.push(o), handlers: {},
        });

        await router.push("/");
        ops.length = 0;
        await router.replace("/b");
        await host.settled();

        const navOps = ops.filter((o) => o.op.startsWith("nav-"))
            .map((o) => o.op);
        expect(navOps).toContain("nav-replace");
        expect(navOps).not.toContain("nav-push");

        host.dispose();
    });
});

describe("R3.1 — payload nav autoritativo (ADR-0032)", () => {
    it("nav-push lleva depth, v y stack post-commit reales", async () => {
        const routes = defineRoutes([
            {
                path: "/", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>home</text></column>`,
                }),
            },
            {
                path: "/b", shell: "main",
                component: async () => ({
                    default: () => ui`<column><text>b</text></column>`,
                }),
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        const ops: any[] = [];
        const host = createScreenHost({
            router, routes, emit: (o) => ops.push(o), handlers: {},
        });

        await router.push("/");
        await router.push("/b");
        await host.settled();

        const push = [...ops].reverse().find((o) => o.op === "nav-push");
        expect(push.depth).toBe(2);
        expect(push.v).toBe(NAV_STATE_VERSION);
        expect(push.stack).toHaveLength(2);
        expect(push.stack[push.stack.length - 1]).toBe(push.entryId);

        ops.length = 0;
        await router.pop();
        await host.settled();
        const pop = ops.find((o) => o.op === "nav-pop");
        expect(pop.depth).toBe(1);
        expect(pop.stack).toHaveLength(1);

        host.dispose();
    });
});

describe("data por entry (R3.6 — loaders SPA)", () => {
    function dataApp() {
        const routes = defineRoutes([
            {
                path: "/", shell: "main",
                meta: { hasLoader: true, dataPath: "/app/page.data.ts" },
                component: async () => ({
                    default: (ctx: ScreenCtx) =>
                        ui`<column><text>top=${JSON.stringify(ctx.data)}</text></column>`,
                }),
            },
            {
                path: "/list/:id", shell: "main",
                meta: { hasLoader: true, dataPath: "/app/list/[id]/page.data.ts" },
                component: async () => ({
                    default: (ctx: ScreenCtx) =>
                        ui`<column><text>item=${JSON.stringify(ctx.data)}</text></column>`,
                }),
            },
            {
                path: "/plain", shell: "main",
                component: async () => ({
                    default: (ctx: ScreenCtx) =>
                        ui`<column><text>plain=${ctx.data === undefined ? "none" : "leaked"}</text></column>`,
                }),
            },
        ]);
        const shells = defineShells([{ id: "main", kind: "stack" }]);
        const router = createRouter({ routes, shells });
        return { router, routes };
    }

    it("la data SSR solo aplica a la entry servida; las demás fetchean la suya", async () => {
        const container = document.createElement("div");
        const { router, routes } = dataApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        const fetched: string[] = [];
        const host = createScreenHost({
            router, routes, emit: applier.emit, handlers,
            data: { from: "ssr" }, dataUrl: "/",
            loadData: async ({ url }) => {
                fetched.push(url);
                return { fetched: url };
            },
        });

        // Replay SSR: "/" consume la data servida (sin fetch).
        await router.push("/");
        await host.settled(); await raf(); await raf();
        expect(container.textContent).toContain('top={"from":"ssr"}');
        expect(fetched).toEqual([]);

        // Navegación SPA a ruta con loader → fetch por entry.
        await router.push("/list/42");
        await host.settled(); await raf(); await raf();
        expect(container.textContent).toContain('item={"fetched":"/list/42"}');
        expect(fetched).toEqual(["/list/42"]);

        // Ruta sin loader → data undefined (no hereda la SSR).
        await router.push("/plain");
        await host.settled(); await raf(); await raf();
        expect(container.textContent).toContain("plain=none");
        expect(fetched).toEqual(["/list/42"]);
        host.dispose();
    });

    it("sin dataUrl la data SSR la consume la primera entry renderizada", async () => {
        const container = document.createElement("div");
        const { router, routes } = dataApp();
        const handlers: Record<string, (e?: unknown) => void> = {};
        const applier = createWebApplier(container, handlers);
        const host = createScreenHost({
            router, routes, emit: applier.emit, handlers,
            data: { legacy: true },
            loadData: async () => ({ fetched: "no-debe" }),
        });
        await router.push("/");
        await host.settled(); await raf(); await raf();
        expect(container.textContent).toContain('top={"legacy":true}');
        // La siguiente entry ya no recibe la data SSR: tiene loader → fetch.
        await router.push("/list/1");
        await host.settled(); await raf(); await raf();
        expect(container.textContent).toContain('item={"fetched":"no-debe"}');
        host.dispose();
    });
});
