// Backend Android — lado JS del aplicador (Capa 4)
// DOM-free: recibe DisplayOps del reconciler y los empuja al host object
// `ElurBridge` que el runtime nativo (QuickJS-ng/Hermes vía JNI) registra
// en globalThis. La mitad nativa (aplicación a Platform Views) vive en
// targets/android — ElurRenderer.kt.
//
// Contrato con el lado nativo (elurBridge.cpp):
//   JS → nativo:  ElurBridge.flush(json)        — Display List JSON por frame
//                 ElurBridge.flushBinary(bytes) — Display List binario (ABI v3)
//                 ElurBridge.flushOps(f, ops)   — P1-ENC: encode nativo + apply
//                 ElurBridge.requestFrame()     — frame source (Choreographer)
//   nativo → JS:  __elurCallHandler(name)          — evento discreto
//                 __elurCallHandlerWithString(n,v) — evento con payload (input)
//                 __elurFlush()                    — pide flush pendiente
//                 __elur_commit_ack (payload=frame) — ack de commit aplicado
//                 __elur_frame                     — callback de frame
//   CONTRATO R3.4: el bundle embebido solo puede consultar estos nombres —
//   el resto del host object no es API. Fuera de ElurBridge: Promise,
//   Date.now, JSON, parseInt, console.* (warn/error), setTimeout opcional
//   (guards declaran timeout ausente si falta). Nada de DOM/URL/fetch.
//                 → tick del WorkletRunner (ADR-0025 MainThreadRunner).
//
// R2.3/R2.4/R2.5 — outbound lane:
//   · commitId = `frame` (monotónico por host); el nativo confirma la
//     aplicación con __elur_commit_ack — pendingAcks mide el lag.
//   · surfaceEpoch vive en el host: los apply posteados tras destroy se
//     descartan allí (ElurRenderer.destroyed) — no viaja por el wire.
//   · Continuo = update-text/style/props por (op,id): latest-wins con
//     merge in-place dentro del batch del frame — nunca se descartan
//     estructurales ni discretos (la semántica no se puede dropear;
//     el desborde se cuenta en metrics.droppedContinuous).

import type { DisplayOp } from "../../transport/format";
import { DL_ABI_VERSION, encodeDisplayList } from "../../transport/format";
import { IR_VERSION } from "../../ir/schema";
import { NAV_STATE_VERSION } from "../../router/types";
import { createMainThreadRunner, setWorkletRunner } from "../../animations/runner";

// Tipo del host object nativo (lo provee el .cpp — no es código nuestro)
interface NativeBridge {
    flush(json: string): void;
    flushBinary?(bytes: ArrayBuffer): void;
    /** P1-ENC: encode en C++ + apply directo — evita el ArrayBuffer JS. */
    flushOps?(frame: number, ops: DisplayOp[]): void;
    /** ADR-0025: postea un frame callback nativo → __elur_frame. */
    requestFrame?(): void;
    /**
     * Identidad del motor DECLARADA por el host al registrar el bridge
     * (ADR-0041): "quickjs-ng" | "hermes" | … El runtime nunca la
     * infiere del global (la heurística HermesInternal informaba
     * "quickjs" bajo cualquier engine sin el global — p.ej. Bun/JSC).
     */
    engine?: string;
}

declare const ElurBridge: NativeBridge;

/**
 * Capacidades del host object declaradas por presencia de método —
 * nunca asumidas (ADR-0041). Un host sin flushBinary solo tiene el
 * carril JSON; sin requestFrame el batching cae al microtask.
 */
export interface HostCapabilities {
    flushJson: boolean;
    flushBinary: boolean;
    flushOps: boolean;
    requestFrame: boolean;
}

/**
 * Descriptor explícito del runtime embebido (ADR-0041): lo que el
 * host dice ser y lo que expone. `engine` viene del bridge (o del
 * opts del composition root); las caps se leen del bridge real.
 */
export interface RuntimeDescriptor {
    ir: number;
    dlAbi: number;
    nav: number;
    engine: string;
    caps: HostCapabilities;
}

export interface EmbeddedHost {
    emit: (op: DisplayOp) => void;
    flush: () => void;
    dispatchEvent: (handlerName: string, payload?: string) => void;
    /** Métricas del lane outbound (R2.5): profundidad, coalescencia, acks. */
    metrics: () => {
        depth: number;
        maxDepth: number;
        commits: number;
        acked: number;
        pendingAcks: number;
        coalescedOps: number;
        droppedContinuous: number;
        emittedOps: number;
        /** Frames cuyo flush se difirió al próximo ack (backpressure). */
        deferredByAck: number;
    };
    /**
     * R7.3 — descriptor del contrato que este runtime publica: el host
     * nativo lo consulta en diagnóstico (un mismatch de ABI ya falla
     * ruidoso en el decoder; esto lo hace VISIBLE antes del fallo).
     * `engine` lo declara el host (bridge.engine o opts) — "unknown"
     * cuando ninguno lo declara (ADR-0041).
     */
    versions: () => RuntimeDescriptor;
}

