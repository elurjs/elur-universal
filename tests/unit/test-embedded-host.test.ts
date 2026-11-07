// @vitest-environment node
// F02: batching por frame — las ops no viajan por microtask; el commit
// ocurre en la frontera de frame (__elur_frame), un flush por frame.
import { describe, it, expect, afterEach, vi } from "vitest";
import { createEmbeddedHost, BRIDGE_ABI_VERSION } from "../../src/backends/native";
import { HOST_CALLS } from "../../src/backends/native/hostAbi";
import { signal } from "@elurjs/core/signals";
import { worklet, animate } from "../../src/animations";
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

describe("R2.4/R2.5 — outbound: latest-wins continuo + cota + métricas", () => {
    it("update-* del mismo nodo en un frame → una op merged", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({ op: "create-node", id: 2, type: "row" });
        // Dos updates de style en el mismo frame — latest-wins por clave
        host.emit({ op: "update-style", id: 2, style: { width: 10, opacity: 0.5 } });
        host.emit({ op: "update-style", id: 2, style: { width: 40 } });
        host.emit({ op: "update-text", id: 2, value: "v1" });
        host.emit({ op: "update-text", id: 2, value: "v2" });
        bridge.fireFrame();

        const ops = bridge.flushCalls[0].ops;
        expect(ops).toHaveLength(3);   // create + style merged + text latest
        expect(ops[1]).toEqual({
            op: "update-style", id: 2,
            style: { width: 40, opacity: 0.5 },   // merge por clave — opacity no se pierde
        });
        expect(ops[2]).toEqual({ op: "update-text", id: 2, value: "v2" });
        expect(host.metrics().coalescedOps).toBe(2);   // 2 merges (style + text)
    });

    it("ops estructurales nunca se coalescen ni descartan", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({ op: "create-node", id: 2, type: "row" });
        host.emit({ op: "create-node", id: 2, type: "row" });   // mismo id — se respeta
        host.emit({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
        host.emit({ op: "delete-node", id: 2 });
        host.emit({ op: "attach-event", id: 2, event: "press", handler: "h" });
        bridge.fireFrame();
        expect(bridge.flushCalls[0].ops).toHaveLength(5);
        expect(host.metrics().coalescedOps).toBe(0);
    });

    it("cota: emit nunca publica por cuenta — commit único en la frontera (U09)", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        for (let i = 0; i < 9000; i++) {
            host.emit({ op: "update-text", id: i + 100, value: `v${i}` });
        }
        const m = host.metrics();
        expect(m.droppedContinuous).toBe(0);
        // U09: sin overflow-flush — las 9000 ops esperan la frontera de
        // frame (un lote estructural nunca se publica a medias).
        const sent = bridge.flushCalls.reduce((n, c) => n + c.ops.length, 0);
        expect(sent).toBe(0);
        expect(m.depth).toBe(9000);
        bridge.fireFrame();
        const all = bridge.flushCalls.flatMap((c) => c.ops);
        const last = new Map<number, string>();
        for (const o of all) last.set((o as { id: number }).id, (o as { value: string }).value);
        expect(all.length).toBe(9000);
        expect(last.get(100)).toBe("v0");
        expect(last.get(9099)).toBe("v8999");
        expect(host.metrics().depth).toBe(0);
    });

    it("barrera: update-* no se fusiona a través de ops no-coalescibles", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        // Un attach-event entre dos update-props del MISMO nodo separa las
        // fusiones — mergear a través aplicaría props antes del attach (V04).
        host.emit({ op: "update-props", id: 2, changedProps: { as: "span" } });
        host.emit({ op: "attach-event", id: 2, event: "press", handler: "h" });
        host.emit({ op: "update-props", id: 2, changedProps: { title: "x" } });
        // Dentro del mismo tramo sí mergea (sin barrera entre medias)
        host.emit({ op: "update-props", id: 2, changedProps: { title: "y" } });
        bridge.fireFrame();
        const ops = bridge.flushCalls[0].ops;
        expect(ops.map((o) => o.op)).toEqual([
            "update-props", "attach-event", "update-props",
        ]);
        expect(ops[2]).toEqual({
            op: "update-props", id: 2, changedProps: { title: "y" },
        });
        expect(host.metrics().coalescedOps).toBe(1);   // solo el merge post-barrera
    });

    it("stall de acks difiere el flush; el ack lo libera (V04)", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        const ack = (n: number) =>
            (globalThis as { __elurCallHandlerWithString?: (n: string, v: string) => void })
                .__elurCallHandlerWithString!("__elur_commit_ack", String(n));

        host.emit({ op: "update-text", id: 1, value: "a" });
        bridge.fireFrame();                    // commit 1
        ack(1);                                // el host soporta acks

        // MAX_IN_FLIGHT commits sin confirmar
        for (let i = 0; i < 4; i++) {
            host.emit({ op: "update-text", id: 1, value: `b${i}` });
            bridge.fireFrame();
        }
        expect(host.metrics().pendingAcks).toBe(4);

        // Stall: el siguiente frame NO commitea — queda diferido al ack
        host.emit({ op: "update-text", id: 1, value: "last" });
        bridge.fireFrame();
        expect(host.metrics().pendingAcks).toBe(4);
        expect(host.metrics().deferredByAck).toBe(1);
        expect(host.metrics().depth).toBe(1);

        // El ack libera el commit pendiente con el estado final exacto
        ack(2);
        const last = bridge.flushCalls[bridge.flushCalls.length - 1]!;
        expect(last.ops).toEqual([{ op: "update-text", id: 1, value: "last" }]);
        expect(host.metrics().depth).toBe(0);
    });

    it("U09: overflow no elude MAX_IN_FLIGHT — stall sostenido + convergencia", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        const ack = (n: number) =>
            (globalThis as { __elurCallHandlerWithString?: (n: string, v: string) => void })
                .__elurCallHandlerWithString!("__elur_commit_ack", String(n));

        host.emit({ op: "update-text", id: 1, value: "a" });
        bridge.fireFrame();
        ack(1);
        // MAX_IN_FLIGHT commits sin confirmar → stall
        for (let i = 0; i < 4; i++) {
            host.emit({ op: "update-text", id: 1, value: `b${i}` });
            bridge.fireFrame();
        }
        expect(host.metrics().pendingAcks).toBe(4);
        const sentSoFar = bridge.flushCalls.length;

        // La ráfaga que antes disparaba el escape de overflow (8192)
        // ahora se queda en cola — el consumidor detenido no recibe nada.
        for (let i = 0; i < 9000; i++) {
            host.emit({ op: "update-text", id: i + 1000, value: `v${i}` });
        }
        bridge.fireFrame();
        expect(host.metrics().pendingAcks).toBe(4);
        expect(bridge.flushCalls.length).toBe(sentSoFar);

        // El ack libera: un solo commit converge al estado exacto.
        ack(2);
        expect(bridge.flushCalls.length).toBe(sentSoFar + 1);
        const last = bridge.flushCalls[bridge.flushCalls.length - 1]!;
        expect(last.ops.length).toBe(9000);
        expect(host.metrics().depth).toBe(0);
    });

    it("U09: cota dura → fallo explícito (closing), no cola ilimitada", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        // Sin acks ni frames el productor corre libre hasta la cota dura.
        for (let i = 0; i < 65536; i++) {
            host.emit({ op: "update-text", id: i + 1000, value: `v${i}` });
        }
        expect(host.state()).toBe("closing");
        expect(host.metrics().overflowFailed).toBe(1);
        // Trabajo posterior: descartado y contado — nunca toca el bridge.
        host.emit({ op: "update-text", id: 1, value: "x" });
        expect(host.metrics().droppedAfterClose).toBe(1);
        bridge.fireFrame();
        expect(bridge.flushCalls.length).toBe(0);
    });

    it("U09: list-update se fusiona por (id,key) — fields latest + removed ∪", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({
            op: "list-update", id: 7, key: "k1",
            fields: { likes: 1, img: "a" }, removed: ["tmp"],
        } as unknown as DisplayOp);
        host.emit({
            op: "list-update", id: 7, key: "k1",
            fields: { likes: 2, tmp: "b" }, removed: ["img"],
        } as unknown as DisplayOp);
        // Otra key del mismo list no se fusiona
        host.emit({
            op: "list-update", id: 7, key: "k2",
            fields: { likes: 9 }, removed: [],
        } as unknown as DisplayOp);
        bridge.fireFrame();
        const ops = bridge.flushCalls[0].ops;
        expect(ops).toHaveLength(2);
        // likes latest=2; tmp re-añadido sale de removed; img queda.
        expect(ops[0]).toEqual({
            op: "list-update", id: 7, key: "k1",
            fields: { likes: 2, img: "a", tmp: "b" }, removed: ["img"],
        });
        expect(host.metrics().coalescedOps).toBe(1);
    });

    it("U09: list-update no se fusiona a través de un splice (barrera)", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({
            op: "list-update", id: 7, key: "k1",
            fields: { likes: 1 }, removed: [],
        } as unknown as DisplayOp);
        host.emit({
            op: "list-splice", id: 7, index: 0, removeCount: 0, items: [],
        } as unknown as DisplayOp);
        host.emit({
            op: "list-update", id: 7, key: "k1",
            fields: { likes: 2 }, removed: [],
        } as unknown as DisplayOp);
        bridge.fireFrame();
        expect(bridge.flushCalls[0].ops).toHaveLength(3);
        expect(host.metrics().coalescedOps).toBe(0);
    });

    it("__elur_commit_ack actualiza pendingAcks (R2.3)", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({ op: "update-text", id: 5, value: "x" });
        bridge.fireFrame();
        host.emit({ op: "update-text", id: 5, value: "y" });
        bridge.fireFrame();
        expect(host.metrics().commits).toBe(2);
        expect(host.metrics().pendingAcks).toBe(2);

        // El host confirma el primer commit
        (globalThis as { __elurCallHandlerWithString?: (n: string, v: string) => void })
            .__elurCallHandlerWithString!("__elur_commit_ack", "1");
        expect(host.metrics().acked).toBe(1);
        expect(host.metrics().pendingAcks).toBe(1);
    });
});

