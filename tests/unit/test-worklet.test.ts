// @vitest-environment jsdom
// Worklets (ADR-0025): contrato worklet()/animate() + MainThreadRunner
// con frame source manual + azúcar @evento.worklet en ui``.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createWebApplier } from "../../src/backends/web";
import {
    worklet, isWorklet, animate, createMainThreadRunner,
    setWorkletRunner, toWorkletSpec,
} from "../../src/animations";
import type { Worklet } from "../../src/animations";

/** Frame source manual: pump() dispara un tick con `now` controlado. */
function manualFrames() {
    let cb: ((now: number) => void) | null = null;
    let now = 0;
    return {
        request: (c: (n: number) => void) => { cb = c; },
        pump(advanceMs = 16) {
            now += advanceMs;
            const c = cb; cb = null;
            c?.(now);
        },
        get pending() { return cb !== null; },
    };
}

describe("worklet() contrato (ADR-0025)", () => {
    it("guarda fn vivo + src serializable + captura explícita", () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        expect(isWorklet(wk)).toBe(true);
        expect(wk.src).toContain("s.value");
        expect(wk.signals.s).toBe(s);
        expect(isWorklet(() => { })).toBe(false);
        expect(isWorklet(null)).toBe(false);
    });

    it("toWorkletSpec resuelve capture a nombres del registry ui``", () => {
        const s = signal(0);
        ui`<text style=${{ opacity: s }}>x</text>`;   // registra s → "sN"
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const spec = toWorkletSpec(wk, { duration: 200 });
        expect(spec.src).toBe(wk.src);
        expect(spec.capture.s).toMatch(/^s\d+$/);    // nombre canónico, no "s"
        expect(spec.timing).toEqual({ duration: 200 });
    });
});

describe("MainThreadRunner", () => {
    it("animate() conduce fn por frame con easing y termina", () => {
        const frames = manualFrames();
        const runner = createMainThreadRunner(frames.request);
        const seen: number[] = [];
        const wk = worklet((t) => { seen.push(t); });
        const h = runner.animate(wk, { duration: 100, easing: "linear" });
        frames.pump(0);           // t=0
        frames.pump(50);          // t=0.5
        frames.pump(50);          // t=1 → fin
        expect(seen).toEqual([0, 0.5, 1]);
        expect(frames.pending).toBe(false);          // runner paró solo
        return h.finished;
    });

    it("iterations:-1 sigue pidiendo frames hasta cancel", () => {
        const frames = manualFrames();
        const runner = createMainThreadRunner(frames.request);
        const wk = worklet(() => { });
        const h = runner.animate(wk, { duration: 50, iterations: -1, easing: "linear" });
        for (let i = 0; i < 5; i++) frames.pump(50);
        expect(frames.pending).toBe(true);           // sigue vivo
        h.cancel();
        return h.finished.then(
            () => { throw new Error("debió rechazar"); },
            (e: Error) => expect(e.message).toContain("cancel"),
        );
    });

    it("direction:alternate invierte en iteraciones impares", () => {
        const frames = manualFrames();
        const runner = createMainThreadRunner(frames.request);
        const seen: number[] = [];
        const wk = worklet((t) => { seen.push(t); });
        runner.animate(wk, { duration: 100, iterations: 2, direction: "alternate", easing: "linear" });
        frames.pump(0);           // iter 0 → t=0
        frames.pump(50);          // t=0.5
        frames.pump(50);          // t=1 → fin iter 0, arranca iter 1
        frames.pump(50);          // iter 1 invertida: 1-0.5 = 0.5
        frames.pump(50);          // invertida al final: 1-1 = 0
        expect(seen).toEqual([0, 0.5, 1, 0.5, 0]);
    });

    it("writes del worklet fluyen por reconciler → ops batcheadas", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const opacity = signal(0);
            const { document: ir, signals, handlers } =
                ui`<text style=${{ opacity }}>hola</text>`;
            const ops: unknown[] = [];
            createReconciler({ ir, signals, emit: (op) => ops.push(op) } as never);
            const wk = worklet((t) => { opacity.value = t; }, { signals: { opacity } });
            animate(wk, { duration: 100, easing: "linear" });
            frames.pump(0);
            frames.pump(50);
            const updates = (ops as { op: string; style?: Record<string, unknown> }[])
                .filter((o) => o.op === "update-style");
            expect(updates.length).toBeGreaterThan(0);
            expect(updates[updates.length - 1].style).toEqual({ opacity: 0.5 });
        } finally {
            setWorkletRunner(undefined);
        }
    });
});

describe("@evento.worklet (ui``)", () => {
    it("fuerza class continuous + kind worklet en el descriptor", () => {
        const wk = worklet((pos) => { void pos; });
        const { document: ir } = ui`<scroll-view @scroll.worklet=${wk}/>`;
        const ev = ir.root.events!.scroll;
        expect(ev.class).toBe("continuous");
        expect(ir.handlers![ev.handler].kind).toBe("worklet");
    });

    it("handler plano con .worklet también marca kind worklet", () => {
        const { document: ir } = ui`<scroll-view @scroll.worklet=${() => { }}/>`;
        const ev = ir.root.events!.scroll;
        expect(ir.handlers![ev.handler].kind).toBe("worklet");
        expect(ev.class).toBe("continuous");
    });

    it("@evento sin modificador sigue siendo kind js", () => {
        const { document: ir } = ui`<button @press=${() => { }}/>`;
        const ev = ir.root.events!.press;
        expect(ir.handlers![ev.handler].kind).toBe("js");
    });

    it("worklet handler despacha con payload (MainThreadRunner semantics)", () => {
        let got: unknown = null;
        const wk = worklet((p) => { got = p; });
        const { document: ir, handlers } = ui`<scroll-view @scroll.worklet=${wk}/>`;
        const name = ir.root.events!.scroll.handler;
        handlers[name]("42");
        expect(got).toBe("42");
    });
});
