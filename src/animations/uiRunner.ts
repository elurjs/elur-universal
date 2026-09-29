// Capa 6 — UIThreadRunner (ADR-0025/0087): segundo contexto QuickJS-ng
// en el hilo de UI. `animate(worklet)` envía un spec serializable al
// host — el worklet se re-evalúa allí con proxies de signal y sus
// writes se aplican directos a las Views (subconjunto compositor, ver
// uiBindings.ts): el hilo JS principal no interviene por tick.
//
// Wire (fire-and-forget JS→host; resultados por __elur_uiwk):
//   ElurBridge.uiWorkletStart(specJson)        — registra el spec
//   ElurBridge.uiWorkletCancel(id)             — cancela el driver UI
//   ElurBridge.uiWorkletSyncSignal(name, v)    — write main→UI fuera
//                                                del ciclo del worklet
//   ElurBridge.uiWorkletReset()                — teardown de sesión
//   __elur_uiwk '{"id","status":"done|cancelled","finals":{name:v}}'
//
// specJson = {id, src, capture:{local:signalName}, timing,
//             binds:{signalName:[[viewId,styleKey]]}, values:{signal:v}}
//
// Elegibilidad (compositor-elegible): el worklet captura ≥1 signal Y
// al menos una de ellas está ligada a una clave del whitelist — sin
// binds el trabajo en UI sería inútil (p.ej. un pump que solo muta
// modelo/layout). Un worklet no elegible va al fallback declarado:
// el MainThreadRunner, que también recibe spring() y schedule().
//
// Sincronización explícita de signals (R6.2): al registrar, `values`
// siembra el espejo UI; durante la vida del worklet un `watch` por
// signal propaga writes del contexto principal (uiWorkletSyncSignal);
// al "done", `finals` se escriben de vuelta a los signals reales —
// el efecto de binding re-emite la clave por la vía normal
// (idempotente: la View ya está en ese valor).

import { watch, type Signal } from "@elurjs/core/signals";
import type { AnimationHandle, WorkletRunner } from "./runner";
import type { Worklet, WorkletTiming } from "./worklet";
import { signalNameOf } from "../ir/signal-names";
import { uiBindCollect } from "./uiBindings";
import { uiScrollDrain, uiScrollOnChange } from "./scrollWorklets";
import { uiGestureDrain, uiGestureOnChange } from "./gestureWorklets";
import { uiBindWkDrain, uiBindWkOnChange } from "./bindWorklets";
import { emitCaptureWarning } from "./captureCheck";
import type { AnimationStep } from "./runner";
import { chainAnimation } from "./compose";

/** Bridge nativo mínimo que exige el runner — lo provee el host. */
export interface UiWorkletBridge {
    uiWorkletStart(specJson: string): void;
    uiWorkletCancel(id: string): void;
    uiWorkletSyncSignal?(name: string, v: number): void;
    uiWorkletReset?(): void;
}

/** Resultado del host — lo despacha el composition root (__elur_uiwk). */
export type UiResult = {
    id: string;
    status: string;
    finals?: Record<string, number>;
};