/** Cota del lane outbound (R2.4/V04): al alcanzarla se hace commit
 *  anticipado — NUNCA se descarta una op (update-* es estado final,
 *  no una muestra prescindible). */
const MAX_PENDING = 8192;
/** Commits en vuelo sin ack tolerados (V04): por encima el lane difiere
 *  el flush al próximo ack — el runnable queue del host no crece sin
 *  límite. Solo aplica si el host demostró soportar acks; el escape por
 *  overflow (MAX_PENDING) impide deadlock si los acks se detienen. */
const MAX_IN_FLIGHT = 4;

/** Ops coalescibles por (op,id): valores continuos — style/props/text.
 *  Structural y eventos discretos quedan fuera por diseño. */
function mergeableKey(op: DisplayOp): string | undefined {
    const id = (op as { id?: number }).id;
    if (id === undefined) return undefined;
    switch (op.op) {
        case "update-text":
        case "update-style":
        case "update-props":
        case "update-platform-view-props":
            return `${op.op}:${id}`;
        default:
            return undefined;
    }
}

/** Merge in-place de una op continua nueva sobre la ya pendiente (R2.4):
 *  text reemplaza; style/props mergean por clave — nada se pierde. */
function mergeInto(prev: DisplayOp, next: DisplayOp): void {
    if (next.op === "update-text") {
        (prev as { value?: unknown }).value = (next as { value?: unknown }).value;
    } else if (next.op === "update-style") {
        const p = prev as { style?: Record<string, unknown> };
        p.style = Object.assign(p.style ?? {}, (next as { style?: object }).style);
    } else {
        const p = prev as { changedProps?: Record<string, unknown> };
        p.changedProps = Object.assign(
            p.changedProps ?? {}, (next as { changedProps?: object }).changedProps,
        );
    }
}

/**
 * Crea el host embebido: batching por frame + dispatch de handlers.
 * `handlers` es el registro de la app (nombre → función JS).
 * `opts.engine` declara el motor cuando el host object no lo expone
 * (tests, bridge legacy) — tiene prioridad sobre `bridge.engine`.
 */
