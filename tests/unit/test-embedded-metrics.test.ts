// @vitest-environment node
// R4.1/ADR-0084 — instrumentación acotada del host embebido: contadores
// de trabajo/tiempo separando JS activo de espera en cola, ring de
// eventos ≤64, push cadenciado cada 1024 commits y al close(), y
// gauges del reconciler bajo `screen`. Espejo: tests/parity/embedded-metrics.js.
import { describe, it, expect, afterEach, vi } from "vitest";
import { createEmbeddedHost } from "../../src/backends/android";
import type { DisplayOp } from "../../src/transport/format";

type BridgeMock = {
    flushCalls: Array<{ frame: number; ops: DisplayOp[] }>;
    requestFrame(): void;
    flushOps(frame: number, ops: DisplayOp[]): void;
    fireFrame(): void;
};

function makeBridge(): BridgeMock {
    const self: BridgeMock = {
        flushCalls: [],
        requestFrame() { },
        flushOps(frame, ops) { self.flushCalls.push({ frame, ops }); },
        fireFrame() {
            (globalThis as { __elurCallHandler?: (n: string) => void })
                .__elurCallHandler!("__elur_frame");
        },
    };
    (globalThis as { ElurBridge?: unknown }).ElurBridge = self;
    return self;
}

const textOp = (id: number, v: string): DisplayOp =>
    ({ op: "update-text", id, value: v }) as DisplayOp;
const ack = (n: number) =>
    (globalThis as { __elurCallHandlerWithString?: (n: string, v: string) => void })
        .__elurCallHandlerWithString!("__elur_commit_ack", String(n));

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as { ElurBridge?: unknown }).ElurBridge;
    delete (globalThis as Record<string, unknown>).__elurCallHandler;
    delete (globalThis as Record<string, unknown>).__elurCallHandlerWithString;
    delete (globalThis as Record<string, unknown>).__elurFlush;
});

describe("R4.1 — métricas del lane y tiempo JS vs cola", () => {
    it("opsSent/bytesSent/encodeMs/jsActiveMs por carril", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit(textOp(1, "a"));
        host.emit(textOp(1, "b"));   // latest-wins → 1 op post-coalesce
        host.emit({ op: "create-node", id: 2, type: "row" } as DisplayOp);
        bridge.fireFrame();

        const m = host.metrics();
        expect(m.commits).toBe(1);
        expect(m.emittedOps).toBe(3);
        expect(m.opsSent).toBe(2);          // post-coalesce
        // flushOps codifica en C++ — JS no ve bytes ni encode propio
        expect(m.bytesSent).toBe(0);
        expect(m.encodeMs).toBe(0);
        expect(m.jsActiveMs).toBeGreaterThanOrEqual(0);
        host.close();
    });

    it("carril JSON cuenta bytesSent y encodeMs en JS", () => {
        const flushed: string[] = [];
        (globalThis as { ElurBridge?: unknown }).ElurBridge = {
            requestFrame() { },
            flush(json: string) { flushed.push(json); },
        };
        const host = createEmbeddedHost({});
        host.emit(textOp(1, "hola"));
        (globalThis as { __elurCallHandler?: (n: string) => void })
            .__elurCallHandler!("__elur_frame");

        const m = host.metrics();
        expect(flushed).toHaveLength(1);
        expect(m.opsSent).toBe(1);
        expect(m.bytesSent).toBe(flushed[0].length);
        expect(m.encodeMs).toBeGreaterThanOrEqual(0);
        host.close();
    });

    it("queueWaitMs = primer emit → flush (reloj controlado)", () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const bridge = makeBridge();
        const host = createEmbeddedHost({});

        host.emit(textOp(1, "a"));           // firstEmitAt = 1000
        host.emit(textOp(2, "b"));
        vi.setSystemTime(1040);
        bridge.fireFrame();                  // flush a los 40ms

        const m = host.metrics();
        expect(m.queueWaitMs).toBe(40);
        // t0=1040, envío y sentAt marcados en el mismo instante
        expect(m.jsActiveMs).toBe(0);
        expect(m.opsSent).toBe(2);
        host.close();
    });

    it("send→ack = latencia de commit (ack acumulativo purga ≤n)", () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const bridge = makeBridge();
        const host = createEmbeddedHost({});

        host.emit(textOp(1, "a"));
        vi.setSystemTime(1010);
        bridge.fireFrame();                  // sentAt[1] = 1010
        host.emit(textOp(1, "b"));
        vi.setSystemTime(1030);
        bridge.fireFrame();                  // sentAt[2] = 1030

        vi.setSystemTime(1060);
        ack(2);                              // confirma 1 y 2
        const m = host.metrics();
        expect(m.ackSamples).toBe(1);        // solo el ack de 2 trae ts
        expect(m.ackLatencyAvgMs).toBe(30);  // 1060 − 1030
        expect(m.pendingAcks).toBe(0);
        host.close();
    });

    it("handlersInvoked cuenta solo handlers de app (no __elur_*)", () => {
        const bridge = makeBridge();
        let calls = 0;
        const host = createEmbeddedHost({ h1: () => calls++ });
        host.dispatchEvent("h1", "{}");
        host.dispatchEvent("h1", "{}");
        // Los internos (__elur_frame vía fireFrame, __elur_commit_ack)
        // no cuentan como handlers de app.
        host.emit(textOp(1, "x"));
        bridge.fireFrame();
        ack(1);
        expect(calls).toBe(2);
        expect(host.metrics().handlersInvoked).toBe(2);
        host.close();
    });
});

