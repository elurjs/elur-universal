// src/sdui/intents.ts — intents tipados del dialecto SDUI (`do`-blocks).
// ADR-0182 — comportamiento declarativo como dato: cada intent valida
// contra manifiestos/registry y despacha por mecanismos existentes.
// `runIntents` nunca lanza hacia el reconciler: un fallo hace warnOnce
// y un `module` fallido aborta el resto de la secuencia.

import type { Signal } from "@elurjs/core/signals";
import type { TransitionSpec } from "../transport/format";
import { evalExpr, type Expr, type ExprFormatters } from "./expr";
import type { MachineInstance } from "./machines";
import {
    getPermissionEvaluator,
    type PermissionEvaluator,
    type PermissionIntentSpec,
    type PermissionStatus,
} from "./permissions";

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
    }
    /** Statechart (ADR-0182 §P3b+): dispara `event` sobre la máquina
     *  `machine` — la signal homónima toma el estado destino si la
     *  transición existe y su `cond` pasa; `do` encadena intents. */
    | { send: { machine: string; event: string } }
    /** ADR-0242 — permiso declarativo del SO (`check` | `request` | `openSettings`),
     *  usable en `onMount`, `onFocus` o en cualquier `do`-block. */
    | { permission: PermissionIntentSpec };

export type IntentContext = {
    /** Signals materializadas del documento — `set` escribe por nombre. */
    signals: Record<string, Signal<unknown>>;
    /** Máquinas materializadas de `doc.machines` (mountEnvelope). */
    machines?: Record<string, MachineInstance>;
    /** Invocación de módulos (`createModuleRuntime().invoke` o fachada). */
    invoke?: (
        module: string, command: string, args: Record<string, unknown>,
    ) => Promise<unknown>;
    /** Registry de acciones declaradas por la app (`emit`). */
    actions?: Record<string, (args: Record<string, unknown>) => void>;
    /** ADR-0226 — receptor fallback para `emit` cuyo nombre no está en
     *  `actions` (p.ej. puente genérico hacia `POST /action` del gateway). */
    onEmit?: (name: string, args: Record<string, unknown>) => void;
    /** Navegación inyectada por la app (`nav`) — `opts` espeja
     *  NavigateOptions del router. */
    nav?: (
        path: string, params?: Record<string, unknown>,
        opts?: { transition?: TransitionSpec },
    ) => void;
    /** Sink de avisos — default console.warn si existe. */
    warn?: (msg: string) => void;
    /** Formatters inyectados por el consumidor (ADR-0211); sin ellos,
     *  `evalExpr` usa el fallback determinista. */
    format?: ExprFormatters;
    /** ADR-0242 — evaluador de permisos inyectable (default: evaluador ambient de `@elurjs/permissions`). */
    permissions?: PermissionEvaluator | null;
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
    format?: ExprFormatters,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!args) return out;
    for (const [k, v] of Object.entries(args)) {
        out[k] = evalExpr(v, read, format);
    }
    return out;
}

/** Ejecuta un `do`-block secuencialmente. `result`/`event` son refs
 *  locales del bloque: `result` = último retorno de `module`, `event`
 *  = EventEnvelope del disparo (`{v,event,origin,ts,data}` — el payload
 *  va bajo `data`, p.ej. `{get:[{get:[{ref:"event"},"data"]},"text"]}`). */
