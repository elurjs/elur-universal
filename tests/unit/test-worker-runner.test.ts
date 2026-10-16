// @vitest-environment jsdom
// WorkerRunner web (ADR-0189): los worklets elegibles (src literal, sin
// import(), capturas declaradas) corren en un Worker dedicado con
// watchdog de CPU; el resto cae al MainThreadRunner interno — fallback
// declarado, nunca silencioso. El prelude corre en un realm vm real
// (sus intrínsecos envenenados no contaminan vitest); el transporte se
// modela por microtasks — el protocolo reg/tick/writes es el real.

import vm from "node:vm";
import { describe, it, expect, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import {
    createWorkerRunner, WORKLET_WORKER_SRC,
    type WorkerLike,
} from "../../src/backends/web/workerRunner";
import { createMainThreadRunner } from "../../src/animations/runner";
import { worklet } from "../../src/animations/worklet";
import { materializeWorklets } from "../../src/sdui/worklets";

const flush = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function manualFrames() {
    const pending: Array<(now: number) => void> = [];
    let now = 0;
    return {
        request: (cb: (n: number) => void) => { pending.push(cb); },
        pump(advanceMs = 16) {
            now += advanceMs;
            for (const cb of pending.splice(0)) cb(now);
        },
        get queued() { return pending.length; },
    };
}

/** Worker con el prelude real: corre en un contexto vm separado para
 *  que el lockdown (ctores envenenados, globals borrados, intrínsecos
 *  congelados) actúe sobre intrínsecos propios y no sobre los de
 *  vitest. Los mensajes viajan por microtask, como MessageChannel. */
class VmWorker implements WorkerLike {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    terminated = false;
    private sandbox: Record<string, unknown>;
    constructor() {
        const self = this;
        this.sandbox = {
            postMessage(m: unknown) {
                queueMicrotask(() => {
                    if (!self.terminated) self.onmessage?.({ data: m });
                });
            },
        };
        vm.runInContext(WORKLET_WORKER_SRC, vm.createContext(this.sandbox));
    }
    postMessage(m: unknown) {
        queueMicrotask(() => {
            if (this.terminated) return;
            const h = this.sandbox.onmessage as
                ((ev: { data: unknown }) => void) | undefined;
            h?.({ data: m });
        });
    }
    terminate() { this.terminated = true; }
}

/** Worker que acepta mensajes pero jamás responde — un batch de tick
 *  queda in-flight y la watchdog debe matarlo. */
class HungWorker implements WorkerLike {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    terminated = false;
    postMessage() { /* colgado */ }
    terminate() { this.terminated = true; }
}

describe("WorkerRunner — protocolo worker", () => {
    it("conduce el worklet en el worker y aplica los writes a la signal", async () => {
        const frames = manualFrames();
        const worker = new VmWorker();
        const runner = createWorkerRunner(frames.request, {
            workerFactory: () => worker,
        });
        const x = signal(0);
        const wk = worklet((t) => { x.value = t * 100; },
            { signals: { x } });
        const h = runner.animate(wk, { duration: 100, easing: "linear" });
        frames.pump(0);
        await flush();
        frames.pump(50);
        await flush();
        expect(x.value).toBeCloseTo(50, 5);
        frames.pump(60);   // t=110 > duration → termina
        await flush();
        await expect(h.finished).resolves.toBeUndefined();
        // El job final (p=1) viaja en el batch aunque la animación ya
        // resolvió — su write aterriza vía pendingFinal, no se descarta.
        expect(x.value).toBeCloseTo(100, 5);
        expect(worker.terminated).toBe(false);
    });

    it("watchdog: un batch sin respuesta en budgetMs termina el worker y rechaza", async () => {
        const frames = manualFrames();
        const hung = new HungWorker();
        const runner = createWorkerRunner(frames.request, {
            workerFactory: () => hung, budgetMs: 20,
        });
        const x = signal(0);
        const wk = worklet((t) => { x.value = t; }, { signals: { x } });
        const h = runner.animate(wk, { duration: 1000 });
        const rejected = expect(h.finished).rejects.toThrow("cpu quota");
        frames.pump(0);
        await sleep(60);
        await rejected;
        expect(hung.terminated).toBe(true);
    });

    it("tras un kill el siguiente animate() re-crea el worker", async () => {
        const frames = manualFrames();
        const workers: VmWorker[] = [];
        let hungOnce = true;
        const runner = createWorkerRunner(frames.request, {
            budgetMs: 20,
            workerFactory: () =>
                hungOnce ? new HungWorker() as WorkerLike
                    : (workers.push(new VmWorker()),
                        workers[workers.length - 1]),
        });
        const x = signal(0);
        const bad = runner.animate(
            worklet((t) => { x.value = t; }, { signals: { x } }),
            { duration: 1000 });
        const rejected = expect(bad.finished).rejects.toThrow("cpu quota");
        frames.pump(0);
        await sleep(60);
        await rejected;
        hungOnce = false;
        const good = runner.animate(
            worklet((t) => { x.value = t * 10; }, { signals: { x } }),
            { duration: 50, easing: "linear" });
        frames.pump(0);
        await flush();
        frames.pump(25);
        await flush();
        expect(x.value).toBeCloseTo(5, 5);
        frames.pump(40);
        await flush();
        await expect(good.finished).resolves.toBeUndefined();
        expect(workers.length).toBe(1);
    });

    it("cancel rechaza y des-registra la fn en el worker", async () => {
        const frames = manualFrames();
        const worker = new VmWorker();
        const runner = createWorkerRunner(frames.request, {
            workerFactory: () => worker,
        });
        const x = signal(0);
        const wk = worklet((t) => { x.value = t; }, { signals: { x } });
        const h = runner.animate(wk, { duration: 1000 });
        frames.pump(0);
        await flush();
        h.cancel();
        await expect(h.finished).rejects.toThrow("cancelled");
    });
});

describe("WorkerRunner — elegibilidad y fallback declarado", () => {
    it("src no literal (IIFE) cae al MainThreadRunner sin tocar el worker", async () => {
        const frames = manualFrames();
        const factory = vi.fn(() => new VmWorker());
        const runner = createWorkerRunner(frames.request, {
            workerFactory: factory,
        });
        const x = signal(0);
        // fn viva correcta + src inyectado no literal: la elegibilidad
        // se juzga sobre el src, el fallback corre la fn.
        const wk = worklet((t) => { x.value = t; }, {
            signals: { x },
            __src: "(function(){ return t => { x.value = t }; })()",
        });
        const h = runner.animate(wk, { duration: 100, easing: "linear" });
        frames.pump(0);    // prime — startAt se fija aquí, elapsed 0
        frames.pump(50);
        expect(x.value).toBeGreaterThan(0);
        frames.pump(60);
        await expect(h.finished).resolves.toBeUndefined();
        expect(factory).not.toHaveBeenCalled();
    });

    it("src con import() cae al fallback (canal de carga vedado)", async () => {
        const frames = manualFrames();
        const factory = vi.fn(() => new VmWorker());
        const runner = createWorkerRunner(frames.request, {
            workerFactory: factory,
        });
        const x = signal(0);
        const wk = worklet((t) => { x.value = t; }, {
            signals: { x },
            __src: "t => { import('data:text/javascript,1'); x.value = t; }",
        });
        const h = runner.animate(wk, { duration: 60 });
        frames.pump(0);
        frames.pump(70);
        await expect(h.finished).resolves.toBeUndefined();
        expect(factory).not.toHaveBeenCalled();
    });

    it("worklet con capturas por closure (__mainCaptures) cae al fallback", async () => {
        const frames = manualFrames();
        const factory = vi.fn(() => new VmWorker());
        const runner = createWorkerRunner(frames.request, {
            workerFactory: factory,
        });
        const x = signal(0);
        const y = signal(0);
        const wk = worklet((t) => { y.value = t; }, {
            signals: { x }, __mainCaptures: ["y"],
        });
        const h = runner.animate(wk, { duration: 60 });
        frames.pump(0);
        frames.pump(30);
        expect(y.value).toBeGreaterThan(0);
        frames.pump(40);
        await expect(h.finished).resolves.toBeUndefined();
        expect(factory).not.toHaveBeenCalled();
    });

    it("Worker no disponible: warn una vez + fallback al hilo principal", async () => {
        const frames = manualFrames();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const runner = createWorkerRunner(frames.request, {
            workerFactory: () => { throw new Error("CSP worker-src"); },
        });
        const x = signal(0);
        const wk = worklet((t) => { x.value = t; }, { signals: { x } });
        const h1 = runner.animate(wk, { duration: 60 });
        frames.pump(0);
        frames.pump(30);
        expect(x.value).toBeGreaterThan(0);
        frames.pump(40);
        await expect(h1.finished).resolves.toBeUndefined();
        // El fallo de spawn no se reintenta por worklet: un warn por
        // montaje y el siguiente animate() ya ni lo intenta.
        const h2 = runner.animate(wk, { duration: 60 });
        frames.pump(0);
        frames.pump(70);
        await expect(h2.finished).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});

describe("MainThreadRunner — cuota arm/disarm (ADR-0188)", () => {
    it("arma antes de la fn y desarma después, por tick", () => {
        const frames = manualFrames();
        const calls: string[] = [];
        const quota = {
            arm: vi.fn(() => calls.push("arm")),
            disarm: vi.fn(() => calls.push("disarm")),
        };
        const runner = createMainThreadRunner(frames.request, quota);
        const x = signal(0);
        const wk = worklet((t) => { x.value = t; calls.push("fn"); },
            { signals: { x } });
        runner.animate(wk, { duration: 100 });
        frames.pump(16);
        frames.pump(16);
        expect(calls.slice(0, 3)).toEqual(["arm", "fn", "disarm"]);
        expect(quota.arm.mock.calls.length)
            .toBe(quota.disarm.mock.calls.length);
    });

    it("__elurInterruptRecovery se instala solo con cuota y expulsa la animación in-flight", async () => {
        const g = globalThis as Record<string, unknown>;
        delete g.__elurInterruptRecovery;
        const frames = manualFrames();
        // El interrupt solo golpea al worklet en vuelo — la primera
        // llamada a arm() lanza, las siguientes pasan.
        let armCalls = 0;
        const quota = {
            arm: vi.fn(() => {
                if (++armCalls === 1) throw new Error("interrupted");
            }),
            disarm: vi.fn(),
        };
        const runner = createMainThreadRunner(frames.request, quota);
        expect(typeof g.__elurInterruptRecovery).toBe("function");
        const x = signal(0);
        const bad = runner.animate(
            worklet((t) => { x.value = t; }, { signals: { x } }),
            { duration: 1000 });
        const badRejected = expect(bad.finished).rejects.toThrow();
        const y = signal(0);
        const good = runner.animate(
            worklet((t) => { y.value = t; }, { signals: { y } }),
            { duration: 100 });
        frames.pump(0);
        // La víctima quedó rechazada por el throw; in-flight marcado —
        // la recuperación lo expulsa y re-arma el frame para la hermana.
        await badRejected;
        (g.__elurInterruptRecovery as () => void)();
        frames.pump(50);
        frames.pump(60);
        await expect(good.finished).resolves.toBeUndefined();
        expect(y.value).toBeGreaterThan(0);
        delete g.__elurInterruptRecovery;
    });
});

describe("frontera de compilación — ident de captura", () => {
    it("capture con local no-identificador rechaza (param-list injection)", () => {
        const { worklets, diagnostics } = materializeWorklets({
            w: {
                src: "t => s.value = t",
                capture: { "a);evil(//": "sig1" },
            },
        }, { sig1: signal(0) });
        expect(worklets.w).toBeUndefined();
        expect(diagnostics.some((d) =>
            d.rule === "sdui.worklet.signal")).toBe(true);
    });
});
