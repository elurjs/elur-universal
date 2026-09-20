// Backend Android — lado JS del aplicador (Capa 4)
// DOM-free: recibe DisplayOps del reconciler y los empuja al host object
// `ElurBridge` que el runtime nativo (QuickJS-ng/Hermes vía JNI) registra
// en globalThis. La mitad nativa (aplicación a Platform Views) vive en
// targets/android — ElurRenderer.kt.
//
// Contrato con el lado nativo (elurBridge.cpp):
//   JS → nativo:  ElurBridge.flush(json)        — Display List JSON por frame
//                 ElurBridge.flushBinary(bytes) — Display List binario (ABI v2)
//                 ElurBridge.flushOps(f, ops)   — P1-ENC: encode nativo + apply
//   nativo → JS:  __elurCallHandler(name)          — evento discreto
//                 __elurCallHandlerWithString(n,v) — evento con payload (input)
//                 __elurFlush()                    — pide flush pendiente
//   frames:       ElurBridge.requestFrame() → nativo postea un callback de
//                 Choreographer one-shot → __elurCallHandler("__elur_frame")
//                 → tick del WorkletRunner (ADR-0025 MainThreadRunner).

import type { DisplayOp } from "../../transport/format";
import { encodeDisplayList } from "../../transport/format";
import { createMainThreadRunner, setWorkletRunner } from "../../animations/runner";

// Tipo del host object nativo (lo provee el .cpp — no es código nuestro)
interface NativeBridge {
    flush(json: string): void;
    flushBinary?(bytes: ArrayBuffer): void;
    /** P1-ENC: encode en C++ + apply directo — evita el ArrayBuffer JS. */
    flushOps?(frame: number, ops: DisplayOp[]): void;
    /** ADR-0025: postea un frame callback nativo → __elur_frame. */
    requestFrame?(): void;
}

declare const ElurBridge: NativeBridge;

export interface EmbeddedHost {
    emit: (op: DisplayOp) => void;
    flush: () => void;
    dispatchEvent: (handlerName: string, payload?: string) => void;
}

/**
 * Crea el host embebido: batching por frame + dispatch de handlers.
 * `handlers` es el registro de la app (nombre → función JS).
 */
export function createEmbeddedHost(
    handlers: Record<string, (e?: unknown) => void>,
): EmbeddedHost {
    let pending: DisplayOp[] = [];
    let frame = 0;
    let flushScheduled = false;
    // Callbacks de frame pendientes (worklet runner) — el nativo despacha
    // "__elur_frame" una vez por requestFrame; se re-suscriben por frame.
    let frameCbs: Array<(now: number) => void> = [];

    const bridge = (): NativeBridge | undefined =>
        (globalThis as { ElurBridge?: NativeBridge }).ElurBridge;

    const host: EmbeddedHost = {
        emit(op) {
            pending.push(op);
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
            if (handlerName === "__elur_frame") {
                // Los cbs (worklet ticks) emiten sus ops ANTES del commit:
                // viajan en el mismo flush — una llamada nativa por frame.
                flushScheduled = true;
                const cbs = frameCbs;
                frameCbs = [];
                const now = Date.now();
                for (const cb of cbs) cb(now);
                flushScheduled = false;
                host.flush();
                return;
            }
            const fn = handlers[handlerName];
            if (fn) fn(payload);
        },
    };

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