describe("R3.4 — contrato de APIs del runtime embebido", () => {
    it("el host solo consulta la superficie declarada de ElurBridge", () => {
        // El bundle solo puede leer del host object los miembros de la
        // tabla normativa (hostAbi.ts, ADR-0172). Un acceso fuera del
        // contrato (typo, API nueva sin tabular) lanza — el runtime no
        // depende de APIs extra del host.
        const declared = new Set(HOST_CALLS.map((c) => c.name));
        const inner = makeBridge();
        const strict = new Proxy(inner, {
            get(t, p) {
                if (p in t) return (t as Record<string | symbol, unknown>)[p];
                if (declared.has(p as string)) return undefined;
                throw new Error(`ElurBridge.${String(p)} fuera del contrato`);
            },
        });
        (globalThis as { ElurBridge?: unknown }).ElurBridge = strict;

        const host = createEmbeddedHost({});
        host.emit({ op: "create-node", id: 1, type: "row" });
        host.emit({ op: "update-text", id: 1, value: "hola" });
        strict.fireFrame();

        expect(strict.flushCalls).toHaveLength(1);
        expect(strict.flushCalls[0].ops).toHaveLength(2);

        // Superficie nativa→JS instalada por el host
        expect(typeof (globalThis as Record<string, unknown>).__elurCallHandler).toBe("function");
        expect(typeof (globalThis as Record<string, unknown>).__elurCallHandlerWithString).toBe("function");
        expect(typeof (globalThis as Record<string, unknown>).__elurFlush).toBe("function");
    });

    it("bridge mínimo (solo flush, sin requestFrame/flushOps) funciona", async () => {
        const jsonFlushes: string[] = [];
        (globalThis as { ElurBridge?: unknown }).ElurBridge = {
            flush(json: string) { jsonFlushes.push(json); },
        };
        const host = createEmbeddedHost({});
        host.emit({ op: "create-node", id: 1, type: "row" });
        await tick();   // sin requestFrame → fallback microtask
        expect(jsonFlushes).toHaveLength(1);
        const frame = JSON.parse(jsonFlushes[0]) as { frame: number; ops: DisplayOp[] };
        expect(frame.ops).toEqual([{ op: "create-node", id: 1, type: "row" }]);
    });
});

