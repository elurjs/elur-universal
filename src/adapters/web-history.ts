// WebHistoryAdapter — Contrato A para SPA web
// Traduce eventos del navegador (popstate) a intents del router.
// Sincroniza history.pushState/replaceState en onCommit.
// Scroll restoration via history.state.
//
// Modo hydrate (ADR-0019): durante el replay del stack SSR los commits
// hacen replaceState — el navegador ya está en la URL correcta y no hay
// entradas que añadir. `endHydration()` vuelve a pushState normal.

import type { HistoryAdapter, RouteEntry } from "../router/types";

export type WebHistoryOptions = {
    /** true durante el replay de hidratación (commits → replaceState). */
    hydrate?: boolean;
};

// Scroll state por entry: window.scrollY + scrollTop de cada
// [data-elur-scroll] (marcado por el backend / serializador SSR).
type ScrollState = {
    scrollX: number;
    scrollY: number;
    views: Record<string, { x: number; y: number }>;
};

function captureScroll(): ScrollState {
    const views: Record<string, { x: number; y: number }> = {};
    for (const el of Array.from(
        document.querySelectorAll<HTMLElement>("[data-elur-scroll]"))) {
        const id = el.getAttribute("data-elur-id");
        if (id) views[id] = { x: el.scrollLeft, y: el.scrollTop };
    }
    return { scrollX: window.scrollX, scrollY: window.scrollY, views };
}

function restoreScroll(state: ScrollState): void {
    window.scrollTo(state.scrollX, state.scrollY);
    for (const [id, pos] of Object.entries(state.views ?? {})) {
        const el = document.querySelector<HTMLElement>(
            `[data-elur-scroll][data-elur-id="${id}"]`);
        if (el) { el.scrollLeft = pos.x; el.scrollTop = pos.y; }
    }
}

export function createWebHistoryAdapter(options: WebHistoryOptions = {}): HistoryAdapter & {
    endHydration(): void;
} {
    let popstateHandler: ((e: PopStateEvent) => void) | null = null;
    let scrollHandler: (() => void) | null = null;
    let hydrating = options.hydrate === true;

    return {
        start(emit) {
            popstateHandler = (ev) => {
                // popstate → intent "back" (el router decide si puede pop)
                emit({ type: "back" });
                // Restaurar el scroll del entry destino — su state ya
                // llevaba su scroll (guardado por el scroll listener).
                const target = (ev.state as { scroll?: ScrollState } | null)?.scroll;
                if (target) {
                    requestAnimationFrame(() => restoreScroll(target));
                }
            };
            window.addEventListener("popstate", popstateHandler);

            // El scroll del entry vivo se guarda CONTINUAMENTE en su
            // history.state — al hacer pop, el state del saliente ya lleva
            // su última posición (post-pop history.state es el destino).
            let pending = false;
            scrollHandler = () => {
                if (pending) return;
                pending = true;
                requestAnimationFrame(() => {
                    pending = false;
                    const st = (window.history.state ?? {}) as Record<string, unknown>;
                    window.history.replaceState(
                        { ...st, scroll: captureScroll() },
                        "",
                        window.location.href,
                    );
                });
            };
            window.addEventListener("scroll", scrollHandler, { passive: true });
        },

        onCommit(entry: RouteEntry, action: "push" | "replace" | "pop") {
            const url = entry.match.url;
            // Estado inicial del entry nuevo: scroll en 0; el popstate
            // handler ya guardó el scroll del saliente en su propio state.
            const state = { entryId: entry.id, scroll: { scrollX: 0, scrollY: 0, views: {} } };

            // Hydrate: el stack SSR se re-siembra — cada commit es un
            // replaceState sobre la URL actual (no añadir al history).
            if (hydrating || action === "replace" || action === "pop") {
                window.history.replaceState(state, "", url);
            } else {
                window.history.pushState(state, "", url);
            }
        },

        revert(url: string) {
            // Un guard rechazo un popstate: restaurar la URL visible
            window.history.pushState({}, "", url);
        },

        endHydration() {
            hydrating = false;
        },

        dispose() {
            if (popstateHandler) {
                window.removeEventListener("popstate", popstateHandler);
                popstateHandler = null;
            }
            if (scrollHandler) {
                window.removeEventListener("scroll", scrollHandler);
                scrollHandler = null;
            }
        },
    };
}
