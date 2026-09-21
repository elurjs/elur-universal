// WebHistoryAdapter — Contrato A para SPA web
// Traduce eventos del navegador (popstate) a intents del router.
// Sincroniza history.pushState/replaceState en onCommit.
// Scroll restoration via history.state.
//
// Modo hydrate (ADR-0019): durante el replay del stack SSR los commits
// hacen replaceState — el navegador ya está en la URL correcta y no hay
// entradas que añadir. `endHydration()` vuelve a pushState normal.
//
// R3.7 — popstate navega al DESTINO REAL, no un pop ciego:
// cada entry lleva `elurIdx` (índice propio monotónico) + `entryId` en
// history.state. popstate calcula el delta entre el idx aterrizado y el
// actual → intent `goto` con el entryId destino (cubre forward y go(n)).
// Un guard que veta → revert() hace history.go(-delta): el navegador
// vuelve al entry origen CON SU STATE intacto (pushState lo perdería).

import type { HistoryAdapter, RouteEntry } from "../router/types";

export type WebHistoryOptions = {
    /** true durante el replay de hidratación (commits → replaceState). */
    hydrate?: boolean;
    /**
     * Cómo se difiere la restauración de scroll tras un commit (V10).
     * Default: un rAF — suficiente cuando el applier corre por rAF en el
     * mismo frame. Con montaje asíncrono (importer/loader) el host pasa
     * una versión settle-aware: `host.settled().then(rAF)` — restaurar
     * antes de que la pantalla exista haría buscar scrollers ausentes.
     */
    deferRestore?: (cb: () => void) => void;
};

// Scroll state por entry: window.scrollY + scrollTop de cada
// [data-elur-scroll] (marcado por el backend / serializador SSR).
// La clave del scroller es su data-elur-name si lo tiene (estable entre
// remounts — el id numérico puede cambiar) o el data-elur-id si es
// anónimo (V10: identidad lo más estable que el IR permita).
type ScrollState = {
    scrollX: number;
    scrollY: number;
    views: Record<string, { x: number; y: number }>;
};

type ElurHistoryState = {
    elurIdx?: number;
    entryId?: string;
    scroll?: ScrollState;
};

/** Clave estable del scroller: nombre de autoría (data-elur-name)
 *  sobrevive a un remount; el id numérico es fallback para anónimos. */
function scrollKeyOf(el: HTMLElement): string | null {
    return el.getAttribute("data-elur-name")
        ?? el.getAttribute("data-elur-id");
}

function captureScroll(): ScrollState {
    const views: Record<string, { x: number; y: number }> = {};
    for (const el of Array.from(
        document.querySelectorAll<HTMLElement>("[data-elur-scroll]"))) {
        const key = scrollKeyOf(el);
        if (key) views[key] = { x: el.scrollLeft, y: el.scrollTop };
    }
    return { scrollX: window.scrollX, scrollY: window.scrollY, views };
}

function restoreScroll(state: ScrollState): void {
    window.scrollTo(state.scrollX, state.scrollY);
    for (const [key, pos] of Object.entries(state.views ?? {})) {
        const el = document.querySelector<HTMLElement>(
            `[data-elur-scroll][data-elur-name="${key}"],` +
            `[data-elur-scroll][data-elur-id="${key}"]`);
        if (el) { el.scrollLeft = pos.x; el.scrollTop = pos.y; }
    }
}