export function createUiThreadRunner(
    bridge: UiWorkletBridge,
    /** Runner principal — fallback declarado (ADR-0025). */
    fallback: WorkletRunner,
): WorkletRunner & { onResult(r: UiResult): void; dispose(): void } {
    // Ids monotónicos por proceso (globalThis, no por runner): tras un
    // dispose→restart el seq por-instancia reemitiría "uiwk-1" y un
    // result tardío de la sesión muerta encontraría slot vivo en la
    // nueva — el guard de id desconocido solo funciona si los ids no
    // se reutilizan jamás dentro del proceso.
    const g = globalThis as { __elurUiwkSeq?: number };
    if (typeof g.__elurUiwkSeq !== "number") g.__elurUiwkSeq = 0;
    type Slot = {
        signals: Record<string, Signal<unknown>>;
        resolve: () => void;
        reject: (e: Error) => void;
        unwatch: Array<() => void>;
    };
    const pending = new Map<string, Slot>();
    // Tombstones: cancel() rechaza al instante pero el "cancelled"
    // nativo llega después con los finals del punto de corte — sin el
    // tombstone se descartarían y el modelo divergiría de la vista.
    const cancelled = new Map<string, Record<string, Signal<unknown>>>();

    // Detección de conflictos compositor (capacidad exclusiva §3): el
    // registry conoce el grafo signal→(viewId,key) completo — dos
    // worklets vivos escribiendo el mismo destino es detectable al
    // registrar. Política determinista: último-registrado gana (orden
    // de eval del prelude ya lo hace así) y la colisión se declara con
    // un warn por par — nunca silencio como en otros frameworks.
    const bindOwner = new Map<string, string>();     // "viewId:key" → spec id
    const specTargets = new Map<string, Set<string>>();
    const conflictWarned = new Set<string>();

    const claimBinds = (
        id: string,
        binds: Record<string, Array<[number, string]>>,
    ) => {
        const targets = new Set<string>();
        for (const arr of Object.values(binds)) {
            for (const [viewId, key] of arr) targets.add(`${viewId}:${key}`);
        }
        specTargets.set(id, targets);
        for (const t of targets) {
            const owner = bindOwner.get(t);
            if (owner !== undefined && owner !== id) {
                const [a, b] = owner < id ? [owner, id] : [id, owner];
                const pair = `${a}|${b}|${t}`;
                if (!conflictWarned.has(pair)) {
                    conflictWarned.add(pair);
                    emitCaptureWarning(
                        `[elur] conflicto compositor: '${owner}' y '${id}' ` +
                        `escriben ${t} — último-registrado gana por orden de eval`,
                    );
                }
            }
            bindOwner.set(t, id);
        }
    };
    const releaseBinds = (id: string) => {
        const ts = specTargets.get(id);
        if (!ts) return;
        specTargets.delete(id);
        for (const t of ts) if (bindOwner.get(t) === id) bindOwner.delete(t);
    };

    const drop = (id: string): Slot | undefined => {
        const slot = pending.get(id);
        if (!slot) return undefined;
        pending.delete(id);
        releaseBinds(id);
        for (const u of slot.unwatch) u();
        return slot;
    };

    const applyFinals = (
        signals: Record<string, Signal<unknown>>,
        finals: Record<string, number>,
    ) => {
        for (const [local, sig] of Object.entries(signals)) {
            const name = signalNameOf(sig) ?? local;
            const v = finals[name];
            if (typeof v === "number") sig.value = v;
        }
    };

    // Handle pendiente común a animate/spring: promesa + sync watch +
    // cancel con tombstone (los finals del corte llegan al modelo por
    // el "cancelled" tardío aunque la promesa ya rechazó).
    const track = (
        id: string,
        signals: Record<string, Signal<unknown>>,
    ): AnimationHandle => {
        const unwatch: Array<() => void> = [];
        const finished = new Promise<void>((resolve, reject) => {
            pending.set(id, { signals, resolve, reject, unwatch });
        });
        if (bridge.uiWorkletSyncSignal) {
            for (const sig of Object.values(signals)) {
                const name = signalNameOf(sig);
                if (!name) continue;
                const sync = bridge.uiWorkletSyncSignal;
                unwatch.push(
                    watch(sig, (v) => {
                        if (pending.has(id)) sync(name, Number(v));
                    }),
                );
            }
        }
        return {
            finished,
            cancel() {
                const slot = drop(id);
                if (!slot) return;
                cancelled.set(id, slot.signals);
                bridge.uiWorkletCancel(id);
                slot.reject(new Error("ui worklet cancelled"));
            },
        };
    };

    // ADR-0087 §scroll/§gestures — feed-worklets: drivers continuos
    // alimentados por el host (offset del RecyclerView, canal táctil)
    // sin despertar el JsThread. Nunca hacen done; mueren con el nodo
    // (cancel) o con la sesión (reset). Un feed-worklet sin binds
    // compositor no cruza: su trabajo sería invisible en UI y el feed
    // quedaría pagando.
    const emitFeed = (
        nodeId: number,
        wk: Worklet | null,
        live: Map<number, string>,
        kind: string,
        extra: Record<string, unknown>,
        requiresBinds = true,
    ) => {
        const prev = live.get(nodeId);
        if (prev !== undefined) {
            live.delete(nodeId);
            const slot = drop(prev);
            if (slot) {
                cancelled.set(prev, slot.signals);
                slot.reject(new Error(`ui ${kind} worklet cancelled`));
            }
            bridge.uiWorkletCancel(prev);
        }
        if (!wk) return;
        const capture: Record<string, string> = {};
        const values: Record<string, unknown> = {};
        const names: string[] = [];
        for (const [local, sig] of Object.entries(wk.signals)) {
            const name = signalNameOf(sig) ?? local;
            capture[local] = name;
            values[name] = sig.value;
            names.push(name);
        }
        const binds = uiBindCollect(names);
        // kind:"bind" escribe por el proxy `row` (itemView del bind),
        // no por binds de signal — cruza aunque binds sea vacío.
        if (requiresBinds && Object.keys(binds).length === 0) return;
        const id = "uiwk-" + (++g.__elurUiwkSeq!);
        live.set(nodeId, id);
        const spec = {
            id, kind, src: wk.src, capture, binds, values,
            cesm: wk.cesm, ...extra,
        };
        // El handle es interno (la API declarativa no lo expone) — el
        // reject del drop sería un unhandled rejection espurio.
        track(id, wk.signals).finished.catch(() => { });
        claimBinds(id, binds);
        bridge.uiWorkletStart(JSON.stringify(spec));
    };

    // scrollFx: la signal externa es "__scroll_<nodeId>" (convención del
    // prelude + feed nativo de ElurListView.uiScrollReport).
    const scrollLive = new Map<number, string>();
    const emitScroll = (nodeId: number, wk: Worklet | null) =>
        emitFeed(nodeId, wk, scrollLive, "scroll", { scroll: `__scroll_${nodeId}` });
    const unsubScroll = uiScrollOnChange(emitScroll);
    for (const [nodeId, wk] of uiScrollDrain()) emitScroll(nodeId, wk);

    // dragFx: el canal táctil nativo alimenta "__drag_<nodeId>_dx|_dy|_p|
    // _vx|_vy" (delta lógico desde el down, fase 1=down/2=move/0=up y
    // velocidad en lógicas/s al soltar); `drag` es el viewId cuyo
    // OnTouchListener adjunta el host. `release` (ADR-0089 §gestures)
    // arma el settle post-release con nombres locales — el prelude los
    // resuelve por spec.capture.
    const dragLive = new Map<number, string>();
    const emitDrag = (nodeId: number, wk: Worklet | null) =>
        emitFeed(nodeId, wk, dragLive, "drag", {
            drag: nodeId,
            ...(wk?.release ? { release: wk.release } : {}),
        });
    const unsubDrag = uiGestureOnChange(emitDrag);
    for (const [nodeId, wk] of uiGestureDrain()) emitDrag(nodeId, wk);

    // rowFx: evaluado síncrono dentro del onBindViewHolder nativo —
    // fn(position, row); `list` es el nodeId de la lista. Sin binds
    // propios: el proxy `row` es el canal de escritura.
    const bindLive = new Map<number, string>();
    const emitBind = (nodeId: number, wk: Worklet | null) =>
        emitFeed(nodeId, wk, bindLive, "bind", { list: nodeId }, false);
    const unsubBind = uiBindWkOnChange(emitBind);
    for (const [nodeId, wk] of uiBindWkDrain()) emitBind(nodeId, wk);

    return {
        animate(wk: Worklet, timing: WorkletTiming = {}): AnimationHandle {
            const capture: Record<string, string> = {};
            const values: Record<string, unknown> = {};
            const names: string[] = [];
            for (const [local, sig] of Object.entries(wk.signals)) {
                const name = signalNameOf(sig) ?? local;
                capture[local] = name;
                values[name] = sig.value;
                names.push(name);
            }
            const binds = uiBindCollect(names);
            // Sin binds compositor la ejecución en UI es coste puro —
            // el worklet pertenece al contexto principal (declarado).
            if (names.length === 0 || Object.keys(binds).length === 0) {
                return fallback.animate(wk, timing);
            }
            const id = "uiwk-" + (++g.__elurUiwkSeq!);
            const spec = {
                id,
                src: wk.src,
                capture,
                timing,
                binds,
                values,
                cesm: wk.cesm,
            };
            const handle = track(id, wk.signals);
            claimBinds(id, binds);
            bridge.uiWorkletStart(JSON.stringify(spec));
            return handle;
        },
        spring(target, to, config = {}) {
            const name = signalNameOf(target);
            const binds = name ? uiBindCollect([name]) : {};
            // Spring sin binds compositor pertenece al runner principal
            // (declarado) — el contexto UI solo gana si el write llega
            // directo a una View.
            if (!name || Object.keys(binds).length === 0) {
                return fallback.spring(target, to, config);
            }
            const id = "uiwk-" + (++g.__elurUiwkSeq!);
            // Driver paramétrico: sin src de usuario — la física la
            // ejecuta el prelude del contexto UI (mismo semi-implicit
            // Euler que runner.ts). `s` es el nombre local canónico.
            const spec = {
                id,
                kind: "spring",
                capture: { s: name },
                binds,
                values: { [name]: target.value },
                spring: {
                    to,
                    stiffness: config.stiffness ?? 170,
                    damping: config.damping ?? 20,
                    mass: config.mass ?? 1,
                    velocity: config.velocity ?? 0,
                    epsilon: config.epsilon ?? 0.01,
                },
            };
            const handle = track(id, { s: target });
            claimBinds(id, binds);
            bridge.uiWorkletStart(JSON.stringify(spec));
            return handle;
        },
        // ADR-0089 §sequence — spec kind:"seq": la composición entera
        // cruza una vez y corre en el contexto UI. Cada tramo animate
        // lleva su propio capture (los locales son por worklet — dos
        // tramos pueden usar el mismo local para signals distintas);
        // los tramos spring referencian la signal por su nombre global.
        // spec.capture son pseudo-locales únicos: su única función es
        // sembrar values y producir los finals de TODAS las signals.
        sequence(steps: AnimationStep[], iterations = 1): AnimationHandle {
            const capture: Record<string, string> = {};
            const signals: Record<string, Signal<unknown>> = {};
            const values: Record<string, unknown> = {};
            const names: string[] = [];
            const cesm: Record<string, string> = {};
            let hasCesm = false;
            const specSteps: Array<Record<string, unknown>> = [];
            const addSignal = (local: string, sig: Signal<unknown>) => {
                const name = signalNameOf(sig) ?? local;
                capture[local] = name;
                signals[local] = sig;
                if (values[name] === undefined) values[name] = sig.value;
                if (!names.includes(name)) names.push(name);
            };
            for (const step of steps) {
                if (step.kind === "spring") {
                    const name = signalNameOf(step.signal) ?? `seqs${specSteps.length}`;
                    addSignal(`seqs${specSteps.length}`, step.signal);
                    const cfg = step.config ?? {};
                    specSteps.push({
                        kind: "spring",
                        name,
                        spring: {
                            to: step.to,
                            stiffness: cfg.stiffness ?? 170,
                            damping: cfg.damping ?? 20,
                            mass: cfg.mass ?? 1,
                            velocity: cfg.velocity ?? 0,
                            epsilon: cfg.epsilon ?? 0.01,
                        },
                    });
                } else {
                    for (const [local, sig] of Object.entries(step.wk.signals)) {
                        addSignal(`seq${specSteps.length}:${local}`, sig);
                    }
                    if (step.wk.cesm) {
                        for (const [a, r] of Object.entries(step.wk.cesm)) {
                            cesm[a] = r;
                            hasCesm = true;
                        }
                    }
                    specSteps.push({
                        kind: "animate",
                        src: step.wk.src,
                        timing: step.timing,
                        capture: Object.fromEntries(
                            Object.entries(step.wk.signals).map(
                                ([local, sig]) => [local, signalNameOf(sig) ?? local],
                            ),
                        ),
                    });
                }
            }
            const binds = uiBindCollect(names);
            if (names.length === 0 || Object.keys(binds).length === 0) {
                return chainAnimation(fallback, steps, iterations);
            }
            const id = "uiwk-" + (++g.__elurUiwkSeq!);
            const spec = {
                id,
                kind: "seq",
                capture,
                binds,
                values,
                cesm: hasCesm ? cesm : undefined,
                steps: specSteps,
                iterations,
            };
            const handle = track(id, signals);
            claimBinds(id, binds);
            bridge.uiWorkletStart(JSON.stringify(spec));
            return handle;
        },
        schedule(cb) {
            fallback.schedule(cb);
        },
        onResult(r: UiResult) {
            // Guard de sesión: un done tardío de otra sesión/generación
            // no encuentra slot ni tombstone y se descarta (R6.2: cero
            // callbacks de sesiones cerradas).
            const tomb = cancelled.get(r.id);
            if (tomb) {
                cancelled.delete(r.id);
                applyFinals(tomb, r.finals ?? {});
                return;
            }
            const slot = drop(r.id);
            if (!slot) return;
            // Sync back UI→main: el valor final del proxy vuelve al
            // signal real — el efecto reactivo re-aplica la clave por
            // la vía normal (idempotente: la View ya está en ese valor).
            applyFinals(slot.signals, r.finals ?? {});
            if (r.status === "done") slot.resolve();
            else slot.reject(new Error("ui worklet cancelled"));
        },
        dispose() {
            unsubScroll();
            unsubDrag();
            unsubBind();
            scrollLive.clear();
            dragLive.clear();
            bindLive.clear();
            bindOwner.clear();
            specTargets.clear();
            conflictWarned.clear();
            bridge.uiWorkletReset?.();
            for (const [id] of pending) {
                const slot = drop(id);
                slot?.reject(new Error("ui worklet session reset"));
            }
            pending.clear();
            cancelled.clear();
        },
    };
}
