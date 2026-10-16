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
//
// Dos drivers por frame: `animate` (tiempo: eased t∈[0,1]) y `spring`
// (física: integración con dt real del frame source — §6.1 del doc:
// "las animaciones se declaran como transiciones de signals").

import type { Signal } from "@elurjs/core/signals";
import type { Worklet, WorkletTiming } from "./worklet";
import { signalNameOf } from "../ir/signal-names";
import type { WorkletSpec, RegionReader } from "./worklet";
import { easingFn } from "./easing";
import { attachSharedRegion } from "../native/sharedMemory";
import { emitCaptureWarning, validateWorkletSrc } from "./captureCheck";

/** Frame source one-shot: la plataforma llama `cb(nowMs)` en el próximo frame. */
export type FrameSource = (cb: (now: number) => void) => void;

/** ADR-0188 — cuota CPU del host por llamada a `wk.fn` (cap
 *  "workletQuota": ElurBridge.workletArm/workletDisarm). El runner arma
 *  antes de invocar y desarma en finally para el path normal; el aborto
 *  por agotamiento llega como excepción **uncatchable** (ni catch ni
 *  finally corren) — el disarm lo hace el interrupt handler nativo al
 *  disparar y la eyección de la animación la hace
 *  `__elurInterruptRecovery`, que el host invoca tras el aborto
 *  (contrato de la cap). Ausente = runtime sin cuota (web/hosts legacy). */
export interface WorkletQuota {
    arm(): void;
    disarm(): void;
}

export interface AnimationHandle {
    cancel(): void;
    /** Resuelve al terminar; rechaza si se cancela. */
    readonly finished: Promise<void>;
}

/** Física del spring (doc §6.1 — transición de signal por integración). */
export type SpringConfig = {
    stiffness?: number;   // fuerza de retorno (default 170)
    damping?: number;     // fricción (default 20 — sub-amortiguado: overshoot)
    mass?: number;        // default 1
    velocity?: number;    // velocidad inicial (default 0)
    epsilon?: number;     // umbral de reposo |x-to| y |v| (default 0.01)
};

/** ADR-0089 §sequence — un tramo de una composición: timing sobre un
 *  worklet, o física spring sobre un signal numérico. El discriminante
 *  `kind` coincide con el kind serializado del spec wire. */
export type AnimationStep =
    | { kind: "animate"; wk: Worklet; timing?: WorkletTiming }
    | { kind: "spring"; signal: Signal<number>; to: number; config?: SpringConfig };

export interface WorkletRunner {
    animate(wk: Worklet, timing?: WorkletTiming): AnimationHandle;
    spring(target: Signal<number>, to: number, config?: SpringConfig): AnimationHandle;
    /**
     * ADR-0089 §sequence — composición in-context opcional: corre los
     * tramos en serie sin saltos al JsThread entre ellos. Runners sin
     * el método → withSequence encadena por `finished` (un salto JS por
     * tramo — se congela junto al JsThread durante un busy-wait).
     */
    sequence?(steps: AnimationStep[], iterations?: number): AnimationHandle;
    /**
     * One-shot: `cb` corre en el próximo tick del frame source, antes de
     * los drivers de animación. Es el canal de §6.3.3: los eventos
     * continuous coalescidos se entregan aquí — un flush por frame.
     */
    schedule(cb: () => void): void;
}

const easeOf = (name?: string): ((t: number) => number) => easingFn(name);

/** Región neutra para un alias CESM sin proyección (host sin CESM o
 *  attach denegado): lecturas 0 — misma regla que el contexto UI. */
const NEUTRAL_REGION: RegionReader = {
    get: () => 0,
    readAll: () => [],
    version: () => 0,
};

/** Bag {alias: RegionReader} para el último arg del fn — proyecciones
 *  reales via attachSharedRegion en el contexto principal. */
const regionsOf = (wk: Worklet): Record<string, RegionReader> | undefined => {
    if (!wk.cesm) return undefined;
    const out: Record<string, RegionReader> = {};
    for (const alias of Object.keys(wk.cesm)) {
        out[alias] = attachSharedRegion(wk.cesm[alias]) ?? NEUTRAL_REGION;
    }
    return out;
};

/**
 * MainThreadRunner — driver por frame sobre el contexto principal.
 * `requestFrame` es one-shot (rAF-style): el runner se re-suscribe por
 * frame mientras queden animaciones vivas; sin animaciones no consume
 * frames del host. El timestamp del frame source es la única autoridad
 * temporal (rAF usa time-origin, no epoch de Date.now — mezclarlos
 * congela la animación).
 */
