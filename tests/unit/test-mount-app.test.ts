// @vitest-environment node
// U16 — modelo público de aplicación (ADR-0070): defineApp valida la
// definición; mountEmbeddedApp compone host + ScreenHost/reconciler e
// instala los handlers reservados __elur_*; mountWebApp compone la SPA.
import { describe, it, expect, afterEach } from "vitest";
import { mountEmbeddedApp } from "../../src/app/embedded";
import { defineApp } from "../../src/app/types";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import { signal } from "@elurjs/core/signals";
import type { DisplayOp } from "../../src/transport/format";

type BridgeMock = {
    flushed: DisplayOp[][];
    engine: string;
    supportsNativeList?: () => boolean;
    flush(json: string): void;
    flushOps(frame: number, ops: DisplayOp[]): void;
};

function makeBridge(nativeList = false): BridgeMock {
    const self: BridgeMock = {
        flushed: [],
        engine: "test",
        flush() { },
        flushOps(_f, ops) { self.flushed.push(ops); },
    };
    if (nativeList) self.supportsNativeList = () => true;
    (globalThis as { ElurBridge?: unknown }).ElurBridge = self;
    return self;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    delete (globalThis as { ElurBridge?: unknown }).ElurBridge;
    delete (globalThis as Record<string, unknown>).__elurCallHandler;
    delete (globalThis as Record<string, unknown>).__elurCallHandlerWithString;
    delete (globalThis as Record<string, unknown>).__elurFlush;
});

function docApp() {
    return ui`<column><text>hola</text></column>`;
}

function routedApp() {
    const routes = defineRoutes([
        {
            path: "/", component: async () => ({
                default: () => ui`<text>home</text>`
            })
        },
        {
            path: "/detail/:id", component: async () => ({
                default: () => ui`<text>detail</text>`
            })
        },
    ]);
    const router = createRouter({ routes });
    return { router, routes, handlers: {} as Record<string, (e?: unknown) => void> };
}

describe("U16 — defineApp", () => {
    it("acepta documento y routed válidos; rechaza malformados", () => {
        expect(defineApp(docApp())).toBeTruthy();
        expect(defineApp(routedApp())).toBeTruthy();
        expect(() =>
            defineApp({ handlers: {} } as never)).toThrow(/document/);
        expect(() =>
            defineApp({ router: null, routes: null } as never))
            .toThrow(/routed/);
    });
});

describe("U16 — mountEmbeddedApp", () => {
    it("documento: reconciler emite por host.flush", async () => {
        const bridge = makeBridge();
        const { host, screenHost } = mountEmbeddedApp(defineApp(docApp()));
        expect(screenHost).toBeNull();
        host.flush();
        await tick();
        const ops = bridge.flushed.flat();
        expect(ops.some((o) => o.op === "create-node")).toBe(true);
    });

    it("documento: la raíz se inserta en el container del host", async () => {
        // ADR-0109-adj: la raíz documental rinde sin parentId — sin el
        // insert explícito queda huérfana en el host (ventana vacía en
        // Linux/Android). parentId=0 = sentinel del container, mismo
        // contrato que el insert del shell routed.
        const bridge = makeBridge();
        const { host } = mountEmbeddedApp(defineApp(docApp()));
        host.flush();
        await tick();
        const ops = bridge.flushed.flat();
        const creates = ops.filter((o) => o.op === "create-node");
        const rootInsert = ops.find((o) =>
            o.op === "insert-child" && o.parentId === 0) as
            { childId: number; index: number } | undefined;
        expect(rootInsert).toBeTruthy();
        expect(rootInsert!.childId).toBe(creates[0]!.id);
        expect(rootInsert!.index).toBe(0);
    });

    it("routed: instala __elur_back/swipe/deeplink y navega al initialUrl", async () => {
        makeBridge();
        const app = routedApp();
        const { screenHost, ready } = mountEmbeddedApp(defineApp(app));
        expect(screenHost).not.toBeNull();
        for (const name of ["__elur_back", "__elur_swipe_begin",
            "__elur_swipe_commit", "__elur_swipe_cancel", "__elur_deeplink"]) {
            expect(typeof app.handlers[name]).toBe("function");
        }
        await ready;
        expect(screenHost!.topEntry?.match.url).toBe("/");
        const top = () =>
            app.router.stack.value[app.router.stack.value.length - 1];
        expect(top()?.match.url).toBe("/");

        app.handlers["__elur_deeplink"]("/detail/7");
        // U21: el deeplink se serializa tras la negociación de
        // restore — el push arranca un tick después del handler.
        await tick();
        await screenHost!.settled();
        expect(top()?.match.params.id).toBe("7");

        app.handlers["__elur_back"]();
        await screenHost!.settled();
        expect(top()?.match.url).toBe("/");
    });

    it("respeta services.initialUrl", async () => {
        makeBridge();
        const app = routedApp();
        const { ready } =
            mountEmbeddedApp(defineApp(app), { initialUrl: "/detail/3" });
        await ready;
        const s = app.router.stack.value;
        expect(s[s.length - 1]?.match.params.id).toBe("3");
    });

    it("lee la cap native-list del host (ADR-0054), no del target", () => {
        makeBridge(true);
        const { host } = mountEmbeddedApp(defineApp(docApp()));
        expect(host.versions().caps.nativeList).toBe(true);
    });
});