export function createWebHistoryAdapter(options: WebHistoryOptions = {}): HistoryAdapter & {
    endHydration(): void;
} {
    let popstateHandler: ((e: PopStateEvent) => void) | null = null;
    let scrollHandler: ((e: Event) => void) | null = null;
    let hydrating = options.hydrate === true;
    // rAFs pendientes — cancelados en dispose (V10): un capture/restore
    // en vuelo no debe tocar history.state de un adapter muerto.
    let captureRaf = 0;
    let restoreRaf = 0;
    let disposed = false;
    const deferRestore = options.deferRestore
        ?? ((cb: () => void) => { restoreRaf = requestAnimationFrame(cb); });

    // Índice propio de la entrada actual (elurIdx). El inicial se lee del
    // state — 0 si la entrada no es nuestra (arranque frío / externa).
    let myIdx = (window.history.state as ElurHistoryState | null)?.elurIdx ?? 0;
    // Delta del popstate en curso: idx aterrizado − idx previo. Un veto lo
    // consume en revert() (history.go(-delta) conserva el state origen).
    let pendingDelta = 0;
    // Scroll del entry destino, capturado en popstate ANTES del commit —
    // onCommit lo restaura cuando el reconciler ya aplicó la pantalla.
    let pendingRestore: ScrollState | null = null;

    return {
        start(emit) {
            popstateHandler = (ev) => {
                const st = ev.state as ElurHistoryState | null;
                const targetIdx = st?.elurIdx;
                pendingDelta = (targetIdx ?? myIdx - 1) - myIdx;
                myIdx = targetIdx ?? myIdx + pendingDelta;
                pendingRestore = st?.scroll ?? null;
                // goto: el router converge al entry destino real (popTo si
                // sigue en el stack; push de la URL si fue destruido).
                emit({
                    type: "goto",
                    entryId: st?.entryId,
                    url: window.location.pathname + window.location.search,
                });
            };
            window.addEventListener("popstate", popstateHandler);

            // El scroll del entry vivo se guarda CONTINUAMENTE en su
            // history.state — al hacer pop, el state del saliente ya lleva
            // su última posición (post-pop history.state es el destino).
            // capture:true: scroll no burbujea, pero sí atraviesa la fase
            // de captura — así se captura el scroll de los contenedores
            // [data-elur-scroll], no solo el de window (R3.7).
            let pending = false;
            scrollHandler = () => {
                if (pending || disposed) return;
                pending = true;
                captureRaf = requestAnimationFrame(() => {
                    captureRaf = 0;
                    pending = false;
                    if (disposed) return;
                    const st = (window.history.state ?? {}) as Record<string, unknown>;
                    window.history.replaceState(
                        { ...st, scroll: captureScroll() },
                        "",
                        window.location.href,
                    );
                });
            };
            window.addEventListener("scroll", scrollHandler,
                { passive: true, capture: true });
        },

        onCommit(entry: RouteEntry, action: "push" | "replace" | "pop") {
            const url = entry.match.url;
            const scroll = pendingRestore
                ?? { scrollX: 0, scrollY: 0, views: {} };
            pendingDelta = 0;

            // Hydrate: el stack SSR se re-siembra — cada commit es un
            // replaceState sobre la URL actual (no añadir al history).
            // pop/goto: el navegador YA está en la entrada destino —
            // replaceState actualiza su state sin crear otra.
            const state: ElurHistoryState = {
                elurIdx: myIdx,
                entryId: entry.id,
                scroll,
            };
            if (hydrating || action !== "push") {
                window.history.replaceState(state, "", url);
            } else {
                myIdx++;
                state.elurIdx = myIdx;
                window.history.pushState(state, "", url);
            }

            // Restaurar scroll del destino tras el commit (V10):
            // deferRestore decide el timing — con montaje asíncrono el
            // host lo ata a settled()+rAF; el default es un rAF (suficiente
            // cuando el applier corre por rAF en el mismo frame).
            if (pendingRestore) {
                const s = pendingRestore;
                pendingRestore = null;
                deferRestore(() => {
                    restoreRaf = 0;
                    if (!disposed) restoreScroll(s);
                });
            }
        },

        revert(url: string) {
            // Guard vetó un popstate: volver al entry origen por índice —
            // conserva su history.state (scroll incluido). Sin delta
            // (veto de un push programático) no hay navegación que
            // revertir: solo se sincroniza la URL visible.
            if (pendingDelta !== 0) {
                const d = pendingDelta;
                pendingDelta = 0;
                window.history.go(-d);
            } else {
                window.history.replaceState(
                    (window.history.state ?? {}) as ElurHistoryState,
                    "",
                    url,
                );
            }
        },

        endHydration() {
            hydrating = false;
        },

        dispose() {
            disposed = true;
            if (captureRaf) { cancelAnimationFrame(captureRaf); captureRaf = 0; }
            if (restoreRaf) { cancelAnimationFrame(restoreRaf); restoreRaf = 0; }
            if (popstateHandler) {
                window.removeEventListener("popstate", popstateHandler);
                popstateHandler = null;
            }
            if (scrollHandler) {
                window.removeEventListener("scroll", scrollHandler,
                    { capture: true } as EventListenerOptions);
                scrollHandler = null;
            }
        },
    };
}
