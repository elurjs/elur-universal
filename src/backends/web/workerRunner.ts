// backends/web/workerRunner.ts — WorkletRunner web con cuota CPU real
// (ADR-0189 §worklets-web). En web NO hay interrupt handler: la única
// frontera de CPU es un Worker dedicado — su aislamiento es de hilo, no
// de realm, así que el kill switch es `terminate()` (cierre duro, no
// hay finally que corra — mismo patrón uncatchable que QuickJS).
//
// Modelo (espejo del UIThreadRunner nativo): el `src` se re-evalúa en
// el Worker con proxies `.value` por captura; el hilo principal computa
// el timing eased y postea un `tick` por frame; los writes vuelven en
// un batch `{name: v}` que se aplica a las signals reales (+1 frame de
// latencia frente al MainThreadRunner — declarado). Un batch sin
// respuesta en `budgetMs` declara el worker colgado → terminate() →
// rechazo "worklet aborted (cpu quota)" de todo lo pendiente (el
// Worker es la unidad de aislamiento: no se puede matar a medias) —
// el siguiente animate() re-crea uno limpio.
//
// Elegibilidad: el src debe ser forma literal (misma frontera que
// SDUI) y sin `import()` dinámico — el módulo cargado correría con los
// globals reales del worker (canal de carga/egreso). Worklets con
// capturas por closure (`__mainCaptures` — `validateWorkletSrc`
// reporta missing) NO cruzan: caen al fallback declarado
// (MainThreadRunner interno), igual que spring/schedule/sequence —
// código del framework, no src del wire.
//
// Residual declarado: en el worker las APIs de red/timers se vedar por
// sombreado de parámetros + borrado del global + ctors envenenados +
// intrínsecos congelados; `import()` se rechaza en la frontera porque
// es sintaxis, no un nombre sombrecable. CSP `script-src`/`worker-src`
// sigue siendo la recomendación para cierre de egreso total.

import { watch, type Signal } from "@elurjs/core/signals";
import {
    createMainThreadRunner, setWorkletRunner,
    type AnimationHandle, type AnimationStep,
    type FrameSource, type WorkletRunner,
} from "../../animations/runner";
import { easingFn } from "../../animations/easing";
import type { Worklet, WorkletTiming } from "../../animations/worklet";
import { validateWorkletSrc } from "../../animations/captureCheck";
import {
    hasDynamicImport, isIdentName, isWorkletSrcLiteral, SHADOWED_GLOBALS,
} from "../../animations/workletForm";
import { signalNameOf } from "../../ir/signal-names";
import { chainAnimation } from "../../animations/compose";

/** Subset del Worker DOM que el runner consume — inyectable en tests
 *  (jsdom no implementa Worker) y en hosts que sirven el prelude como
 *  asset propio. */
