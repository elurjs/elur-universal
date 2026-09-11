// Capa 6 — Worklets (ADR-0025, doc maestro §6.1/§6.3.3)
// Modelo Reanimated: una función serializable (fn.toString()) con
// captura EXPLÍCITA de signals — sin plugin babel de closure en v1.
// El mismo Worklet corre en cualquier WorkletRunner: MainThreadRunner
// (v1, todas las plataformas) o UIThreadRunner (mini-contexto QuickJS-ng
// en el hilo UI — fase nativa). La semántica no cambia con el runner.
//
// Regla del doc: el worklet solo puede tocar signals declarados en
// `signals` + APIs worklet-safe. En v1 la restricción es por contrato;
// la validación estática llega con el linter de Capa 7.

import type { Signal } from "@elurjs/core/signals";

/** Timing del driver por frame — espejo JSON-compatible de WAAPI. */
export type WorkletTiming = {
    duration?: number;      // ms (default 300)
    delay?: number;         // ms
    easing?: string;        // "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out"
    iterations?: number;    // default 1; -1 = infinito
    direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
};

/** Función de frame: recibe progreso eased t ∈ [0,1] (o el payload del evento). */
export type WorkletFn = (t: number) => void;

/**
 * Worklet: closure vivo para MainThreadRunner + src serializable para
 * runners que re-evalúan en otro contexto (UIThreadRunner).
 */
export interface Worklet {
    readonly __isWorklet: true;
    /** `fn.toString()` — fuente re-evaluable (ES5 tras gen:all). */
    readonly src: string;
    /** nombre local → Signal real (captura explícita). */
    readonly signals: Record<string, Signal<unknown>>;
    /** El closure original — invocado directo por MainThreadRunner. */
    readonly fn: WorkletFn;
}

/**
 * WorkletSpec — forma serializable que cruzará el wire cuando exista
 * un runner remoto: `capture` resuelve nombre local → nombre de signal
 * del registry (ver signalNameOf en ir/ui.ts). Signals nunca registrados
 * en un ui`` conservan su nombre local (no pueden sincronizarse — tampoco
 * mueven UI).
 */
export type WorkletSpec = {
    src: string;
    capture: Record<string, string>;
    timing?: WorkletTiming;
};

export function worklet(
    fn: WorkletFn,
    opts: { signals?: Record<string, Signal<unknown>> } = {},
): Worklet {
    return {
        __isWorklet: true,
        src: Function.prototype.toString.call(fn),
        signals: opts.signals ?? {},
        fn,
    };
}

export function isWorklet(v: unknown): v is Worklet {
    return (
        typeof v === "object" && v !== null &&
        (v as Worklet).__isWorklet === true
    );
}
