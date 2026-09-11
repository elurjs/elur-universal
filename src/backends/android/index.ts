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

import type { DisplayOp } from "../../transport/format";
import { encodeDisplayList } from "../../transport/format";

// Tipo del host object nativo (lo provee el .cpp — no es código nuestro)
interface NativeBridge {
    flush(json: string): void;
    flushBinary?(bytes: ArrayBuffer): void;
    /** P1-ENC: encode en C++ + apply directo — evita el ArrayBuffer JS. */
    flushOps?(frame: number, ops: DisplayOp[]): void;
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

    const bridge = (): NativeBridge | undefined =>
        (globalThis as { ElurBridge?: NativeBridge }).ElurBridge;

    const host: EmbeddedHost = {
        emit(op) {
            pending.push(op);
            // Auto-flush por microtask: ops que llegan sin evento nativo
            // (p.ej. resolución async de un component de ruta) se envían
            // solas; los emits síncronos se agrupan en un frame.
            if (!flushScheduled) {
                flushScheduled = true;
                Promise.resolve().then(() => {
                    flushScheduled = false;
                    host.flush();
                });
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
            const fn = handlers[handlerName];
            if (fn) fn(payload);
        },
    };

    // Puntos de entrada que el nativo invoca
    (globalThis as Record<string, unknown>).__elurCallHandler = (name: string) =>
        host.dispatchEvent(name);
    (globalThis as Record<string, unknown>).__elurCallHandlerWithString = (
        name: string, value: string,
    ) => host.dispatchEvent(name, value);
    (globalThis as Record<string, unknown>).__elurFlush = () => host.flush();

    return host;
}
