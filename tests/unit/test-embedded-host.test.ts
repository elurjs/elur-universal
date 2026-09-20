// @vitest-environment node
// F02: batching por frame — las ops no viajan por microtask; el commit
// ocurre en la frontera de frame (__elur_frame), un flush por frame.
import { describe, it, expect, afterEach } from "vitest";
import { createEmbeddedHost } from "../../src/backends/android";
import type { DisplayOp } from "../../src/transport/format";

type BridgeMock = {
    flushCalls: Array<{ frame: number; ops: DisplayOp[] }>;
    frameRequests: number;
    requestFrame(): void;
    flushOps(frame: number, ops: DisplayOp[]): void;
    fireFrame(): void;
};

function makeBridge(): BridgeMock {
    const self: BridgeMock = {
        flushCalls: [],
        frameRequests: 0,
        requestFrame() { self.frameRequests++; },
        flushOps(frame, ops) { self.flushCalls.push({ frame, ops }); },
        fireFrame() {
            (globalThis as { __elurCallHandler?: (n: string) => void })
                .__elurCallHandler!("__elur_frame");
        },
    };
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

describe("F02 — EmbeddedHost: commit por frame, no por microtask", () => {
    it("ops se acumulan hasta __elur_frame: un solo flush ordenado", async () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        const ops: DisplayOp[] = [
            { op: "create-node", id: 2, type: "column" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "update-text", id: 2, value: "hola" },
        ];
        for (const o of ops) host.emit(o);

        // Microtasks drenadas sin frame: NO debe haber flush todavía
        await tick();
        expect(bridge.flushCalls.length).toBe(0);
        // Un solo requestFrame por batch (no uno por op)
        expect(bridge.frameRequests).toBe(1);

        // La frontera de frame commitea todas las ops en orden
        bridge.fireFrame();
        expect(bridge.flushCalls.length).toBe(1);
        expect(bridge.flushCalls[0].ops).toEqual(ops);

        // Tras el commit, el próximo emit pide un frame nuevo
        host.emit({ op: "update-text", id: 2, value: "dos" });
        expect(bridge.frameRequests).toBe(2);
        bridge.fireFrame();
        expect(bridge.flushCalls.length).toBe(2);
        expect(bridge.flushCalls[1].ops).toEqual([
            { op: "update-text", id: 2, value: "dos" },
        ]);
    });

    it("__elurFlush (pull nativo) sigue commiteando lo pendiente", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({ op: "create-node", id: 3, type: "row" });
        (globalThis as { __elurFlush?: () => void }).__elurFlush!();
        expect(bridge.flushCalls.length).toBe(1);
        expect(bridge.flushCalls[0].ops).toEqual([
            { op: "create-node", id: 3, type: "row" },
        ]);
        // El frame posterior no re-envía nada (pending ya drenado)
        bridge.fireFrame();
        expect(bridge.flushCalls.length).toBe(1);
    });
});
