// Capa 6 — WorkletRunner pluggable (ADR-0025). DOM-free.
//
// El contrato no cambia con el runner:
//   - MainThreadRunner: corre el closure en el contexto JS principal,
//     driver = frame source inyectable (rAF en web, ElurBridge.requestFrame
//     en embebido). Los writes del worklet son writes de signals reales →
//     fluyen por el pipeline normal (reconciler → Display List batcheado,
//     máx 1 batch/frame). Fallback honesto: correcto, cruza el bridge.
//   - UIThreadRunner (fase nativa): re-evalúa `wk.src` en un 2º contexto
//     QuickJS-ng del hilo UI con proxies de `wk.signals`; los writes se
//     aplican directos a Views sin pasar por el hilo JS principal.
//   - WAARunner (web, optimización posterior): worklets reducibles a
//     keyframes compilables a WAAPI.

import type { Signal } from "@elurjs/core/signals";
import type { Worklet, WorkletTiming } from "./worklet";
import { signalNameOf } from "../ir/signal-names";
import type { WorkletSpec } from "./worklet";

/** Frame source one-shot: la plataforma llama `cb(nowMs)` en el próximo frame. */
export type FrameSource = (cb: (now: number) => void) => void;

export interface AnimationHandle {
    cancel(): void;
    /** Resuelve al terminar todas las iteraciones; rechaza si se cancela. */
    readonly finished: Promise<void>;
}

export interface WorkletRunner {
    animate(wk: Worklet, timing?: WorkletTiming): AnimationHandle;
}

type EasingFn = (t: number) => number;

const EASINGS: Record<string, EasingFn> = {
    linear: (t) => t,
    ease: (t) => t * t * (3 - 2 * t),              // smoothstep ≈ CSS ease
    "ease-in": (t) => t * t,
    "ease-out": (t) => 1 - (1 - t) * (1 - t),
    "ease-in-out": (t) =>
        t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t),
};

const easeOf = (name?: string): EasingFn => EASINGS[name ?? "ease-out"] ?? EASINGS["ease-out"];

/**
 * MainThreadRunner — driver por frame sobre el contexto principal.
 * `requestFrame` es one-shot (rAF-style): el runner se re-suscribe por
 * frame mientras queden animaciones vivas; sin animaciones no consume
 * frames del host.
 */
export function createMainThreadRunner(
    requestFrame: FrameSource,
): WorkletRunner {
    type Active = {
        wk: Worklet;
        timing: Required<Pick<WorkletTiming, "duration" | "delay" | "iterations">> &
        Omit<WorkletTiming, "duration" | "delay" | "iterations">;
        ease: EasingFn;
        /** -1 hasta el primer tick — el reloj del frame source es la
         *  autoridad (rAF usa time-origin, no epoch de Date.now). */
        startAt: number;
        iter: number;
        cancelled: boolean;
        resolve: () => void;
        reject: (e: Error) => void;
    };

    const active = new Set<Active>();
    let frameRequested = false;

    const tick = (t: number) => {
        frameRequested = false;
        // Copia: fn(t) puede cancelar (muta `active`) durante la iteración.
        for (const a of [...active]) {
            if (a.cancelled) continue;
            if (a.startAt < 0) a.startAt = t;
            const elapsed = t - a.startAt - a.timing.delay;
            if (elapsed < 0) continue;
            const raw = Math.min(1, elapsed / a.timing.duration);
            const dir = a.timing.direction ?? "normal";
            const flip =
                dir === "reverse" ||
                ((dir === "alternate" || dir === "alternate-reverse") && a.iter % 2 === 1);
            const p = dir === "alternate-reverse" ? 1 - raw : raw;
            a.wk.fn(a.ease(flip ? 1 - p : p));
            if (raw >= 1) {
                const total = a.timing.iterations;
                if (total === -1 || a.iter + 1 < total) {
                    a.iter++;
                    a.startAt = t;
                } else {
                    active.delete(a);
                    a.resolve();
                }
            }
        }
        if (active.size > 0 && !frameRequested) {
            frameRequested = true;
            requestFrame(tick);
        }
    };

    return {
        animate(wk, timing = {}) {
            let resolve!: () => void;
            let reject!: (e: Error) => void;
            const finished = new Promise<void>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            const a: Active = {
                wk,
                timing: {
                    duration: timing.duration ?? 300,
                    delay: timing.delay ?? 0,
                    iterations: timing.iterations ?? 1,
                    direction: timing.direction,
                },
                ease: easeOf(timing.easing),
                startAt: -1,
                iter: 0,
                cancelled: false,
                resolve,
                reject,
            };
            active.add(a);
            if (!frameRequested) {
                frameRequested = true;
                requestFrame(tick);
            }
            return {
                finished,
                cancel() {
                    if (a.cancelled) return;
                    a.cancelled = true;
                    active.delete(a);
                    a.reject(new Error("animation cancelled"));
                },
            };
        },
    };
}

// Runner instalado por el composition root de cada plataforma.
// Web: default lazy sobre requestAnimationFrame — cero wiring.
// Embebido: createEmbeddedHost instala el runner con ElurBridge.requestFrame.
let currentRunner: WorkletRunner | undefined;
let warnedNoRunner = false;

export function setWorkletRunner(runner: WorkletRunner | undefined): void {
    currentRunner = runner;
    warnedNoRunner = false;
}

export function getWorkletRunner(): WorkletRunner | undefined {
    if (currentRunner) return currentRunner;
    const raf = (globalThis as { requestAnimationFrame?: (cb: (t: number) => void) => void })
        .requestAnimationFrame;
    if (typeof raf === "function") {
        currentRunner = createMainThreadRunner((cb) => raf(cb));
        return currentRunner;
    }
    return undefined;
}

/**
 * animate(worklet, timing) — API standalone del doc (§6.1). Dispara el
 * driver por frame del runner instalado. Sin runner (SSR, o host sin
 * frame source) es no-op con un warn — la animación es mejora visual,
 * nunca bloquea el render.
 */
export function animate(wk: Worklet, timing?: WorkletTiming): AnimationHandle | undefined {
    const runner = getWorkletRunner();
    if (!runner) {
        if (!warnedNoRunner) {
            warnedNoRunner = true;
            console.warn("[elur] animate(): sin WorkletRunner instalado — no-op");
        }
        return undefined;
    }
    return runner.animate(wk, timing);
}

/** Forma serializable del worklet (para runners remotos — ADR-0025). */
export function toWorkletSpec(wk: Worklet, timing?: WorkletTiming): WorkletSpec {
    const capture: Record<string, string> = {};
    for (const local of Object.keys(wk.signals)) {
        capture[local] = signalNameOf(wk.signals[local]) ?? local;
    }
    return { src: wk.src, capture, timing };
}
