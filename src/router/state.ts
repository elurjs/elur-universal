// Router Universal — Estado de navegacion (Capa 1, signals)
// Signals DOM-free: current, stack, params, query, canPop.
// Coherencia con la tesis del framework: granularidad fina, O(1) por cambio.

import { signal, computed, type Signal } from "@elurjs/core/signals";
import type { RouteEntry, RouteMatch } from "./types";

export type RouterState = {
    current: Signal<RouteMatch | null>;
    stack: Signal<RouteEntry[]>;
    params: Signal<Record<string, string | string[]>>;
    query: Signal<Record<string, string>>;
    canPop: Signal<boolean>;
    /** Shell activo (id). */
    activeShell: Signal<string | null>;
    /** Tab activo dentro del shell (id). */
    activeTab: Signal<string | null>;
    /** Estado restaurado al hacer pop o volver a un tab (null si no hay). */
    restoredState: Signal<unknown>;
};

export function createRouterState(): RouterState {
    const current = signal<RouteMatch | null>(null);
    const stack = signal<RouteEntry[]>([]);

    const params = computed(
        () => current.value?.params ?? {},
    );
    const query = computed(
        () => current.value?.query ?? {},
    );
    const canPop = computed(
        () => stack.value.length > 1,
    );

    const activeShell = signal<string | null>(null);
    const activeTab = signal<string | null>(null);
    const restoredState = signal<unknown>(null);

    return { current, stack, params, query, canPop, activeShell, activeTab, restoredState };
}

/** Genera un RouteEntry con id estable y monotonico. */
let entryCounter = 0;
export function createEntry(match: RouteMatch, stateSnapshot?: unknown): RouteEntry {
    entryCounter++;
    return {
        id: `entry-${entryCounter}`,
        match,
        stateSnapshot,
    };
}

/**
 * Factory de entries con contador POR INSTANCIA (F11): el contador
 * global anterior mezclaba ids entre requests SSR concurrentes — el
 * resetEntryCounter() de una request reiniciaba la numeración de otra
 * en vuelo y sus entries dejaban de partir de entry-1. Cada router
 * numera entry-1..N de forma determinista y aislada: es lo que el
 * cliente regenera al hidratar (ADR-0019). `createRouter` usa esta
 * factory; `createEntry`/`resetEntryCounter` quedan para tests y para
 * el reseteo explícito del flujo de hidratación.
 */
export function createEntryFactory(): (match: RouteMatch, stateSnapshot?: unknown) => RouteEntry {
    let counter = 0;
    return (match, stateSnapshot) => ({
        id: `entry-${++counter}`,
        match,
        stateSnapshot,
    });
}

/** Reset del contador de entries (para tests). */
export function resetEntryCounter(): void {
    entryCounter = 0;
}
