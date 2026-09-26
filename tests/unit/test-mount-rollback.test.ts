// @vitest-environment jsdom
// U10 — scope de montaje provisional con commit/rollback: fault
// injection tras cada fase deja baseline (cero callbacks, cero ops
// posteriores, registries limpios).
import { describe, it, expect, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenModule } from "../../src/router/types";
import { createScreenHost, type ScreenCtx } from "../../src/router/screen-host";
import { createReconciler } from "../../src/reconciler/reconciler";
import { renderIR, createWebApplier } from "../../src/backends/web";
import { createModuleRuntime, NATIVE_ABI_VERSION } from "../../src/native/module";
import type { CommandBridge } from "../../src/native/module";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

const tick = () => new Promise((r) => setTimeout(r, 0));

function mkRouter(component: () => Promise<ScreenModule>) {
    const routes = defineRoutes([
        { path: "/", shell: "main", component },
    ]);
    const router = createRouter({
        routes, shells: defineShells([{ id: "main", kind: "stack" }]),
    });
    return { router, routes };
}

function mkHost(router: ReturnType<typeof mkRouter>["router"],
    routes: ReturnType<typeof mkRouter>["routes"], extra = {}) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const handlers: Record<string, (e?: unknown) => void> = {};
    const applier = createWebApplier(container, handlers);
    const errors: unknown[] = [];
    const host = createScreenHost({
        router, routes, emit: applier.emit, handlers,
        onError: (e) => errors.push(e), ...extra,
    });
    return { container, handlers, applier, errors, host };
}

describe("U10 — rollback de montaje (fault injection por fase)", () => {

    it("factory que lanza → cleanups corridos, cero handlers, cero DOM", async () => {
        const cleanup = vi.fn();
        const { router, routes } = mkRouter(async () => ({
            default: (ctx: ScreenCtx) => {
                ctx.onCleanup?.(cleanup);
                throw new Error("factory boom");
            },
        }));
        const { container, handlers, errors } = mkHost(router, routes);
        await router.push("/");
        await tick();
        expect(errors.length).toBeGreaterThan(0);
        expect(cleanup).toHaveBeenCalledOnce();
        expect(Object.keys(handlers)).toEqual([]);
        expect(container.children.length).toBe(0);
    });

    it("layout importer que lanza → cleanups corridos, nada montado", async () => {
        const cleanup = vi.fn();
        const routes = defineRoutes([{
            path: "/", shell: "main",
            component: async () => ({
                default: (ctx: ScreenCtx) => {
                    ctx.onCleanup?.(cleanup);
                    return ui`<column><text>hi</text></column>`;
                },
            }),
            meta: { layouts: ["missing/layout.ts"] },
        }]);
        const router = createRouter({
            routes, shells: defineShells([{ id: "main", kind: "stack" }]),
        });
        const { container, errors } = mkHost(router, routes, {
            importer: () => Promise.reject(new Error("layout boom")),
        });
        await router.push("/");
        await tick();
        expect(errors.length).toBeGreaterThan(0);
        expect(cleanup).toHaveBeenCalledOnce();
        // El shell (chrome del host) puede estar aplicado o pendiente de
        // rAF según timing — el contrato es que NINGUNA pantalla montó
        // bajo él, no que el container esté vacío.
        const shell = container.querySelector("[data-elur-type='shell']");
        expect(shell?.children.length ?? 0).toBe(0);
    });

    it("factory delegada (no-UIResult) → cleanups corridos + onDelegate", async () => {
        const cleanup = vi.fn();
        const delegated: string[] = [];
        const { router, routes } = mkRouter(async () => ({
            default: (ctx: ScreenCtx) => {
                ctx.onCleanup?.(cleanup);
                return { notADocument: true };   // ElurTemplate-like
            },
        }));
        const { errors } = mkHost(router, routes, {
            onDelegate: (e: { id: string }) => delegated.push(e.id),
        });
        await router.push("/");
        await tick();
        expect(delegated.length).toBe(1);
        expect(cleanup).toHaveBeenCalledOnce();
        expect(errors).toEqual([]);
    });

    it("createReconciler lanza → handlers mergeados retirados + suscripciones muertas", async () => {
        // Probe del audit: binding creado ANTES de una factory de lista
        // ausente — el text queda suscrito y emite tras el fallo.
        const sig = signal("a");
        const items = signal([{ id: "k0", label: "x" }]);
        const screenHandler = vi.fn();
        const { router, routes } = mkRouter(async () => ({
            default: () => {
                const res = ui`
                    <column>
                        <text>${sig}</text>
                        ${repeat({
                    items,
                    key: (it: any) => String(it.id),
                    render: (it: any) => ui`<row><text>${it.label}</text></row>`,
                })}
                        <button @press=${screenHandler}><text>b</text></button>
                    </column>`;
                // Fault injection: la factory del repeat no llega al
                // reconciler — el render lanza a mitad de camino.
                res.factories = {};
                return res;
            },
        }));
        const container = document.createElement("div");
        const handlers: Record<string, (e?: unknown) => void> = {};
        const ops: DisplayOp[] = [];
        const errors: unknown[] = [];
        createScreenHost({
            router, routes, handlers,
            emit: (op) => ops.push(op),
            onError: (e) => errors.push(e),
        });
        await router.push("/");
        await tick();
        expect(errors.length).toBeGreaterThan(0);
        // Rollback: handlers de la pantalla no quedan en el registry.
        expect(Object.keys(handlers)).toEqual([]);
        // …y las suscripciones del render parcial murieron: mutar el
        // signal que el text ya había bindeado no emite ninguna op.
        ops.length = 0;
        sig.value = "b";
        items.value = [{ id: "k1", label: "y" }];
        expect(ops).toEqual([]);
        expect(container.children.length).toBe(0);
    });
});

