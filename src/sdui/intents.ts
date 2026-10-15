// src/sdui/intents.ts — intents tipados del dialecto SDUI (`do`-blocks).
// ADR-0182 — comportamiento declarativo como dato: cada intent valida
// contra manifiestos/registry y despacha por mecanismos existentes.
// `runIntents` nunca lanza hacia el reconciler: un fallo hace warnOnce
// y un `module` fallido aborta el resto de la secuencia.

import type { Signal } from "@elurjs/core/signals";
import type { TransitionSpec } from "../transport/format";
import { evalExpr, type Expr } from "./expr";

export type Intent =
    | { module: string; args?: Record<string, Expr> }       // "mod.cmd"
    | { set: string; value?: Expr; from?: "result" }         // escribe signal
    | { emit: string; args?: Record<string, Expr> }          // registry de la app
    | {
        nav: string | {
            path: string;
            params?: Record<string, Expr>;
            /** Nombre de transición declarada en `doc.transitions`
             *  (ADR-0165) — llega a NavigateOptions como custom spec;
             *  nombre desconocido → el router cae a system + warn. */
            transition?: string;
        };
    };

export type IntentContext = {
    /** Signals materializadas del documento — `set` escribe por nombre. */
    signals: Record<string, Signal<unknown>>;
    /** Invocación de módulos (`createModuleRuntime().invoke` o fachada). */
    invoke?: (
        module: string, command: string, args: Record<string, unknown>,
    ) => Promise<unknown>;
    /** Registry de acciones declaradas por la app (`emit`). */
    actions?: Record<string, (args: Record<string, unknown>) => void>;
    /** Navegación inyectada por la app (`nav`) — `opts` espeja
     *  NavigateOptions del router. */
    nav?: (
        path: string, params?: Record<string, unknown>,
        opts?: { transition?: TransitionSpec },
    ) => void;
    /** Sink de avisos — default console.warn si existe. */
    warn?: (msg: string) => void;
};

const warned = new Set<string>();
function warnOnce(ctx: IntentContext, key: string, msg: string): void {
    if (warned.has(key)) return;
    warned.add(key);
    if (ctx.warn) ctx.warn(msg);
    else if (typeof console !== "undefined" && console.warn) console.warn(msg);
}

function evalArgs(
    args: Record<string, Expr> | undefined,
    read: (name: string) => unknown,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!args) return out;
    for (const [k, v] of Object.entries(args)) out[k] = evalExpr(v, read);
    return out;
}

/** Ejecuta un `do`-block secuencialmente. `result`/`event` son refs
 *  locales del bloque: `result` = último retorno de `module`, `event`
 *  = payload del evento que disparó el handler. */
export async function runIntents(
    intents: readonly Intent[],
    ctx: IntentContext,
    event?: unknown,
): Promise<void> {
    let result: unknown = null;
    const read = (name: string): unknown => {
        if (name === "result") return result;
        if (name === "event") return event ?? null;
        return ctx.signals[name]?.value ?? null;
    };

    for (const it of intents) {
        if (it === null || typeof it !== "object") {
            warnOnce(ctx, "intent.shape", "[elur/sdui] intent mal formado");
            continue;
        }
        if ("module" in it && typeof it.module === "string") {
            const dot = it.module.lastIndexOf(".");
            if (dot < 1 || dot === it.module.length - 1) {
                warnOnce(ctx, "intent.module." + it.module,
                    `[elur/sdui] module intent sin forma mod.cmd: ${it.module}`);
                continue;
            }
            if (!ctx.invoke) {
                warnOnce(ctx, "intent.invoke.missing",
                    "[elur/sdui] intent `module` sin runtime inyectado");
                continue;
            }
            try {
                result = await ctx.invoke(
                    it.module.slice(0, dot),
                    it.module.slice(dot + 1),
                    evalArgs(it.args, read),
                );
            } catch (e) {
                warnOnce(ctx, "intent.module.fail." + it.module,
                    `[elur/sdui] module ${it.module} falló: ${String(e)} — ` +
                    "se aborta el resto del do-block");
                return;
            }
            continue;
        }
        if ("set" in it && typeof it.set === "string") {
            const sig = ctx.signals[it.set];
            if (!sig) {
                warnOnce(ctx, "intent.set." + it.set,
                    `[elur/sdui] set sobre signal no declarada: ${it.set}`);
                continue;
            }
            sig.value = it.from === "result"
                ? result
                : evalExpr(it.value ?? null, read);
            continue;
        }
        if ("emit" in it && typeof it.emit === "string") {
            const fn = ctx.actions?.[it.emit];
            if (!fn) {
                warnOnce(ctx, "intent.emit." + it.emit,
                    `[elur/sdui] emit sin acción registrada: ${it.emit}`);
                continue;
            }
            fn(evalArgs(it.args, read));
            continue;
        }
        if ("nav" in it) {
            const t = it.nav;
            const path = typeof t === "string" ? t
                : t && typeof t === "object" && typeof t.path === "string"
                    ? t.path : null;
            if (path === null || !ctx.nav) {
                warnOnce(ctx, "intent.nav." + String(path ?? "?"),
                    `[elur/sdui] nav sin destino o sin navegador inyectado`);
                continue;
            }
            const params = typeof t === "object" && t !== null
                ? evalArgs(t.params, read) : undefined;
            const tr = typeof t === "object" && t !== null
                ? t.transition : undefined;
            ctx.nav(path, params,
                typeof tr === "string"
                    ? { transition: { kind: "custom", name: tr } }
                    : undefined);
            continue;
        }
        warnOnce(ctx, "intent.unknown",
            `[elur/sdui] intent desconocido: ${JSON.stringify(it)}`);
    }
}
