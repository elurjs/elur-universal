// @vitest-environment node
// U21 — persistencia de NavState y estado declarado (ADR-0075): cada
// commit de nav empuja {v,nav,app} al módulo host "state"; tras una
// recreación el mount consulta getRestore ANTES del push inicial y
// reconstruye stack + estado. Versión distinta → ignorado; sin módulo
// → boot normal.
import { describe, it, expect, afterEach } from "vitest";
import { mountEmbeddedApp } from "../../src/app/embedded";
import { defineApp } from "../../src/app/types";
import {
    snapshotNavStack,
    restoreNavStack,
    STATE_SNAPSHOT_VERSION,
} from "../../src/app/state";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import type { DisplayOp } from "../../src/transport/format";

type ModuleCall = { callId: number; module: string; command: string; args: unknown };

function makeBridge() {
    const calls: ModuleCall[] = [];
    const self = {
        flushed: [] as DisplayOp[][],
        engine: "test",
        calls,
        flush() { },
        flushOps(_f: number, ops: DisplayOp[]) { self.flushed.push(ops); },
        callCommand(callId: number, module: string, command: string, argsJson: string) {
            calls.push({ callId, module, command, args: JSON.parse(argsJson) });
        },
    };
    (globalThis as { ElurBridge?: unknown }).ElurBridge = self;
    return self;
}

afterEach(() => {
    delete (globalThis as { ElurBridge?: unknown }).ElurBridge;
});

const tick = () => new Promise((r) => setTimeout(r, 0));

function routedApp() {
    const routes = defineRoutes([
        { path: "/", component: async () => ({ default: () => ui`<text>home</text>` }) },
        {
            path: "/detail/:id",
            component: async () => ({ default: () => ui`<text>detail</text>` }),
        },
    ]);
    const router = createRouter({ routes });
    return { router, routes, handlers: {} as Record<string, (e?: unknown) => void> };
}

/** Responde los callCommand pendientes del mock por el runtime real. */
function flushModuleReplies(
    host: { dispatchEvent: (name: string, payload?: string) => void },
    calls: ModuleCall[],
    answered: Set<number>,
    reply: (c: ModuleCall) => unknown,
) {
    for (const c of calls) {
        if (answered.has(c.callId)) continue;
        answered.add(c.callId);
        host.dispatchEvent(
            "__elur_module_result",
            JSON.stringify({ callId: c.callId, ok: true, data: reply(c) }),
        );
    }
}