describe("U10 — reconciler: rollback interno del render", () => {
    it("throw a mitad del walk → delete-node por lo creado + cero ops tras mutar signals", () => {
        const sig = signal("a");
        const items = signal([{ id: "k0", label: "x" }]);
        const doc: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                id: "root", type: "column",
                children: [
                    // Este binding se crea ANTES del fallo — sin rollback
                    // queda suscrito y emite update-text tras el throw.
                    {
                        id: "t", type: "text",
                        text: { binding: { kind: "signal", signal: "sig" }, initial: "" },
                    },
                    {
                        id: "l", type: "column",
                        list: {
                            items: { kind: "signal", signal: "items" },
                            keyFn: "k",
                            renderItem: "missingFactory",
                        },
                    },
                ],
            },
            handlers: {},
        };
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {};
        expect(() => createReconciler({
            ir: doc, signals: { sig, items },
            emit: (op) => ops.push(op),
            keyFns: { k: (it: any) => String(it.id) },
            factories: {}, handlers,
        })).toThrow(/sin factory/);
        // Cada create-node tiene su delete-node (compensación postorder).
        const creates = ops.filter((o) => o.op === "create-node").length;
        const deletes = ops.filter((o) => o.op === "delete-node").length;
        expect(creates).toBeGreaterThan(0);
        expect(deletes).toBe(creates);
        // Cero callbacks: el signal ya bindeado no emite nada.
        ops.length = 0;
        sig.value = "b";
        items.value = [{ id: "k9", label: "z" }];
        expect(ops).toEqual([]);
    });
});

describe("U10 — teardown explícito de registries", () => {
    it("web unmount: listeners DOM retirados — elemento retenido no despacha", () => {
        const cb = vi.fn();
        const res = ui`<column><button @press=${cb}><text>x</text></button></column>`;
        const container = document.createElement("div");
        document.body.appendChild(container);
        const handle = renderIR({
            container, ir: res.document,
            signals: res.signals, handlers: res.handlers,
        });
        const btn = container.querySelector("button")!;
        btn.click();
        expect(cb).toHaveBeenCalledOnce();
        handle.unmount();
        // El botón detachado (referencia retenida por el test) ya no
        // despacha — removeEventListener explícito en el teardown.
        btn.click();
        expect(cb).toHaveBeenCalledOnce();
        expect(handle.elementMap.size).toBe(0);
    });

    it("module reset: listeners de la sesión muerta no reciben eventos", () => {
        const bridge: CommandBridge = {
            callCommand: () => { },
            cancelCommand: () => { },
        };
        const rt = createModuleRuntime(bridge);
        rt.register({
            name: "m", abiVersion: NATIVE_ABI_VERSION, version: "1",
            capabilities: ["m"], commands: {}, events: { ev: { class: "discrete" } },
        });
        const cb = vi.fn();
        rt.module("m")!.on("ev", cb);
        rt.dispatchEvent({ module: "m", event: "ev", data: 1 });
        expect(cb).toHaveBeenCalledOnce();
        rt.reset();
        rt.dispatchEvent({ module: "m", event: "ev", data: 2 });
        expect(cb).toHaveBeenCalledOnce();   // cero callbacks post-reset
    });
});