export interface WorkerLike {
    postMessage(msg: unknown): void;
    terminate(): void;
    onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface WorkerRunnerOpts {
    /** Fábrica del worker — default: prelude embebido vía Blob URL
     *  (exige `worker-src blob:` en CSP si la página declara una). */
    workerFactory?: () => WorkerLike;
    /** ms que un batch de tick puede quedar sin respuesta antes de
     *  declarar el worker colgado y matarlo. Default 48 (~3 frames —
     *  una fn legítima corre en µs; un bucle no responde jamás). */
    budgetMs?: number;
}

const DEFAULT_BUDGET_MS = 48;

// Prelude del worker — espejo estructural del contexto UI nativo
// (elurUiWorklet.cpp): proxies `.value` por captura → compile con
// SHADOW como parámetros + wrapper strict → lockdown (ctors
// envenenados, globals con poder borrados, intrínsecos congelados) →
// `onmessage` queda como entry point sobre refs retenidas por closure.
// `Function` se conserva en el global: es la única vía de compilación
// en web (en el contexto nativo la compilación es JS_Eval nativo).
// Exportado: los tests lo evalúan en un realm aislado (node:vm) y los
// hosts que prefieren servir el script como asset reutilizan la misma
// fuente.
export const WORKLET_WORKER_SRC = `
(function(G) {
"use strict";
var SHADOW = ${JSON.stringify(SHADOWED_GLOBALS)};
var store = {};
var fns = {};
var NEUTRAL = {
  get: function() { return 0; },
  readAll: function() { return []; },
  version: function() { return 0; }
};
var post = G.postMessage ? G.postMessage.bind(G) : null;
var proxy = function(name, holder) {
  var o = {};
  Object.defineProperty(o, "value", {
    enumerable: true,
    get: function() { return store[name]; },
    set: function(v) {
      store[name] = v;
      (holder.w = holder.w || {})[name] = v;
    }
  });
  return o;
};
var regionsOf = function(cesm) {
  var bag = null;
  for (var alias in (cesm || {})) (bag = bag || {})[alias] = NEUTRAL;
  return bag;
};
var DYNAMIC_IMPORT = /(^|[^\\w$.])import\\s*\\(/;
var IDENT = /^[$A-Z_a-z][$\\w]*$/;
var compile = function(src, capture, holder) {
  if (DYNAMIC_IMPORT.test(src)) return null;
  var names = [], proxies = [];
  for (var local in capture) {
    if (!IDENT.test(local)) return null;
    names.push(local);
    proxies.push(proxy(capture[local], holder));
  }
  var shadowArgs = [];
  for (var i = 0; i < SHADOW.length; i++) shadowArgs.push(undefined);
  var outer;
  try {
    outer = new Function(
      SHADOW.concat(names).join(","),
      "return (function(){\\"use strict\\";return (" + src + ");})();");
  } catch (e) { return null; }
  if (typeof outer !== "function") return null;
  try { return outer.apply(null, shadowArgs.concat(proxies)); }
  catch (e2) { return null; }
};
var poison = function() { throw new TypeError("uiwk: construcción dinámica bloqueada"); };
try { Function.prototype.constructor = poison; } catch (e0) {}
try {
  var protos = [
    Object.getPrototypeOf(function*(){}),
    Object.getPrototypeOf(async function(){}),
    Object.getPrototypeOf(async function*(){})
  ];
  for (var ci = 0; ci < protos.length; ci++) {
    try {
      Object.defineProperty(protos[ci], "constructor", {
        value: poison, writable: false, enumerable: false, configurable: false
      });
    } catch (e1x) {}
  }
} catch (e1) {}
G.onmessage = function(ev) {
  var m = ev.data || {};
  if (m.t === "reg") {
    var e = { fn: null, holder: { w: null }, regions: regionsOf(m.cesm) };
    for (var n in (m.values || {})) if (m.values[n] !== undefined) store[n] = m.values[n];
    var fn = compile(m.src, m.capture || {}, e.holder);
    if (fn) { e.fn = fn; fns[m.id] = e; }
    if (post) post({ t: "reg", id: m.id, ok: !!fn });
  } else if (m.t === "tick") {
    var jobs = [];
    for (var j = 0; j < m.jobs.length; j++) {
      var job = m.jobs[j];
      var e2 = fns[job.id];
      if (!e2) continue;
      e2.holder.w = null;
      try {
        e2.fn.call(undefined, job.p, e2.regions);
        if (e2.holder.w) jobs.push([job.id, e2.holder.w]);
      } catch (err) {
        delete fns[job.id];
        jobs.push([job.id, null, String(err && err.message || err)]);
      }
    }
    if (post) post({ t: "writes", epoch: m.epoch, jobs: jobs });
  } else if (m.t === "sync") {
    store[m.name] = m.v;
  } else if (m.t === "cancel") {
    delete fns[m.id];
  }
};
// El lockdown corre DESPUÉS de instalar onmessage (con G congelado la
// asignación fallaría) — los nombres con poder salen del global; las
// refs retenidas por closure (post) siguen vivas.
for (var di = 0; di < SHADOW.length; di++) {
  if (SHADOW[di] === "Function") continue;
  try { delete G[SHADOW[di]]; } catch (e2) {}
}
var globals = Object.getOwnPropertyNames(G);
for (var gi = 0; gi < globals.length; gi++) {
  try {
    var gv = G[globals[gi]];
    if (gv && (typeof gv === "object" || typeof gv === "function")) {
      if (gv.prototype) Object.freeze(gv.prototype);
      Object.freeze(gv);
    }
  } catch (e3) {}
}
try { Object.freeze(G); } catch (e4) {}
})(this);
`;

type Msg =
    | { t: "reg"; id: number; ok: boolean }
    | {
        t: "writes"; epoch: number;
        jobs: Array<[number, Record<string, number> | null, string?]>;
    };

/** Runner de animaciones para web con cuota CPU dura: los worklets
 *  elegibles corren en un Worker dedicado; el resto cae al
 *  MainThreadRunner interno (fallback declarado — mismo patrón que
 *  el UIThreadRunner nativo → MainThreadRunner). */
export function createWorkerRunner(
    requestFrame: FrameSource,
    opts: WorkerRunnerOpts = {},
): WorkletRunner & { dispose(): void } {
    const budgetMs = opts.budgetMs ?? DEFAULT_BUDGET_MS;
    const fallback = createMainThreadRunner(requestFrame);

    let worker: WorkerLike | undefined;
    let spawnFailed = false;
    // Epoch sube tras cada kill: las respuestas de un worker muerto se
    // descartan — una generación no reconoce mensajes de la anterior.
    let epoch = 0;
    let tickTimer: ReturnType<typeof setTimeout> | undefined;
    let inFlightTick = false;
    const regCallbacks = new Map<number, (ok: boolean) => void>();

    type Active = {
        cancelled: boolean;
        primed: boolean;
        startAt: number;
        iter: number;
        resolve: () => void;
        reject: (e: Error) => void;
        signals: Record<string, Signal<unknown>>;
        /** local → nombre de signal (como viajó en el spec). */
        captures: Record<string, string>;
        timing: WorkletTiming;
        unwatch: Array<() => void>;
        /** Si el worker no pudo compilar, la animación corre en el
         *  fallback — el handle se guarda para que cancel() la mate. */
        delegate?: AnimationHandle;
    };
    const active = new Map<number, Active>();
    // Animaciones terminadas cuyo último job viajó en el batch: ya
    // resolvieron, pero su write final (p=1) aún está en el aire —
    // se aplica cuando vuelve el "writes" de esa generación.
    const pendingFinal = new Map<number, Active>();
    let seq = 0;
    let frameQueued = false;

    const kill = () => {
        // terminate() es la unidad de aislamiento: todo lo vivo en ese
        // worker se rechaza — no existe matar una sola fn dentro.
        epoch++;
        const w = worker;
        worker = undefined;
        try { w?.terminate(); } catch { /* noop */ }
        if (tickTimer) { clearTimeout(tickTimer); tickTimer = undefined; }
        inFlightTick = false;
        pendingFinal.clear();
        for (const [id, a] of active) {
            active.delete(id);
            for (const u of a.unwatch) u();
            a.delegate?.cancel();
            a.reject(new Error("worklet aborted (cpu quota)"));
        }
        for (const [, cb] of regCallbacks) cb(false);
        regCallbacks.clear();
        // La siguiente animate() re-crea el worker — el kill no es
        // sticky: una animación nueva no hereda la culpa de la muerta.
    };

    const armWatchdog = () => {
        if (tickTimer) clearTimeout(tickTimer);
        tickTimer = setTimeout(() => {
            tickTimer = undefined;
            if (inFlightTick) kill();
        }, budgetMs);
    };

    const ensureWorker = (): WorkerLike | undefined => {
        if (worker) return worker;
        if (spawnFailed) return undefined;
        try {
            const factory = opts.workerFactory ?? (() => {
                const blob = new Blob(
                    [WORKLET_WORKER_SRC], { type: "text/javascript" });
                return new Worker(
                    URL.createObjectURL(blob)) as unknown as WorkerLike;
            });
            const w = factory();
            w.onmessage = (ev) => onMsg(ev.data as Msg);
            worker = w;
            return w;
        } catch {
            // Worker negado (CSP worker-src, entorno sin Workers):
            // fallback declarado al runner principal — los worklets
            // corren sin cuota CPU, como antes. Una vez por montaje,
            // nunca silencio ni reintento por worklet.
            spawnFailed = true;
            console.warn(
                "[elur] Worker no disponible — worklets en el hilo " +
                "principal sin cuota CPU (worker-src/CSP o sin Workers)");
            return undefined;
        }
    };

    const drop = (id: number): Active | undefined => {
        const a = active.get(id);
        if (!a) return undefined;
        active.delete(id);
        for (const u of a.unwatch) u();
        return a;
    };

    const onMsg = (m: Msg) => {
        if (m.t === "reg") {
            const cb = regCallbacks.get(m.id);
            regCallbacks.delete(m.id);
            cb?.(m.ok);
            return;
        }
        if (m.t === "writes") {
            if (m.epoch !== epoch) return;
            inFlightTick = false;
            if (tickTimer) {
                clearTimeout(tickTimer); tickTimer = undefined;
            }
            const applyWrites = (a: Active, w: Record<string, number>) => {
                for (const [name, v] of Object.entries(w)) {
                    for (const [local, sigName] of Object.entries(a.captures)) {
                        if (sigName === name) {
                            const sig = a.signals[local];
                            if (sig) sig.value = v;
                            break;
                        }
                    }
                }
            };
            for (const [id, w, err] of m.jobs) {
                const fin = pendingFinal.get(id);
                if (fin) {
                    // La animación ya resolvió — solo aplica su write
                    // final; un error en el último job no la revierte.
                    if (w !== null) applyWrites(fin, w);
                    pendingFinal.delete(id);
                    continue;
                }
                const a = active.get(id);
                if (!a || a.cancelled) continue;
                if (w === null) {
                    drop(id);
                    a.reject(new Error(String(err ?? "worklet error")));
                    continue;
                }
                applyWrites(a, w);
            }
            pendingFinal.clear();
            if (active.size > 0) queueFrame();
        }
    };

    const queueFrame = () => {
        if (!frameQueued) {
            frameQueued = true;
            requestFrame(tick);
        }
    };

    const tick = (now: number) => {
        frameQueued = false;
        if (!worker) {
            if (active.size > 0) queueFrame();
            return;
        }
        if (inFlightTick) {
            // El batch anterior sigue sin responder — la watchdog lo
            // juzga; mientras tanto los frames no se acumulan.
            if (active.size > 0) queueFrame();
            return;
        }
        const jobs: Array<{ id: number; p: number }> = [];
        const ended: Array<[number, Active]> = [];
        for (const [id, a] of [...active]) {
            if (a.cancelled) continue;
            if (!a.primed) { a.primed = true; a.startAt = now; }
            const t = a.timing;
            const duration = t.duration ?? 300;
            const delay = t.delay ?? 0;
            const iterations = t.iterations ?? 1;
            const direction = t.direction ?? "normal";
            const elapsed = now - a.startAt - delay;
            if (elapsed < 0) continue;
            const raw = Math.min(1, elapsed / duration);
            const flip = direction === "reverse" ||
                ((direction === "alternate" ||
                    direction === "alternate-reverse") && a.iter % 2 === 1);
            const p = direction === "alternate-reverse" ? 1 - raw : raw;
            jobs.push({ id, p: easingFn(t.easing)(flip ? 1 - p : p) });
            if (raw >= 1) {
                if (iterations === -1 || a.iter + 1 < iterations) {
                    a.iter++;
                    a.startAt = now;
                } else {
                    ended.push([id, a]);
                }
            }
        }
        if (jobs.length > 0) {
            inFlightTick = true;
            armWatchdog();
            // El batch va ANTES que los cancel: el job de una animación
            // terminada lleva su write final (p=1) — cancelar primero
            // borraría fns[id] y el último valor no llegaría nunca.
            worker.postMessage({ t: "tick", epoch, jobs });
        }
        for (const [id, a] of ended) {
            drop(id);
            if (jobs.some((j) => j.id === id)) pendingFinal.set(id, a);
            worker.postMessage({ t: "cancel", id });
            a.resolve();
        }
        if (active.size > 0) queueFrame();
    };

    return {
        animate(wk: Worklet, timing: WorkletTiming = {}): AnimationHandle {
            const declared = Object.keys(wk.signals);
            const eligible =
                isWorkletSrcLiteral(wk.src) &&
                !hasDynamicImport(wk.src) &&
                declared.every(isIdentName) &&
                validateWorkletSrc(wk.src, declared).missing.length === 0;
            const w = eligible && ensureWorker();
            if (!w) {
                return fallback.animate(wk, timing);
            }
            const id = ++seq;
            const capture: Record<string, string> = {};
            const values: Record<string, unknown> = {};
            for (const [local, sig] of Object.entries(wk.signals)) {
                const name = signalNameOf(sig) ?? local;
                capture[local] = name;
                values[name] = sig.value;
            }
            const a: Active = {
                cancelled: false, primed: false, startAt: 0, iter: 0,
                resolve: () => { }, reject: () => { },
                signals: wk.signals, captures: capture, timing,
                unwatch: [],
            };
            active.set(id, a);
            const finished = new Promise<void>((res, rej) => {
                a.resolve = res;
                a.reject = rej;
            });
            for (const [local, sig] of Object.entries(wk.signals)) {
                const name = capture[local];
                a.unwatch.push(watch(sig, (v) => {
                    // `worker` (no `w`): la captura de `w` quedaría
                    // apuntando a un worker ya terminate() después de
                    // un kill — el sync debe ir a la generación viva.
                    worker?.postMessage({ t: "sync", name, v: Number(v) });
                }));
            }
            regCallbacks.set(id, (ok) => {
                if (ok || !active.has(id)) return;
                // El worker no pudo compilar — fallback declarado: la
                // animación corre en el hilo principal, sin cuota,
                // misma regla que `__mainCaptures` (declarado arriba).
                drop(id);
                a.delegate = fallback.animate(wk, timing);
                a.delegate.finished.then(a.resolve, a.reject);
            });
            w.postMessage({
                t: "reg", id, src: wk.src, capture, values, cesm: wk.cesm,
            });
            queueFrame();
            return {
                finished,
                cancel() {
                    if (a.cancelled) return;
                    a.cancelled = true;
                    if (drop(id)) {
                        worker?.postMessage({ t: "cancel", id });
                    }
                    a.delegate?.cancel();
                    a.reject(new Error("animation cancelled"));
                },
            };
        },
        spring(target, to, config) {
            return fallback.spring(target, to, config);
        },
        sequence(steps: AnimationStep[], iterations?: number) {
            return chainAnimation(fallback, steps, iterations);
        },
        schedule(cb) {
            fallback.schedule(cb);
        },
        dispose() {
            kill();
            for (const [, cb] of regCallbacks) cb(false);
            regCallbacks.clear();
        },
    };
}

/** Instala el `WorkerRunner` como runner global del proceso — los
 *  composition roots web (`mountWebApp`, `hydrateUniversal`) lo
 *  llaman una vez antes de montar pantallas. Sin rAF no hace nada:
 *  un host embebido que importe este path habrá instalado el suyo
 *  antes, y en SSR no hay animaciones. */
export function installWorkerRunner(opts?: WorkerRunnerOpts): void {
    if (typeof requestAnimationFrame !== "function") return;
    setWorkletRunner(createWorkerRunner(
        (cb) => requestAnimationFrame(cb), opts));
}
