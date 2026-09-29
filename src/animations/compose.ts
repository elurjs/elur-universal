// Capa 6 — composición de animaciones (ADR-0089 §sequence). DOM-free.
//
// Dos formas de ejecución sobre el mismo contrato:
//   - runner.sequence: el UIThreadRunner serializa TODA la composición
//     en un spec kind:"seq" — los tramos avanzan en el contexto UI sin
//     saltos al JsThread (incluido durante un busy-wait).
//   - encadenamiento JS (chainAnimation): cada tramo es un
//     animate/spring propio enlazado por `finished` — es la vía del
//     MainThreadRunner y del runner UI cuando la composición no es
//     elegible (union de binds compositor vacía). Hay un salto JsThread
//     entre tramos (~un frame ocioso, congelado bajo busy-wait).
//
// Cancelación: cancel() cancela el tramo vivo y rechaza `finished`.
// `finished` resuelve al agotar la última iteración; -1 = infinito
// (nunca resuelve — solo cancel). Los claims compositor de un spec
// kind:"seq" abarcan la unión de binds de todos sus tramos durante
// toda su vida (ADR-0087 §conflicts).

import type { Signal } from "@elurjs/core/signals";
import type { Worklet, WorkletTiming } from "./worklet";
import type {
    AnimationHandle, AnimationStep, SpringConfig, WorkletRunner,
} from "./runner";
import { getWorkletRunner, warnNoRunner } from "./runner";

const RESOLVED: AnimationHandle = {
    finished: Promise.resolve(),
    cancel() { },
};

const runStep = (runner: WorkletRunner, step: AnimationStep): AnimationHandle =>
    step.kind === "spring"
        ? runner.spring(step.signal, step.to, step.config)
        : runner.animate(step.wk, step.timing);

/** Encadenamiento JS de tramos — semántica de withSequence sin soporte
 *  in-context del runner. También la vía de withRepeat para tramos que
 *  no caben en timing.iterations (secuencias, tramos spring). */
export function chainAnimation(
    runner: WorkletRunner,
    steps: AnimationStep[],
    iterations = 1,
): AnimationHandle {
    if (iterations === 0) return RESOLVED;
    let cancelled = false;
    let current: AnimationHandle | undefined;
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const finished = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    let idx = 0;
    let iter = 0;
    const next = () => {
        if (cancelled) return;
        if (idx >= steps.length) {
            iter++;
            if (iterations !== -1 && iter >= iterations) {
                resolve();
                return;
            }
            idx = 0;
        }
        current = runStep(runner, steps[idx++]);
        // Rechazo espontáneo del tramo (worklet roto en UI, etc.) corta
        // la cadena; el rechazo tras nuestro cancel() se traga — ya se
        // rechazó con el error propio.
        current.finished.then(next, (e) => {
            if (!cancelled) reject(e);
        });
    };
    next();
    return {
        finished,
        cancel() {
            if (cancelled) return;
            cancelled = true;
            reject(new Error("animation cancelled"));
            current?.cancel();
        },
    };
}

/**
 * withSequence(steps, iterations) — corre los tramos en serie
 * (ADR-0089). En el UIThreadRunner la composición entera vive en el
 * contexto UI; en cualquier otro runner encadena por `finished`.
 */
export function withSequence(
    steps: AnimationStep[],
    iterations = 1,
): AnimationHandle | undefined {
    if (steps.length === 0) return undefined;
    if (iterations === 0) return RESOLVED;
    const runner = getWorkletRunner();
    if (!runner) {
        warnNoRunner();
        return undefined;
    }
    if (runner.sequence) return runner.sequence(steps, iterations);
    return chainAnimation(runner, steps, iterations);
}

/**
 * withRepeat(step, times) — repite un tramo. Un tramo "animate" solo
 * usa timing.iterations (iteración nativa del driver — sin secuencia);
 * cualquier otra forma va por withSequence. times=-1 = infinito.
 */
export function withRepeat(
    step: AnimationStep,
    times = -1,
): AnimationHandle | undefined {
    if (times === 0) return RESOLVED;
    const runner = getWorkletRunner();
    if (!runner) {
        warnNoRunner();
        return undefined;
    }
    if (step.kind === "animate") {
        const timing: WorkletTiming = { ...step.timing, iterations: times };
        return runner.animate(step.wk, timing);
    }
    return runner.sequence
        ? runner.sequence([step], times)
        : chainAnimation(runner, [step], times);
}