describe("R7.3 — superficie de versiones del runtime", () => {
    it("versions() publica ir/dlAbi/nav del contrato vigente", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        const { IR_VERSION } = await import("../../src/ir/schema");
        const { DL_ABI_VERSION } = await import("../../src/transport/format");
        const { NAV_STATE_VERSION } = await import("../../src/router/types");
        const host = createEmbeddedHost({});
        const v = host.versions();
        expect(v.ir).toBe(IR_VERSION);
        expect(v.dlAbi).toBe(DL_ABI_VERSION);
        expect(v.nav).toBe(NAV_STATE_VERSION);
    });

    it("V15: engine no se infiere del global — sin declaración es 'unknown'", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        // vitest no expone ElurBridge ni declara engine: la respuesta
        // honesta es "unknown", no "quickjs" (la heurística HermesInternal
        // mentía bajo cualquier engine sin ese global — Bun/JSC/etc.).
        const v = createEmbeddedHost({}).versions();
        expect(v.engine).toBe("unknown");
        expect(v.caps).toEqual({
            flushJson: false,
            flushBinary: false,
            flushOps: false,
            requestFrame: false,
            nativeList: false,
            uiWorklet: false,
            skia: false,
            skiaTree: false,
            workletQuota: false,
            reportError: false,
        });
    });

    it("V15: engine declarado por opts tiene prioridad", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        expect(createEmbeddedHost({}, { engine: "hermes" }).versions().engine)
            .toBe("hermes");
        expect(createEmbeddedHost({}, { engine: "quickjs-ng" }).versions().engine)
            .toBe("quickjs-ng");
    });

    it("ADR-0182: versions() publica platform y sdui (handshake)", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        const { SDUI_VERSION } = await import("../../src/sdui/envelope");
        // Sin declaración: platform de la detección por globals (node en
        // vitest), sdui ausente = cliente IR plano.
        const plain = createEmbeddedHost({}).versions();
        expect(typeof plain.platform).toBe("string");
        expect(plain.sdui).toBeUndefined();
        // Declarada por el composition root (patrón engine).
        const v = createEmbeddedHost({}, { sdui: SDUI_VERSION }).versions();
        expect(v.sdui).toBe(SDUI_VERSION);
    });

    it("ADR-0187: threadModel se publica declarado; ausente → 'unknown'", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        expect(createEmbeddedHost({}).versions().threadModel).toBe("unknown");
        const g = globalThis as {
            ElurBridge?: { flush(json: string): void; threadModel?: string };
        };
        g.ElurBridge = { flush: () => { }, threadModel: "D" };
        try {
            expect(createEmbeddedHost({}).versions().threadModel).toBe("D");
        } finally {
            delete g.ElurBridge;
        }
        // Nunca se infiere del engine — la topología no se deduce.
        g.ElurBridge = { flush: () => { } };
        try {
            expect(createEmbeddedHost({}, { engine: "quickjs-ng" })
                .versions().threadModel).toBe("unknown");
        } finally {
            delete g.ElurBridge;
        }
    });

    it("V15: engine declarado por el bridge se publica tal cual", async () => {
        const { createEmbeddedHost } = await import("../../src/backends/native");
        const g = globalThis as {
            ElurBridge?: {
                flush(json: string): void;
                flushBinary?(b: ArrayBuffer): void;
                engine?: string;
            };
        };
        g.ElurBridge = { flush: () => { }, engine: "quickjs-ng" };
        try {
            const v = createEmbeddedHost({}).versions();
            expect(v.engine).toBe("quickjs-ng");
            // caps se leen del bridge real — flush presente, resto no.
            expect(v.caps.flushJson).toBe(true);
            expect(v.caps.flushBinary).toBe(false);
            expect(v.caps.requestFrame).toBe(false);
        } finally {
            delete g.ElurBridge;
        }
    });
});

