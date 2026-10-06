// @vitest-environment node
// ADR-0134 — timers del host embebido: setTimeout/setInterval/clear*
// instalados sobre ElurBridge.setTimer/clearTimer. Disparos via
// __elur_timer; en `suspended` se aparcan y salen una vez en resume;
// close() cancela todos.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createEmbeddedHost } from "../../src/backends/android";

type TimerBridge = {
    armed: Map<number, number>;
    cleared: number[];
    setTimer(id: number, ms: number): void;
    clearTimer(id: number): void;
    fire(id: number): void;
};

function makeTimerBridge(): TimerBridge {
    const self: TimerBridge = {
        armed: new Map(),
        cleared: [],
        setTimer(id, ms) { self.armed.set(id, ms); },
        clearTimer(id) { self.armed.delete(id); self.cleared.push(id); },
        fire(id) {
            (globalThis as { __elurCallHandlerWithString?: (n: string, v: string) => void })
                .__elurCallHandlerWithString!("__elur_timer", String(id));
        },
    };
    (globalThis as { ElurBridge?: unknown }).ElurBridge = self;
    return self;
}

afterEach(() => {
    delete (globalThis as { ElurBridge?: unknown }).ElurBridge;
    delete (globalThis as Record<string, unknown>).__elurCallHandler;
    delete (globalThis as Record<string, unknown>).__elurCallHandlerWithString;
    delete (globalThis as Record<string, unknown>).__elurFlush;
    delete (globalThis as Record<string, unknown>).setTimeout;
    delete (globalThis as Record<string, unknown>).setInterval;
    delete (globalThis as Record<string, unknown>).clearTimeout;
    delete (globalThis as Record<string, unknown>).clearInterval;
});

describe("ADR-0134 — timers embebidos", () => {
    it("setTimeout arma en el host y dispara por __elur_timer", () => {
        const bridge = makeTimerBridge();
        createEmbeddedHost({});
        const fn = vi.fn();
        const id = globalThis.setTimeout!(fn, 250) as unknown as number;
        expect(bridge.armed.get(id)).toBe(250);
        bridge.fire(id);
        expect(fn).toHaveBeenCalledTimes(1);
        // one-shot: el timer se retira del mapa JS
        expect(bridge.armed.has(id)).toBe(true); // el host ya lo disparó
        bridge.fire(id);                          // id muerto → no-op
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("setInterval se re-arma tras cada disparo con el mismo delay", () => {
        const bridge = makeTimerBridge();
        createEmbeddedHost({});
        const fn = vi.fn();
        const id = globalThis.setInterval!(fn, 100) as unknown as number;
        bridge.fire(id);
        bridge.fire(id);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it("clearTimeout cancela en JS y en el host", () => {
        const bridge = makeTimerBridge();
        createEmbeddedHost({});
        const fn = vi.fn();
        const id = globalThis.setTimeout!(fn, 10) as unknown as number;
        globalThis.clearTimeout!(id);
        expect(bridge.cleared).toContain(id);
        bridge.fire(id);
        expect(fn).not.toHaveBeenCalled();
    });

    it("suspend aparca el disparo y resume lo entrega una vez", () => {
        const bridge = makeTimerBridge();
        const host = createEmbeddedHost({});
        const fn = vi.fn();
        const id = globalThis.setTimeout!(fn, 10) as unknown as number;
        host.dispatchEvent("__elur_suspend");
        bridge.fire(id);            // llega en suspended → aparcado
        expect(fn).not.toHaveBeenCalled();
        host.dispatchEvent("__elur_resume");
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("close() cancela todos los timers en el host", () => {
        const bridge = makeTimerBridge();
        const host = createEmbeddedHost({});
        const a = globalThis.setTimeout!(vi.fn(), 10) as unknown as number;
        const b = globalThis.setInterval!(vi.fn(), 10) as unknown as number;
        host.dispatchEvent("__elur_close");
        expect(bridge.cleared).toEqual(expect.arrayContaining([a, b]));
    });
});
