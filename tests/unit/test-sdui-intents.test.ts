// Intents tipados del dialecto SDUI (ADR-0182): runIntents secuencial,
// module/set/emit/nav, result/event como refs locales, fail → warnOnce
// y abort — nunca lanza hacia el reconciler.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { runIntents, type IntentContext } from "../../src/sdui/intents";

const mkCtx = (over?: Partial<IntentContext>) => {
    const signals = { out: signal<unknown>(null), q: signal("") };
    const calls: Array<[string, string, Record<string, unknown>]> = [];
    const emitted: Array<Record<string, unknown>> = [];
    const navs: Array<[string, unknown]> = [];
    const ctx: IntentContext = {
        signals,
        invoke: async (m, c, a) => {
            calls.push([m, c, a]);
            if (c === "fail") throw new Error("boom");
            return { ok: true };
        },
        actions: { log: (a) => emitted.push(a) },
        nav: (p, params) => navs.push([p, params]),
        warn: () => { },
        ...over,
    };
    return { ctx, signals, calls, emitted, navs };
};

describe("sdui intents (ADR-0182)", () => {
    it("module → invoke con mod/cmd/args evaluados; result → set", async () => {
        const { ctx, signals, calls } = mkCtx();
        await runIntents([
            {
                module: "location.getCurrentPosition",
                args: { accuracy: "balanced" }
            },
            { set: "out", from: "result" },
        ], ctx);
        expect(calls).toEqual([
            ["location", "getCurrentPosition", { accuracy: "balanced" }]]);
        expect(signals.out.value).toEqual({ ok: true });
    });

    it("set con value expr — refs a signals y a `event`", async () => {
        const { ctx, signals } = mkCtx();
        signals.q.value = "inicial";
        // `event` llega como EventEnvelope — el payload va bajo `data`.
        await runIntents([
            {
                set: "q",
                value: { get: [{ get: [{ ref: "event" }, "data"] }, "text"] },
            },
        ], ctx, { v: 5, event: "input", origin: "user", ts: 0, data: { text: "hola" } });
        expect(signals.q.value).toBe("hola");
    });

    it("emit despacha al registry con args evaluados", async () => {
        const { ctx, emitted } = mkCtx();
        await runIntents([
            { emit: "log", args: { msg: { concat: ["a", "b"] } } },
        ], ctx);
        expect(emitted).toEqual([{ msg: "ab" }]);
    });

    it("nav invoca el callback inyectado", async () => {
        const { ctx, navs } = mkCtx();
        await runIntents([{ nav: "/detalle" }], ctx);
        await runIntents([{ nav: { path: "/d", params: { id: 3 } } }], ctx);
        expect(navs).toEqual([["/detalle", undefined], ["/d", { id: 3 }]]);
    });

    it("nav con transition → spec custom por nombre (ADR-0165)", async () => {
        const navs: Array<[string, unknown, unknown]> = [];
        const { ctx } = mkCtx({
            nav: (p, params, opts) => navs.push([p, params, opts]),
        });
        await runIntents([
            { nav: { path: "/d", transition: "zoom" } },
        ], ctx);
        expect(navs).toEqual([["/d", {},
            { transition: { kind: "custom", name: "zoom" } }]]);
    });

    it("module que falla aborta la secuencia (set no escribe)", async () => {
        const { ctx, signals } = mkCtx();
        await runIntents([
            { module: "x.fail" },
            { set: "out", from: "result" },
        ], ctx);
        expect(signals.out.value).toBe(null);   // sin escritura falsa
    });

    it("emit desconocido → warnOnce y continúa", async () => {
        const { ctx, signals } = mkCtx();
        const warns: string[] = [];
        ctx.warn = (m) => warns.push(m);
        await runIntents([
            { emit: "nope" },
            { set: "q", value: "escrito" },
        ], ctx);
        expect(signals.q.value).toBe("escrito");
        expect(warns.some((w) => w.includes("nope"))).toBe(true);
    });

    it("set sobre signal no declarada → warnOnce sin lanzar", async () => {
        const { ctx } = mkCtx();
        const warns: string[] = [];
        ctx.warn = (m) => warns.push(m);
        await runIntents([{ set: "fantasma", value: 1 }], ctx);
        expect(warns.some((w) => w.includes("fantasma"))).toBe(true);
    });
});
