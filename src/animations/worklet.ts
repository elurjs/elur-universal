// Capa 6 — Worklets (ADR-0025, doc maestro §6.1/§6.3.3)
// Modelo Reanimated: una función serializable con captura EXPLÍCITA de
// signals — sin plugin babel de closure en v1. El mismo Worklet corre
// en cualquier WorkletRunner: MainThreadRunner (v1, todas las
// plataformas) o UIThreadRunner (mini-contexto QuickJS-ng en el hilo
// UI — fase nativa). La semántica no cambia con el runner.
//
// Regla del doc: el worklet solo puede tocar signals declarados en
// `signals` + APIs worklet-safe. La validación corre en dos tiempos:
// diagnóstico en runtime (worklet()/toWorkletSpec) y extracción
// estática del src en build (ADR-0088) — el toolchain escribe el src
// literal en `opts.__src`, única vía donde fn.toString() no existe
// (Hermes: toString → "[bytecode]").

import type { Signal } from "@elurjs/core/signals";
import type { SharedRegion } from "../native/sharedMemory";
import { emitCaptureWarning, validateWorkletSrc } from "./captureCheck";

/** Timing del driver por frame — espejo JSON-compatible de WAAPI. */
export type WorkletTiming = {
    duration?: number;      // ms (default 300)
    delay?: number;         // ms
    easing?: string;        // "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out"
    iterations?: number;    // default 1; -1 = infinito
    direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
};

/** Subset de lectura de SharedRegion (ADR-0055) — el shape que un alias
 *  `cesm` recibe en cualquier runner: proyección real en el contexto
 *  principal, proxy seqlock en el contexto UI (ADR-0087 §cesm). */
export type RegionReader = Pick<SharedRegion, "get" | "readAll" | "version">;

/** Función de frame: recibe progreso eased t ∈ [0,1] o el payload del
 *  driver (scroll → offset; drag → dx, dy, phase, vx, vy; bind → pos,
 *  row). Las regiones `cesm` llegan como ÚLTIMO arg — bag
 *  {alias: RegionReader} presente solo si el worklet declara `cesm:{}`. */
export type WorkletFn = (...args: any[]) => void;

/** ADR-0089 §gestures — settle post-release de un kind:"drag". El
 *  worklet evalúa la fase 0 (up) y escribe dos scratches: `target` con
 *  el destino y `commit` con la decisión. El driver del contexto UI
 *  integra entonces un spring sobre `drive` hacia el valor de `target`:
 *  todo el gesto (seguir, decidir, asentar) ocurre sin el JsThread.
 *  Al asentar: si `commit` quedó ≠0 la entrada termina (done) y los
 *  finals devuelven la decisión al modelo; si quedó 0 el worklet se
 *  rearma para el gesto siguiente. */
export type DragRelease = {
    /** Nombre local (clave de `signals`) de la signal ligada que el
     *  settle conduce — p.ej. la bound a translateX. */
    drive: string;
    /** Nombre local de la scratch que recibe el destino del settle. */
    target: string;
    /** Nombre local de la scratch de decisión — ≠0 al soltar → done tras
     *  asentar; 0 → snap-back y rearma. Opcional: sin ella siempre rearma. */
    commit?: string;
    /** Física del spring de settle — mismo shape que SpringConfig. */
    spring?: {
        stiffness?: number;
        damping?: number;
        mass?: number;
        epsilon?: number;
    };
};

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
    /** ADR-0087 §cesm — nombre local → nombre de región CESM
     *  workletSafe: la fn recibe un bag {alias: RegionReader} como
     *  ÚLTIMO argumento — proxy seqlock en el contexto UI, proyección
     *  SharedRegion real en el principal. Opt-in: solo regiones creadas
     *  con workletSafe=true son adjuntables. */
    readonly cesm?: Record<string, string>;
    /** ADR-0089 §gestures — settle post-release de dragFx (ver
     *  DragRelease). Solo viaja en specs kind:"drag". */
    readonly release?: DragRelease;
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
    /** ADR-0087 §cesm — alias local → región CESM workletSafe; el host la
     *  resuelve a Region* e inyecta proxies de lectura seqlock. */
    cesm?: Record<string, string>;
};

export function worklet(
    fn: WorkletFn,
    opts: {
        signals?: Record<string, Signal<unknown>>;
        /** Alias → región CESM workletSafe (ADR-0087 §cesm): la fn la
         *  recibe como `R[alias]` en el bag del último argumento —
         *  lectura seqlock en el contexto UI, proyección real vía
         *  attachSharedRegion en el principal. */
        cesm?: Record<string, string>;
        /** Src estático inyectado por el toolchain en build (ADR-0088).
         *  Precede a fn.toString(): en Hermes la fuente no existe en
         *  runtime (toString → "[bytecode]") y este es el único camino
         *  donde el spec sigue siendo serializable. No escribir a mano:
         *  el valor lo extrae gen-bundle del literal de `fn`. */
        __src?: string;
        /** ADR-0025 §Capa 7 — escape del linter estático de capturas:
         *  nombres libres capturados del scope que el worklet usa a
         *  propósito porque NUNCA es elegible al runner remoto (sin
         *  signals con binds compositor → cae al MainThreadRunner, que
         *  corre el closure vivo y sí los resuelve). El toolchain los
         *  acepta; el contrato remoto sigue exigiendo signals:{}. */
        __mainCaptures?: string[];
        /** ADR-0089 §gestures — settle post-release para dragFx
         *  (ver DragRelease). Solo tiene efecto en specs kind:"drag". */
        release?: DragRelease;
    } = {},
): Worklet {
    const src = opts.__src ?? Function.prototype.toString.call(fn);
    const signals = opts.signals ?? {};
    // Captura explícita (ADR-0025 §capturas): el src solo puede tocar
    // las signals declaradas — una captura implícita no existe en el
    // contexto remoto (worklet → undefined → NaN silencioso). La
    // validación emite el diagnóstico al construir el objeto; no se
    // rechaza porque la captura por closure era legal en v1.
    const { missing } = validateWorkletSrc(
        src, [...Object.keys(signals), ...(opts.__mainCaptures ?? [])]);
    if (missing.length) {
        emitCaptureWarning(
            `[elur] worklet captura signals no declaradas: ${missing.join(", ")} ` +
            `— en el contexto UI serán undefined; decláralas en signals:{}`,
        );
    }
    return {
        __isWorklet: true, src, signals, cesm: opts.cesm,
        release: opts.release, fn,
    };
}

export function isWorklet(v: unknown): v is Worklet {
    return (
        typeof v === "object" && v !== null &&
        (v as Worklet).__isWorklet === true
    );
}
