// @vitest-environment jsdom
// Worklets (ADR-0025): contrato worklet()/animate() + MainThreadRunner
// con frame source manual + azúcar @evento.worklet en ui``.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createWebApplier } from "../../src/backends/web";
import {
    worklet, isWorklet, animate, withSpring, createMainThreadRunner,
    setWorkletRunner, toWorkletSpec,
} from "../../src/animations";
import type { DisplayOp } from "../../src/transport/format";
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

    it("withSpring converge al destino con overshoot (sub-amortiguado)", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const x = signal(0);
            withSpring(x, 100, { stiffness: 170, damping: 10 });
            let max = 0;
            for (let i = 0; i < 400 && frames.pending; i++) {
                frames.pump(16);
                if (x.value > max) max = x.value;
            }
            expect(x.value).toBe(100);            // reposo exacto al asentarse
            expect(max).toBeGreaterThan(100);     // overshoot real (damping < crítico)
            expect(frames.pending).toBe(false);   // terminó solo
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("withSpring sin runner → salto instantáneo (fallback SSR)", () => {
        setWorkletRunner(undefined);
        const raf = (globalThis as any).requestAnimationFrame;
        (globalThis as any).requestAnimationFrame = undefined;  // anula lazy
        try {
            const x = signal(5);
            const h = withSpring(x, 42);
            expect(x.value).toBe(42);
            expect(h).toBeUndefined();
        } finally {
            (globalThis as any).requestAnimationFrame = raf;
        }
    });

    it("spring cancel detiene la integración", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const x = signal(0);
            const h = withSpring(x, 100)!;
            frames.pump(16); frames.pump(16);
            const mid = x.value;
            h!.cancel();
            const frozen = x.value;
            frames.pump(16); frames.pump(16);
            expect(x.value).toBe(frozen);
            expect(mid).not.toBe(100);
            return h!.finished.then(
                () => { throw new Error("debió rechazar"); },
                (e: Error) => expect(e.message).toContain("cancel"),
            );
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("writes del worklet fluyen por reconciler → ops batcheadas", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const opacity = signal(0);
            const { document: ir, signals, handlers } =
                ui`<text style=${{ opacity }}>hola</text>`;
            const ops: unknown[] = [];
            createReconciler({ ir, signals, emit: (op: unknown) => ops.push(op) } as never);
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

    it("worklet handler entrega en el próximo frame, no inmediato (§6.3.3)", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            let got: unknown = null;
            const wk = worklet((p) => { got = p; });
            const { document: ir, handlers } = ui`<scroll-view @scroll.worklet=${wk}/>`;
            handlers[ir.root.events!.scroll.handler]("42");
            expect(got).toBeNull();              // coalesced — espera frame
            frames.pump(16);
            expect(got).toBe("42");
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("ráfaga de eventos continuous colapsa al último payload por frame", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const calls: unknown[] = [];
            const wk = worklet((p) => { calls.push(p); });
            const { document: ir, handlers } = ui`<scroll-view @scroll.worklet=${wk}/>`;
            const h = handlers[ir.root.events!.scroll.handler];
            h(1); h(2); h(3);                    // 3 eventos, mismo frame
            frames.pump(16);
            expect(calls).toEqual([3]);          // una entrega, último gana
            h(4);
            frames.pump(16);
            expect(calls).toEqual([3, 4]);
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("handler js no se coalesce — entrega inmediata", () => {
        let n = 0;
        const { document: ir, handlers } = ui`<button @press=${() => { n++; }}/>`;
        const h = handlers[ir.root.events!.press.handler];
        h(); h();
        expect(n).toBe(2);
    });
});

describe("animate={{worklet, timing}} (ADR-0025)", () => {
    it("el prop conduce el worklet local y no cruza el wire", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const x = signal(0);
            const wk = worklet((t) => { x.value = t; }, { signals: { x } });
            const ops: DisplayOp[] = [];
            const { document: ir, signals } =
                ui`<box animate=${{ worklet: wk, timing: { duration: 100 } }}/>`;
            const rec = createReconciler({ ir, signals, emit: (op: DisplayOp) => ops.push(op) } as never);
            // el prop NO viaja: ningún update-props lleva el Worklet
            const up = ops.filter((o) => o.op === "update-props");
            expect(up.every((o: any) => !("animate" in (o.changedProps ?? {})))).toBe(true);
            frames.pump(16); frames.pump(16);
            expect(x.value).toBeGreaterThan(0);          // conduciendo
            rec.dispose();
            frames.pump(16); frames.pump(16);
            const frozen = x.value;
            frames.pump(16); frames.pump(16);
            expect(x.value).toBe(frozen);                // dispose canceló
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("destroyNode cancela la animación del nodo", () => {
        const frames = manualFrames();
        setWorkletRunner(createMainThreadRunner(frames.request));
        try {
            const x = signal(0);
            const wk = worklet((t) => { x.value = t; });
            const { document: ir, signals } =
                ui`<box animate=${{ worklet: wk, timing: { duration: 1000 } }}/>`;
            const rec = createReconciler({ ir, signals, emit: () => { } } as never);
            frames.pump(16); frames.pump(16);
            expect(x.value).toBeGreaterThan(0);
            rec.destroyNode(String(ir.root.id ?? "auto-1"));
            const frozen = x.value;
            frames.pump(16); frames.pump(16);
            expect(x.value).toBe(frozen);
        } finally {
            setWorkletRunner(undefined);
        }
    });

    it("AnimationSpec normal (keyframes) sigue viajando por update-props", () => {
        const spec = { keyframes: [{ opacity: 0 }, { opacity: 1 }], duration: 200 };
        const { document: ir, signals } = ui`<box animate=${spec}/>`;
        const ops: DisplayOp[] = [];
        createReconciler({ ir, signals, emit: (op: DisplayOp) => ops.push(op) } as never);
        const up = ops.find((o) => o.op === "update-props") as any;
        expect(up?.changedProps?.animate).toBe(spec);
    });
});