describe("V13 — sesión embebida: init/active/suspended/closing/closed", () => {
    it("arranca en active; emit tras close es no-op contado", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        expect(host.state()).toBe("active");

        host.close();
        expect(host.state()).toBe("closed");
        host.close();   // idempotente
        expect(host.state()).toBe("closed");

        host.emit({ op: "create-node", id: 1, type: "row" });
        host.dispatchEvent("h1", "{}");
        expect(host.metrics().droppedAfterClose).toBe(2);
        expect(bridge.flushCalls).toHaveLength(0);
    });

    it("close borra los globals __elur_* — sin herencia entre sesiones", () => {
        const g = globalThis as Record<string, unknown>;
        makeBridge();
        const host = createEmbeddedHost({});
        expect(g.__elurCallHandler).toBeDefined();
        host.close();
        expect(g.__elurCallHandler).toBeUndefined();
        expect(g.__elurCallHandlerWithString).toBeUndefined();
        expect(g.__elurFlush).toBeUndefined();
    });

    it("suspended pausa el frame source; resume rearma y vacía en frame", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.suspend();
        expect(host.state()).toBe("suspended");

        host.emit({ op: "update-text", id: 1, value: "en background" });
        expect(bridge.frameRequests).toBe(0);   // sin frames en background
        expect(bridge.flushCalls).toHaveLength(0);

        host.resume();
        expect(host.state()).toBe("active");
        // U11: resume no hace bypass — rearma la frontera de frame.
        expect(bridge.frameRequests).toBe(1);
        expect(bridge.flushCalls).toHaveLength(0);
        bridge.fireFrame();
        expect(bridge.flushCalls).toHaveLength(1);
        expect(bridge.flushCalls[0].ops[0]).toMatchObject({
            op: "update-text", value: "en background",
        });
    });

    it("U11: __elur_frame bajo suspensión se consume sin cbs ni flush", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        host.emit({ op: "update-text", id: 1, value: "a" });
        host.suspend();
        // Un vsync tardío llega suspendido: se consume el frame (no queda
        // programado) pero no corre cbs ni commitea — nada se pierde.
        bridge.fireFrame();
        expect(bridge.flushCalls).toHaveLength(0);
        expect(host.metrics().depth).toBe(1);
        // Emit en suspensión sigue sin pedir frames.
        host.emit({ op: "update-text", id: 1, value: "b" });
        expect(bridge.frameRequests).toBe(1); // solo el primero
        host.resume();
        expect(bridge.frameRequests).toBe(2);
        bridge.fireFrame();
        expect(bridge.flushCalls).toHaveLength(1);
        expect(bridge.flushCalls[0].ops[0]).toMatchObject({ value: "b" });
        host.close();
    });

    it("U11: worklet aparcado bajo suspensión — el runner no pide vsync", () => {
        const bridge = makeBridge();
        const host = createEmbeddedHost({});
        const s = signal(0);
        const seen: number[] = [];
        const wk = worklet((t: number) => { s.value = t; seen.push(t); });
        animate(wk, { duration: 1000, iterations: -1, easing: "linear" });
        expect(bridge.frameRequests).toBe(1);   // runner pidió su frame
        bridge.fireFrame();                      // tick 1 — re-pide
        expect(bridge.frameRequests).toBe(2);
        const ticksOnSuspend = seen.length;

        host.suspend();
        bridge.fireFrame();                      // tardío → cb aparcado
        expect(bridge.frameRequests).toBe(2);    // sin re-request
        expect(seen.length).toBe(ticksOnSuspend);

        host.resume();
        expect(bridge.frameRequests).toBe(3);    // resume rearma
        bridge.fireFrame();
        expect(seen.length).toBeGreaterThan(ticksOnSuspend);
        host.close();
    });

    it("__elur_suspend/resume/close via dispatchEvent (ciclo de vida nativo)", () => {
        makeBridge();
        const host = createEmbeddedHost({});
        host.dispatchEvent("__elur_suspend");
        expect(host.state()).toBe("suspended");
        host.dispatchEvent("__elur_resume");
        expect(host.state()).toBe("active");
        host.dispatchEvent("__elur_close");
        expect(host.state()).toBe("closed");
    });
});