export function createEmbeddedHost(
    handlers: Record<string, (e?: unknown) => void>,
    opts?: { engine?: string },
): EmbeddedHost {
    let pending: DisplayOp[] = [];
    let frame = 0;
    let flushScheduled = false;
    // Callbacks de frame pendientes (worklet runner) — el nativo despacha
    // "__elur_frame" una vez por requestFrame; se re-suscriben por frame.
    let frameCbs: Array<(now: number) => void> = [];

    // R2.4/R2.5 — estado del lane outbound
    const pendingKeys = new Map<string, number>(); // mergeableKey → índice
    // V04 — barrera de coalescing: una op continua solo puede fusionarse
    // con otra pendiente si NO hay ops no-coalescibles entre medias (un
    // attach-event entre dos update-props del mismo nodo separa las
    // fusiones — mergear a través reordenaría props antes del attach).
    let barrier = 0;
    let lastAcked = 0;                             // commitId confirmado por el host
    let ackSeen = false;                           // el host soporta acks (R2.3)
    let coalescedOps = 0;
    let droppedContinuous = 0;
    let emittedOps = 0;
    let maxDepth = 0;
    let deferredByAck = 0;                         // frames diferidos por stall

    const bridge = (): NativeBridge | undefined =>
        (globalThis as { ElurBridge?: NativeBridge }).ElurBridge;

    const host: EmbeddedHost = {
        emit(op) {
            // Latest-wins por (op,id) en continuas (R2.4): merge in-place
            // — orden conservado, la op pendiente absorbe el valor nuevo.
            const key = mergeableKey(op);
            if (key !== undefined) {
                const at = pendingKeys.get(key);
                if (at !== undefined && at >= barrier) {
                    mergeInto(pending[at], op);
                    coalescedOps++;
                } else {
                    // Tras una barrera la misma clave es una op NUEVA —
                    // apunta el mapa a la copia posterior.
                    pendingKeys.set(key, pending.length);
                    pending.push(op);
                }
            } else {
                pending.push(op);
                barrier = pending.length;  // esta op es barrera de merge
            }
            emittedOps++;
            // Overflow (V04): commit anticipado en vez de descartar — la
            // op ya está dentro; el estado final no se pierde jamás.
            if (pending.length >= MAX_PENDING) {
                flushScheduled = false;
                host.flush();
            }
            if (pending.length > maxDepth) maxDepth = pending.length;
            // CONTRATO F02: el commit ocurre en la frontera de frame —
            // requestFrame postea un callback de Choreographer (__elur_frame)
            // y todas las ops acumuladas viajan en UN flush por frame.
            // Sin frame source (bridge legacy o test) se cae al microtask.
            if (!flushScheduled) {
                flushScheduled = true;
                const b = bridge();
                if (b?.requestFrame) {
                    b.requestFrame();
                } else {
                    Promise.resolve().then(() => {
                        flushScheduled = false;
                        host.flush();
                    });
                }
            }
        },
        flush() {
            if (pending.length === 0) return;
            frame++;
            const ops = pending;
            pending = [];
            pendingKeys.clear();
            barrier = 0;
            const b = bridge();
            // Binario ABI v2 default (ADR-0008/0015). P1-ENC: si el bridge
            // expone flushOps, encode+apply en C++ sin ArrayBuffer intermedio.
            if (b?.flushOps) {
                b.flushOps(frame, ops);
            } else if (b?.flushBinary) {
                b.flushBinary(encodeDisplayList({ frame, ops }));
            } else {
                b?.flush(JSON.stringify({ frame, ops }));
            }
        },
        dispatchEvent(handlerName, payload) {
            // R2.3: ack de commit aplicado por el host (main thread).
            if (handlerName === "__elur_commit_ack") {
                const n = parseInt(String(payload), 10);
                if (n > lastAcked) { lastAcked = n; ackSeen = true; }
                // Stall resuelto: si había ops diferidas por backpressure,
                // el ack libera el siguiente commit (V04).
                if (pending.length > 0) host.flush();
                return;
            }
            if (handlerName === "__elur_frame") {
                // Los cbs (worklet ticks) emiten sus ops ANTES del commit:
                // viajan en el mismo flush — una llamada nativa por frame.
                flushScheduled = true;
                const cbs = frameCbs;
                frameCbs = [];
                const now = Date.now();
                for (const cb of cbs) cb(now);
                flushScheduled = false;
                // V04 — backpressure por ack: con MAX_IN_FLIGHT commits
                // sin confirmar se difiere el flush al próximo ack (el
                // runnable queue del host no crece). El escape lo pone
                // el overflow de emit() (MAX_PENDING) — jamás se pierde
                // una op. Hosts sin acks nunca activan el defer.
                const stalled =
                    ackSeen && frame - lastAcked >= MAX_IN_FLIGHT;
                if (stalled && pending.length < MAX_PENDING) {
                    deferredByAck++;
                } else {
                    host.flush();
                }
                return;
            }
            const fn = handlers[handlerName];
            if (fn) fn(payload);
        },
        // R2.5 — métricas del lane outbound, exportables al cerrar sesión.
        metrics: () => ({
            depth: pending.length,
            maxDepth,
            commits: frame,
            acked: lastAcked,
            pendingAcks: frame - lastAcked,
            coalescedOps,
            droppedContinuous,
            emittedOps,
            deferredByAck,
        }),
        versions: () => {
            const b = bridge();
            return {
                ir: IR_VERSION,
                dlAbi: DL_ABI_VERSION,
                nav: NAV_STATE_VERSION,
                // ADR-0041: identidad declarada, nunca inferida —
                // "unknown" es una respuesta honesta cuando el host
                // no declara (heurística ausente ≠ quickjs).
                engine: opts?.engine ?? b?.engine ?? "unknown",
                caps: {
                    flushJson: typeof b?.flush === "function",
                    flushBinary: typeof b?.flushBinary === "function",
                    flushOps: typeof b?.flushOps === "function",
                    requestFrame: typeof b?.requestFrame === "function",
                },
            };
        },
    };

    // R7.3: publicación en diagnóstico — una línea al boot, visible en
    // logcat junto a las versiones que el host declara de su lado.
    if (typeof console !== "undefined" && console.log) {
        const v = host.versions();
        const caps = Object.keys(v.caps)
            .filter((k) => v.caps[k as keyof HostCapabilities])
            .join(",");
        console.log(
            `[elur] runtime: ir=${v.ir} dlAbi=${v.dlAbi} nav=${v.nav} ` +
            `engine=${v.engine} caps=${caps || "none"}`,
        );
    }

    // MainThreadRunner con frame source nativa: ElurBridge.requestFrame()
    // → Choreographer one-shot → __elur_frame. Si el bridge no lo expone
    // (runtime viejo), el runner queda sin instalar y animate() no-opea.
    const b0 = bridge();
    if (b0?.requestFrame) {
        setWorkletRunner(
            createMainThreadRunner((cb) => {
                frameCbs.push(cb);
                b0.requestFrame!();
            }),
        );
    }

    // Puntos de entrada que el nativo invoca
    (globalThis as Record<string, unknown>).__elurCallHandler = (name: string) =>
        host.dispatchEvent(name);
    (globalThis as Record<string, unknown>).__elurCallHandlerWithString = (
        name: string, value: string,
    ) => host.dispatchEvent(name, value);
    (globalThis as Record<string, unknown>).__elurFlush = () => host.flush();

    return host;
}