describe("U21 — snapshot/restore de NavState", () => {
    it("snapshotNavStack serializa url+state en orden parent→top", async () => {
        const app = routedApp();
        await app.router.push("/");
        await app.router.push("/detail/9");
        app.router.saveState({ scroll: 42 });
        const nav = snapshotNavStack(app.router);
        expect(nav.stack).toEqual([
            { url: "/" },
            { url: "/detail/9", state: { scroll: 42 } },
        ]);
    });

    it("cada commit de nav empuja save({v,nav,app}) al módulo", async () => {
        const bridge = makeBridge();
        const app = routedApp();
        const saves: unknown[] = [];
        const declared = { tag: { v: "marked-7" } };
        const { host, ready } = mountEmbeddedApp(defineApp(app), {
            state: { save: () => declared.tag, restore: () => { } },
        });
        await tick();
        const answered = new Set<number>();
        flushModuleReplies(host, bridge.calls, answered, () => ({}));
        await ready;
        // El effect inicial ya persistió el stack tras el push a "/".
        await tick();
        flushModuleReplies(host, bridge.calls, answered, () => ({}));
        for (const c of bridge.calls) {
            if (c.command === "save") saves.push((c.args as { nav: unknown }).nav);
        }
        const lastSave = bridge.calls.filter((c) => c.command === "save").pop();
        expect(lastSave).toBeTruthy();
        const snap = lastSave!.args as {
            v: number; nav: { stack: Array<{ url: string }> }; app: unknown;
        };
        expect(snap.v).toBe(STATE_SNAPSHOT_VERSION);
        expect(snap.nav.stack.map((e) => e.url)).toEqual(["/"]);
        expect(snap.app).toEqual({ v: "marked-7" });
    });

    it("getRestore con snapshot válido reconstruye stack + estado declarado", async () => {
        const bridge = makeBridge();
        const app = routedApp();
        let restoredAppState: unknown = null;
        const snapshot = {
            v: STATE_SNAPSHOT_VERSION,
            nav: {
                stack: [
                    { url: "/" },
                    { url: "/detail/5", state: { scroll: 77 } },
                ],
            },
            app: { flag: "restored" },
        };
        const { host, ready, screenHost } = mountEmbeddedApp(defineApp(app), {
            state: {
                save: () => ({}),
                restore: (s) => { restoredAppState = s; },
            },
        });
        await tick();
        const answered = new Set<number>();
        flushModuleReplies(host, bridge.calls, answered, (c) =>
            c.command === "getRestore" ? { snapshot } : {});
        await ready;
        await tick();
        flushModuleReplies(host, bridge.calls, answered, () => ({}));
        const urls = app.router.stack.value.map((e) => e.match.url);
        expect(urls).toEqual(["/", "/detail/5"]);
        expect(screenHost!.topEntry?.match.url).toBe("/detail/5");
        // restoredState siembra el estado del top (mismo contrato que pop).
        expect(app.router.restoredState.value).toEqual({ scroll: 77 });
        expect(restoredAppState).toEqual({ flag: "restored" });
    });

    it("snapshot con v distinta se ignora → push inicial normal", async () => {
        const bridge = makeBridge();
        const app = routedApp();
        const { host, ready } = mountEmbeddedApp(defineApp(app));
        await tick();
        const answered = new Set<number>();
        flushModuleReplies(host, bridge.calls, answered, (c) =>
            c.command === "getRestore"
                ? { snapshot: { v: 99, nav: { stack: [{ url: "/detail/1" }] } } }
                : {});
        await ready;
        const urls = app.router.stack.value.map((e) => e.match.url);
        expect(urls).toEqual(["/"]);
    });

    it("ADR-0151 — snapshot fuera de ventana se descarta CON log (caso OTA)", async () => {
        const bridge = makeBridge();
        const logs: string[] = [];
        const orig = console.log;
        console.log = (...a: unknown[]) => { logs.push(a.join(" ")); };
        try {
            for (const snap of [
                { v: 99, nav: { stack: [{ url: "/detail/1" }] } },
                { v: 0, nav: { stack: [{ url: "/" }] } },
                { v: 1 },
            ]) {
                const app = routedApp();
                const { host, ready } = mountEmbeddedApp(defineApp(app));
                await tick();
                const answered = new Set<number>();
                flushModuleReplies(host, bridge.calls, answered, (c) =>
                    c.command === "getRestore" ? { snapshot: snap } : {});
                await ready;
                host.close();
                const urls = app.router.stack.value.map((e) => e.match.url);
                expect(urls).toEqual(["/"]);
            }
        } finally {
            console.log = orig;
        }
        const drops = logs.filter((l) => l.includes("snapshot de restore descartado"));
        expect(drops.length).toBe(3);
        expect(drops[0]).toContain("build más nueva");
        expect(drops[1]).toContain("bajo el piso");
        expect(drops[2]).toContain("nav.stack");
    });

    it("sin callCommand (host sin módulo) → boot normal, save no rompe", async () => {
        const self = {
            flushed: [] as DisplayOp[][],
            engine: "test",
            flush() { },
            flushOps(_f: number, ops: DisplayOp[]) { self.flushed.push(ops); },
        };
        (globalThis as { ElurBridge?: unknown }).ElurBridge = self;
        const app = routedApp();
        const { ready } = mountEmbeddedApp(defineApp(app), {
            state: { save: () => ({ x: 1 }), restore: () => { } },
        });
        await ready;
        const urls = app.router.stack.value.map((e) => e.match.url);
        expect(urls).toEqual(["/"]);
        // El effect de persistencia corre tras un nav — sin módulo el
        // invoke rechaza y el catch silencia (capacidad ausente).
        await app.router.push("/detail/2");
        await tick();
    });
});