describe("ADR-0172 — identidad y protocolo del host", () => {
    it("bridgeAbi declarado ≠ BRIDGE_ABI_VERSION → createEmbeddedHost lanza", () => {
        const b = makeBridge() as BridgeMock & { bridgeAbi?: number };
        b.bridgeAbi = BRIDGE_ABI_VERSION + 1;
        expect(() => createEmbeddedHost({})).toThrow(/bridgeAbi/);
        expect((globalThis as Record<string, unknown>).__elurCallHandler).toBeUndefined();
    });

    it("bridgeAbi vigente o ausente arranca y versions() lo publica", () => {
        const b = makeBridge() as BridgeMock & { bridgeAbi?: number };
        expect(createEmbeddedHost({}).versions().hostBridgeAbi).toBeNull();
        b.bridgeAbi = BRIDGE_ABI_VERSION;
        expect(createEmbeddedHost({}).versions().hostBridgeAbi).toBe(BRIDGE_ABI_VERSION);
    });

    it("payload JSON inválido en canal reservado: se cuenta y se loguea, no se traga", () => {
        makeBridge();
        const host = createEmbeddedHost({});
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const call = (globalThis as {
            __elurCallHandlerWithString?: (n: string, v: string) => void;
        }).__elurCallHandlerWithString!;
        call("__elur_module_result", "{\"callId\":1,\"ok\":true,\"data\":\"a\tb\"}");
        call("__elur_module_event", "no-json");
        call("__elur_module_result", "{\"callId\":2,\"ok\":true,\"data\":{}}");
        expect(host.metrics().hostProtocolErrors).toBe(2);
        expect(err).toHaveBeenCalledTimes(2);
        expect(String(err.mock.calls[0][0])).toContain("__elur_module_result");
        err.mockRestore();
    });
});