describe("R4.1 — ring de eventos y push exportable", () => {
    it("ring acotado a 64; el snapshot exporta la cola ≤16", () => {
        const host = createEmbeddedHost({});
        for (let i = 0; i < 70; i++) {
            host.suspend();
            host.resume();
        }
        const m = host.metrics();
        expect(m.events.length).toBe(16);    // cola exportada
        // Alternan suspend/resume — el último es resume
        expect(m.events[m.events.length - 1].ev).toBe("resume");
        for (const e of m.events) expect(e.t).toBeTypeOf("number");
        host.close();
    });

    it("push cada 1024 commits + reporte final al close()", () => {
        const lines: string[] = [];
        vi.spyOn(console, "log").mockImplementation((m?: unknown) => {
            const s = String(m);
            // el boot de sesión también loggea ([elur] runtime:…) —
            // solo cuenta el canal de métricas.
            if (s.startsWith("[metrics-js] ")) lines.push(s);
        });
        const bridge = makeBridge();
        const host = createEmbeddedHost({});

        for (let i = 0; i < 1024; i++) {
            host.emit(textOp(1, "v" + i));
            bridge.fireFrame();
        }
        expect(lines).toHaveLength(1);
        const snap = JSON.parse(lines[0].slice(13)) as { commits: number };
        expect(snap.commits).toBe(1024);

        host.close();
        expect(lines).toHaveLength(2);
        const fin = JSON.parse(lines[1].slice(13)) as {
            commits: number;
            events: Array<{ ev: string }>;
        };
        expect(fin.commits).toBe(1024);
        expect(fin.events[fin.events.length - 1].ev).toBe("close");
    });

    it("sin console.log el push no revienta (engine mínimo)", () => {
        vi.spyOn(console, "log").mockImplementation(() => { });
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit(textOp(1, "x"));
        bridge.fireFrame();
        expect(() => host.close()).not.toThrow();
    });
});

describe("R4.1 — gauges del reconciler bajo screen", () => {
    it("opts.gauges alimenta metrics().screen", () => {
        const host = createEmbeddedHost({}, {
            gauges: () => ({ nodes: 42, lists: 3, effects: 7 }),
        });
        const m = host.metrics();
        expect(m.screen).toEqual({ nodes: 42, lists: 3, effects: 7 });
        host.close();
    });

    it("sin gauges → screen = {} (no inventa ceros)", () => {
        const host = createEmbeddedHost({});
        expect(host.metrics().screen).toEqual({});
        host.close();
    });
});
