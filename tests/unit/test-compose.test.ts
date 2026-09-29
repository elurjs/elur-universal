// Composición de animaciones (ADR-0089 §sequence): chainAnimation como
// fallback JS — orden de tramos, iteraciones, cancelación a mitad de
// tramo — y delegación de withSequence/withRepeat al runner instalado.
// DOM-free (el frame source es manual).

import { describe, expect, it } from "vitest";
import { signal } from "@elurjs/core/signals";
import { worklet } from "../../src/animations/worklet";
import {
    createMainThreadRunner,
    setWorkletRunner,
    type AnimationHandle,
    type WorkletRunner,
} from "../../src/animations/runner";
import {
    chainAnimation,
    withRepeat,
    withSequence,
} from "../../src/animations/compose";

function manualRunner() {
    const cbs: Array<(t: number) => void> = [];
    const runner = createMainThreadRunner((cb) => cbs.push(cb));
    return {
        runner,
        fire: (t: number) => {
            const q = cbs.splice(0);
            for (const cb of q) cb(t);
        },
    };
}

const flushMicro = () => Promise.resolve().then(() => { });

const fakeHandle = (): AnimationHandle => ({
    finished: Promise.resolve(),
    cancel() { },
});

describe("chainAnimation (fallback JS — ADR-0089 §sequence)", () => {
    it("corre los tramos en serie: leg2 arranca al done de leg1", async () => {
        const s = signal(0);
        const wk1 = worklet((t) => { s.value = 100 * t; }, { signals: { s } });
        const wk2 = worklet((t) => { s.value = 100 + 100 * t; }, { signals: { s } });
        const fb = manualRunner();
        const h = chainAnimation(fb.runner, [
            { kind: "animate", wk: wk1, timing: { duration: 100, easing: "linear" } },
            { kind: "animate", wk: wk2, timing: { duration: 100, easing: "linear" } },
        ]);
        fb.fire(0); fb.fire(50);
        expect(s.value).toBe(50);                      // leg1 a la mitad
        fb.fire(100);                                  // leg1 done → microtask arma leg2
        expect(s.value).toBe(100);
        await flushMicro();
        fb.fire(150); fb.fire(250);                    // leg2 de 0→1 en su propio reloj
        await expect(h.finished).resolves.toBeUndefined();
        expect(s.value).toBe(200);
    });

    it("iterations: la secuencia entera se reinicia", async () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const fb = manualRunner();
        const h = chainAnimation(fb.runner, [
            { kind: "animate", wk, timing: { duration: 100 } },
        ], 2);
        fb.fire(0); fb.fire(100);                      // iteración 1 agotada
        await flushMicro();                            // iteración 2 arranca
        fb.fire(150); fb.fire(250);
        await expect(h.finished).resolves.toBeUndefined();
    });

    it("iterations=-1 no resuelve nunca; cancel() corta el tramo vivo", async () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const fb = manualRunner();
        const h = chainAnimation(fb.runner, [
            { kind: "animate", wk, timing: { duration: 100 } },
        ], -1);
        fb.fire(0); fb.fire(50);
        h.cancel();
        await expect(h.finished).rejects.toThrow("cancelled");
        const v = s.value;
        await flushMicro();
        fb.fire(200); fb.fire(400);                    // la cadena está muerta
        expect(s.value).toBe(v);
    });

    it("iterations=0 resuelve sin ejecutar ningún tramo", async () => {
        const s = signal(7);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const fb = manualRunner();
        const h = chainAnimation(fb.runner, [{ kind: "animate", wk }], 0);
        await expect(h.finished).resolves.toBeUndefined();
        expect(s.value).toBe(7);
    });

    it("tramo spring dentro de la cadena corre por runner.spring", async () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const fb = manualRunner();
        const h = chainAnimation(fb.runner, [
            { kind: "animate", wk, timing: { duration: 100 } },
            { kind: "spring", signal: s, to: 42, config: { stiffness: 500, damping: 40 } },
        ]);
        fb.fire(0); fb.fire(100);                      // leg1 done → s=1
        await flushMicro();
        for (let t = 150; t < 1500; t += 16) fb.fire(t); // spring → asienta en 42
        await expect(h.finished).resolves.toBeUndefined();
        expect(s.value).toBe(42);
    });
});

describe("withSequence/withRepeat — selección de vía", () => {
    it("runner con sequence() → delega la composición entera", () => {
        const calls: Array<[number, number]> = [];
        const fake: WorkletRunner = {
            animate: () => fakeHandle(),
            spring: () => fakeHandle(),
            schedule: () => { },
            sequence: (steps, iters) => {
                calls.push([steps.length, iters ?? 1]);
                return fakeHandle();
            },
        };
        setWorkletRunner(fake);
        try {
            const s = signal(0);
            const wk = worklet((t) => { s.value = t; }, { signals: { s } });
            withSequence([
                { kind: "animate", wk },
                { kind: "spring", signal: s, to: 0 },
            ], 2);
            expect(calls).toEqual([[2, 2]]);
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("runner sin sequence() → cadena JS sobre animate/spring", async () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = 10 * t; }, { signals: { s } });
        const fb = manualRunner();                     // sin sequence → chain
        setWorkletRunner(fb.runner);
        try {
            const h = withSequence([
                { kind: "animate", wk, timing: { duration: 100, easing: "linear" } },
            ]);
            fb.fire(0); fb.fire(100);
            await expect(h!.finished).resolves.toBeUndefined();
            expect(s.value).toBe(10);
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("withRepeat sobre tramo animate → timing.iterations (un solo animate)", () => {
        const seen: Array<{ iterations?: number }> = [];
        const fake: WorkletRunner = {
            animate: (_wk, timing) => { seen.push(timing ?? {}); return fakeHandle(); },
            spring: () => fakeHandle(),
            schedule: () => { },
        };
        setWorkletRunner(fake);
        try {
            const s = signal(0);
            const wk = worklet((t) => { s.value = t; }, { signals: { s } });
            withRepeat({ kind: "animate", wk, timing: { duration: 50 } }, 4);
            expect(seen.length).toBe(1);
            expect(seen[0].iterations).toBe(4);
        } finally {
            setWorkletRunner(undefined);
        }
    });
});
