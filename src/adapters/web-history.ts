// ─────────────────────────────────────────────────────────────────────
// WebHistoryAdapter — Contrato A para SPA web
// ─────────────────────────────────────────────────────────────────────
// Traduce eventos del navegador (popstate) a intents del router.
// Sincroniza history.pushState/replaceState en onCommit.
// Scroll restoration via history.state.

import type { HistoryAdapter, RouteEntry } from "../router/types";

export function createWebHistoryAdapter(): HistoryAdapter {
    let popstateHandler: ((e: PopStateEvent) => void) | null = null;

    return {
        start(emit) {
            popstateHandler = () => {
                // popstate → intent "back" (el router decide si puede pop)
                emit({ type: "back" });
            };

            window.addEventListener("popstate", popstateHandler);
        },

        onCommit(entry: RouteEntry, action: "push" | "replace" | "pop") {
            const url = entry.match.url;

            if (action === "push") {
                window.history.pushState(
                    { entryId: entry.id, scrollX: 0, scrollY: 0 },
                    "",
                    url,
                );
            } else if (action === "replace") {
                window.history.replaceState(
                    { entryId: entry.id, scrollX: 0, scrollY: 0 },
                    "",
                    url,
                );
            } else if (action === "pop") {
                // JS-initiated back: el navegador no movio el stack,
                // hay que sincronizar la URL con replaceState.
                // (Si vino de popstate, el navegador ya cambio la URL
                // y replaceState no causa daño — la URL es la misma.)
                window.history.replaceState(
                    { entryId: entry.id, scrollX: 0, scrollY: 0 },
                    "",
                    url,
                );
            }
        },

        revert(url: string) {
            // Un guard rechazo un popstate: restaurar la URL visible
            window.history.pushState({}, "", url);
        },

        dispose() {
            if (popstateHandler) {
                window.removeEventListener("popstate", popstateHandler);
                popstateHandler = null;
            }
        },
    };
}