export async function runIntents(
    intents: readonly Intent[],
    ctx: IntentContext,
    event?: unknown,
    depth?: number,
): Promise<void> {
    let result: unknown = null;
    const read = (name: string): unknown => {
        if (name === "result") return result;
        if (name === "event") return event ?? null;
        return ctx.signals[name]?.value ?? null;
    };

    // Cota de encadenamiento: un `do` con `send` puede disparar otra
    // transición — cadenas autoalimentadas cortan con aviso, no cuelgan.
    if ((depth ?? 0) > 16) {
        warnOnce(ctx, "intent.send.depth",
            "[elur/sdui] send: cadena de transiciones supera la cota " +
            "(16) — cortada");
        return;
    }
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
                    evalArgs(it.args, read, ctx.format),
                );
            } catch (e) {
                warnOnce(ctx, "intent.module.fail." + it.module,
                    `[elur/sdui] module ${it.module} falló: ${String(e)} — ` +
                    "se aborta el resto del do-block");
                return;
            }
            continue;
        }
        if ("permission" in it && it.permission !== null && typeof it.permission === "object") {
            const p = it.permission;
            const ev = ctx.permissions !== undefined ? ctx.permissions : getPermissionEvaluator();
            let status: PermissionStatus = "unavailable";
            try {
                if (p.action === "openSettings") {
                    const opened = ev?.openSettings ? await ev.openSettings() : false;
                    result = opened;
                    continue;
                }
                if (ev && typeof p.name === "string" && p.name.length > 0) {
                    status = p.action === "request"
                        ? await ev.request(p.name)
                        : await ev.check(p.name);
                }
            } catch (e) {
                warnOnce(ctx, `intent.permission.${p.action}.${p.name ?? ""}`,
                    `[elur/sdui] permission ${p.action} falló: ${String(e)}`);
                status = "unavailable";
            }
            result = status;
            if (typeof p.statusSignal === "string") {
                const sig = ctx.signals[p.statusSignal];
                if (sig) sig.value = status;
            }
            if (p.abortIfDenied && status !== "granted") {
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
                : evalExpr(it.value ?? null, read, ctx.format);
            continue;
        }
        if ("emit" in it && typeof it.emit === "string") {
            const args = evalArgs(it.args, read, ctx.format);
            const fn = ctx.actions?.[it.emit];
            if (fn) {
                fn(args);
                continue;
            }
            if (ctx.onEmit) {
                ctx.onEmit(it.emit, args);
                continue;
            }
            warnOnce(ctx, "intent.emit." + it.emit,
                `[elur/sdui] emit sin acción registrada: ${it.emit}`);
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
                ? evalArgs(t.params, read, ctx.format) : undefined;
            const tr = typeof t === "object" && t !== null
                ? t.transition : undefined;
            ctx.nav(path, params,
                typeof tr === "string"
                    ? { transition: { kind: "custom", name: tr } }
                    : undefined);
            continue;
        }
        if ("send" in it) {
            const t = it.send;
            const name = t !== null && typeof t === "object"
                ? t.machine : undefined;
            const eventName = t !== null && typeof t === "object"
                ? t.event : undefined;
            const inst = typeof name === "string"
                ? ctx.machines?.[name] : undefined;
            if (!inst || typeof eventName !== "string") {
                warnOnce(ctx, "intent.send." + String(name),
                    `[elur/sdui] send a máquina no materializada: ` +
                    String(name));
                continue;
            }
            const cur = inst.chart.states[String(inst.state.value)];
            const tr = cur?.on?.[eventName];
            if (tr === undefined) {
                warnOnce(ctx,
                    "intent.send." + name + "." + eventName,
                    `[elur/sdui] ${name}: evento "${eventName}" sin ` +
                    `transición desde "${String(inst.state.value)}"`);
                continue;
            }
            const target = typeof tr === "string" ? tr : tr.target;
            const cond = typeof tr === "object" ? tr.cond : undefined;
            if (cond !== undefined && !evalExpr(cond, read, ctx.format)) {
                warnOnce(ctx,
                    "intent.send.guard." + name + "." + eventName,
                    `[elur/sdui] ${name}: guarda de "${eventName}" ` +
                    "rechazó la transición");
                continue;
            }
            inst.state.value = target;
            if (typeof tr === "object" && tr.do !== undefined) {
                await runIntents(
                    tr.do as readonly Intent[], ctx, event,
                    (depth ?? 0) + 1);
            }
            continue;
        }
        warnOnce(ctx, "intent.unknown",
            `[elur/sdui] intent desconocido: ${JSON.stringify(it)}`);
    }
}