export function createMainThreadRunner(
    requestFrame: FrameSource,
    quota?: WorkletQuota,
): WorkletRunner {
    type Active = {
        cancelled: boolean;
        /** false hasta el primer tick — el frame source fija el origen. */
        primed: boolean;
        startAt: number;
        lastT: number;
        iter: number;
        resolve: () => void;
        reject: (e: Error) => void;
        /** Bag de regiones CESM del worklet — último arg del fn. */
        regions?: Record<string, RegionReader>;
        /** true = sigue viva; false = terminada. */
        step: (t: number, dt: number) => boolean;
    };

    const active = new Set<Active>();
    const queued: Array<() => void> = [];
    let frameRequested = false;

    // ADR-0188 §cuota — el aborto por interrupt de QuickJS es uncatchable
    // (JS_SetUncatchableError): ni el catch del tick ni el finally del
    // step corren — el disarm lo hace el handler nativo al disparar y la
    // animación in-flight queda marcada aquí. El host invoca entonces
    // `__elurInterruptRecovery` (contrato de la cap workletQuota), que la
    // expulsa y re-pide frame para las hermanas.
    let inFlight: Active | undefined;

    const requestIfIdle = () => {
        if (!frameRequested) {
            frameRequested = true;
            requestFrame(tick);
        }
    };

    if (quota) {
        // El aborto por cuota llega al host como excepción uncatchable —
        // esta entrada expulsa la animación in-flight y re-arma el frame
        // para las hermanas. Hosts con workletQuota la invocan tras el
        // aborto; sin ella la animación quedaría viva para siempre.
        (globalThis as Record<string, unknown>).__elurInterruptRecovery = () => {
            const a = inFlight;
            inFlight = undefined;
            if (a && !a.cancelled) {
                active.delete(a);
                a.reject(new Error("worklet aborted (cpu quota)"));
            }
            if (active.size > 0 || queued.length > 0) requestIfIdle();
        };
    }

    const tick = (t: number) => {
        frameRequested = false;
        // Entregas continuous coalescidas — antes de los drivers para que
        // sus writes viajen en el mismo batch del frame.
        while (queued.length > 0) queued.shift()!();
        // Copia: step() puede cancelar (muta `active`) durante la iteración.
        for (const a of [...active]) {
            if (a.cancelled) continue;
            const dt = a.primed ? t - a.lastT : 0;
            if (!a.primed) { a.primed = true; a.startAt = t; }
            a.lastT = t;
            let alive: boolean;
            try {
                alive = a.step(t, dt);
            } catch (e) {
                // Fail-closed por worklet (paridad con el contexto UI):
                // un fn que lanza — p.ej. InternalError por cuota CPU —
                // cancela su animación, no el frame de las demás.
                console.error("[elur] worklet:", e);
                active.delete(a);
                a.reject(e instanceof Error ? e : new Error(String(e)));
                continue;
            }
            if (!alive) {
                active.delete(a);
                a.resolve();
            }
        }
        if (active.size > 0 || queued.length > 0) requestIfIdle();
    };

    const track = (a: Active): AnimationHandle => {
        let resolve!: () => void;
        let reject!: (e: Error) => void;
        const finished = new Promise<void>((res, rej) => {
            a.resolve = res;
            a.reject = rej;
        });
        active.add(a);
        requestIfIdle();
        return {
            finished,
            cancel() {
                if (a.cancelled) return;
                a.cancelled = true;
                active.delete(a);
                a.reject(new Error("animation cancelled"));
            },
        };
    };

    return {
        animate(wk, timing = {}) {
            const duration = timing.duration ?? 300;
            const delay = timing.delay ?? 0;
            const iterations = timing.iterations ?? 1;
            const direction = timing.direction ?? "normal";
            const ease = easeOf(timing.easing);
            return track({
                cancelled: false, primed: false, startAt: 0, lastT: 0, iter: 0,
                resolve: () => { }, reject: () => { },
                regions: regionsOf(wk),
                step(t) {
                    const elapsed = t - (this as Active).startAt - delay;
                    if (elapsed < 0) return true;
                    const a = this as Active;
                    const raw = Math.min(1, elapsed / duration);
                    const flip =
                        direction === "reverse" ||
                        ((direction === "alternate" || direction === "alternate-reverse") && a.iter % 2 === 1);
                    const p = direction === "alternate-reverse" ? 1 - raw : raw;
                    if (quota) inFlight = a;
                    quota?.arm();
                    try {
                        // call(void 0): un member-call `wk.fn()` deja
                        // `this` = el objeto Worklet — el src del wire
                        // vería su propio spec (src/signals) por this.
                        wk.fn.call(void 0, ease(flip ? 1 - p : p), a.regions);
                    } finally {
                        quota?.disarm();
                        inFlight = undefined;
                    }
                    if (raw < 1) return true;
                    if (iterations === -1 || a.iter + 1 < iterations) {
                        a.iter++;
                        a.startAt = t;
                        return true;
                    }
                    return false;
                },
            });
        },

        spring(target, to, config = {}) {
            const k = config.stiffness ?? 170;
            const c = config.damping ?? 20;
            const m = config.mass ?? 1;
            const eps = config.epsilon ?? 0.01;
            let x = target.value;
            let v = config.velocity ?? 0;
            return track({
                cancelled: false, primed: false, startAt: 0, lastT: 0, iter: 0,
                resolve: () => { }, reject: () => { },
                step(_t, dtMs) {
                    if (dtMs <= 0) return true;
                    // Semi-implicit Euler — estable para stiffness típicos.
                    const dt = Math.min(dtMs / 1000, 0.064);  // clamp vs. frame largo
                    const f = -k * (x - to) - c * v;
                    v += (f / m) * dt;
                    x += v * dt;
                    if (Math.abs(x - to) < eps && Math.abs(v) < eps) {
                        target.value = to;
                        return false;
                    }
                    target.value = x;
                    return true;
                },
            });
        },

        schedule(cb) {
            queued.push(cb);
            requestIfIdle();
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
 * Envuelve un handler continuous (§6.3.3): los eventos del mismo frame
 * colapsan al último payload y se entregan una sola vez en el próximo
 * tick del runner — el worklet corre a lo sumo 1 vez/frame. Sin runner
 * instalado → entrega directa (el evento nunca se pierde).
 * UIThreadRunner entregará estos eventos en el contexto UI sin cruzar
 * el bridge; el contrato del handler no cambia.
 */
export function coalesceContinuous(
    fn: (e?: unknown) => void,
): (e?: unknown) => void {
    let pending: unknown;
    let scheduled = false;
    return (e?: unknown) => {
        pending = e;
        if (scheduled) return;
        const runner = getWorkletRunner();
        if (!runner) {
            fn(e);
            return;
        }
        scheduled = true;
        runner.schedule(() => {
            scheduled = false;
            fn(pending);
        });
    };
}

export const warnNoRunner = (): void => {
    if (!warnedNoRunner) {
        warnedNoRunner = true;
        console.warn("[elur] animate/spring: sin WorkletRunner instalado — no-op");
    }
};

const noRunner = (): undefined => {
    warnNoRunner();
    return undefined;
};

/**
 * animate(worklet, timing) — API standalone del doc (§6.1). Dispara el
 * driver por frame del runner instalado. Sin runner (SSR, o host sin
 * frame source) es no-op con un warn — la animación es mejora visual,
 * nunca bloquea el render.
 */
export function animate(wk: Worklet, timing?: WorkletTiming): AnimationHandle | undefined {
    const runner = getWorkletRunner();
    if (!runner) return noRunner();
    return runner.animate(wk, timing);
}

/**
 * withSpring(signal, to, config) — transición por física sobre un signal
 * numérico (§6.1). El signal alimenta el pipeline reactivo normal
 * (style/props bindings) — mismo resultado en todos los runners.
 * Sin runner → salto instantáneo al destino (fallback, no crash).
 */
export function withSpring(
    target: Signal<number>,
    to: number,
    config?: SpringConfig,
): AnimationHandle | undefined {
    const runner = getWorkletRunner();
    if (!runner) {
        target.value = to;
        return noRunner();
    }
    return runner.spring(target, to, config);
}

/** Forma serializable del worklet (para runners remotos — ADR-0025). */
export function toWorkletSpec(wk: Worklet, timing?: WorkletTiming): WorkletSpec {
    // Re-validación pre-wire (ADR-0025 §capturas): un Worklet armado a
    // mano sin worklet() no pasó por el check del constructor — el spec
    // que cruza al contexto remoto emite el diagnóstico igual.
    const { missing } = validateWorkletSrc(wk.src, Object.keys(wk.signals));
    if (missing.length) {
        emitCaptureWarning(
            `[elur] worklet captura signals no declaradas: ${missing.join(", ")} ` +
            `— en el contexto remoto serán undefined`,
        );
    }
    const capture: Record<string, string> = {};
    for (const local of Object.keys(wk.signals)) {
        capture[local] = signalNameOf(wk.signals[local]) ?? local;
    }
    return { src: wk.src, capture, timing, cesm: wk.cesm };
}
