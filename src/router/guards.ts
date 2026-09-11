// ─────────────────────────────────────────────────────────────────────
// Router Universal — Guards (Capa 1, DOM-free)
// ─────────────────────────────────────────────────────────────────────
// Cadena async: beforeEach globales + beforeEnter por ruta.
// Anti-race por generacion: una navegacion nueva aborta la cadena anterior.
// Timeout configurable → ElurError('unavailable').
// Cero plataforma: identico en SSR y Hermes.

import type { Guard, GuardResult, RouteMatch, RouteRecord } from "./types";
// GuardResult se usa via el tipo de retorno de Guard

export type GuardChainResult =
    | { kind: "allow" }
    | { kind: "cancel" }                           // false → no-op
    | { kind: "redirect"; url: string };           // { redirect } → reinicia pipeline

export type GuardChainContext = {
    to: RouteMatch;
    from: RouteMatch | null;
    /** Generacion actual para anti-race. Si cambia, abortar. */
    generation: number;
    /** Funcion para chequear si esta generacion sigue activa. */
    isStale: () => boolean;
};

/**
 * Ejecuta la cadena de guards para una navegacion.
 *
 * Orden: beforeEach globales → beforeEnter de la ruta.
 * Si cualquier guard retorna false → cancel.
 * Si cualquier guard retorna { redirect } → redirect.
 * Si cualquier guard lanza → error (navegacion cancelada).
 * Si la generacion cambia mid-cadena → abort silencioso.
 *
 * @param beforeEach Lista de guards globales
 * @param record Ruta destino (puede tener beforeEnter)
 * @param ctx Contexto con generacion anti-race
 * @param timeoutMs Timeout por guard (default 5000)
 */
export async function runGuardChain(
    beforeEach: Guard[],
    record: RouteRecord | undefined,
    ctx: GuardChainContext,
    timeoutMs = 5000,
): Promise<GuardChainResult> {
    const guards: Guard[] = [...beforeEach];
    if (record?.beforeEnter) {
        guards.push(record.beforeEnter);
    }

    for (const guard of guards) {
        // Anti-race: si una navegacion nueva comenzo, abortar
        if (ctx.isStale()) {
            return { kind: "cancel" };
        }

        const result = await withTimeout<GuardResult>(
            Promise.resolve(guard({ to: ctx.to, from: ctx.from })),
            timeoutMs,
        );

        if (ctx.isStale()) {
            return { kind: "cancel" };
        }

        if (result === false) {
            return { kind: "cancel" };
        }

        if (result === true || result === undefined) {
            continue;
        }

        // { redirect }
        if (typeof result === "object" && "redirect" in result) {
            const url = result.redirect + (result.query
                ? "?" + new URLSearchParams(result.query).toString()
                : "");
            return { kind: "redirect", url };
        }

        // Resultado invalido → tratar como cancel
        return { kind: "cancel" };
    }

    return { kind: "allow" };
}

/** Envuelve una promesa con timeout. Si expira, lanza ElurError('unavailable').
 *  Si setTimeout no esta disponible (QuickJS/Hermes sin polyfill), sin timeout. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    if (ms <= 0) return promise;
    if (typeof setTimeout === "undefined") return promise;

    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error("[elur-router] Guard timeout (unavailable)"));
        }, ms);

        promise
            .then((value) => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch((err) => {
                clearTimeout(timer);
                reject(err);
            });
    });
}

/**
 * Generador de IDs de generacion monotonos para anti-race.
 * Cada nueva navegacion incrementa la generacion; las cadenas async
 * anteriores detectan que son stale via isStale().
 */
export function createGenerationCounter() {
    let current = 0;
    return {
        next(): number {
            return ++current;
        },
        get(): number {
            return current;
        },
        isStale(gen: number): boolean {
            return gen !== current;
        },
    };
}
