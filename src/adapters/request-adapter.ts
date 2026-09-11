// ─────────────────────────────────────────────────────────────────────
// RequestAdapter — Contrato A para SSR (Elur Kit)
// ─────────────────────────────────────────────────────────────────────
// La request entrante ES un push inicial.
// revert() nunca se llama (no hay URL visible en servidor).
// Un redirect de guard se traduce a un 302 HTTP real (lo hace Kit).

import type { HistoryAdapter } from "../router/types";

export type RequestAdapterOptions = {
    /** URL inicial de la request (pathname + query). */
    url: string;
    /** Callback cuando el router commitea el estado inicial. */
    onInitialCommit?: (url: string) => void;
};

export function createRequestAdapter(options: RequestAdapterOptions): HistoryAdapter {
    let started = false;

    return {
        start(emit) {
            // La request ES el primer push
            if (!started) {
                started = true;
                emit({ type: "push", url: options.url });
            }
        },

        onCommit(_entry, _action) {
            // En SSR no hay history que sincronizar.
            // Kit lee el estado del router directamente despues de resolve.
            if (options.onInitialCommit) {
                options.onInitialCommit(_entry.match.url);
            }
        },

        revert(_url) {
            // No-op en SSR: un guard que rechaza se maneja via redirect → 302
        },

        dispose() { },
    };
}
