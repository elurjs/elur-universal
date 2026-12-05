// src/sdui/codegenRuntime.ts — helpers de runtime DOM-free usados por el
// código TypeScript generado por `elur sdui eject` (ADR-0237 §A8).
// Reutilizan el mismo evaluador de expresiones (`evalExpr`) y el mismo
// motor de intents (`runIntents`) que SDUI remoto para garantizar paridad
// exacta de guardas `cond`, efectos `do`, encadenamiento `send` y cota
// anti-loop (16) en Web, Android, Linux y Windows.

import { signal, type Signal } from "@elurjs/core/signals";
import { evalExpr, type Expr } from "./expr";
import { runIntents, type IntentContext } from "./intents";
import type { MachineInstance, SduiMachine, SduiTransition } from "./machines";

export type ElurMachineTransition = string | SduiTransition;

export type ElurMachineSpec = SduiMachine;

export type ElurMachineRuntimeCtx = {
    signals?: Record<string, Signal<unknown>>;
    machines?: Record<string, ElurMachineSignal>;
    onEmit?: (name: string, args: Record<string, unknown>) => void;
    onNav?: (
        path: string | Record<string, unknown>,
        params?: Record<string, unknown>,
        opts?: unknown,
    ) => void;
    onModule?: (cmd: string, args: Record<string, unknown>) => unknown;
    actions?: Record<string, (args: Record<string, unknown>) => void>;
};

export type ElurMachineSignal = Signal<string> & {
    readonly machineName: string;
    readonly spec: ElurMachineSpec;
    send(event: string): string;
};

/** Crea una `Signal<string>` reactiva respaldada por una máquina de estados
 *  declarativa (compatible con `${machine}` en `` ui`...` `` y con `.send(ev)`
 *  en handlers `@press`/`@change`). Evalúa guardas `cond` y ejecuta efectos
 *  `do` con el mismo motor `runIntents` que SDUI remoto. */
export function elurMachine(
    name: string,
    spec: ElurMachineSpec,
    getCtx?: () => ElurMachineRuntimeCtx,
): ElurMachineSignal {
    const s = signal<string>(spec.initial) as ElurMachineSignal;
    const selfInst: MachineInstance = {
        machine: name,
        chart: spec,
        state: s as Signal<unknown>,
    };

    Object.defineProperties(s, {
        machineName: { value: name, enumerable: false },
        spec: { value: spec, enumerable: false },
        send: {
            value: (event: string): string => {
                const rawCtx = getCtx ? getCtx() : undefined;
                const signals: Record<string, Signal<unknown>> = {
                    ...(rawCtx?.signals ?? {}),
                    [name]: s as Signal<unknown>,
                };
                const machines: Record<string, MachineInstance> = {
                    [name]: selfInst,
                };
                if (rawCtx?.machines) {
                    for (const [mName, mSig] of Object.entries(rawCtx.machines)) {
                        if (mSig && mSig.spec) {
                            machines[mName] = {
                                machine: mName,
                                chart: mSig.spec,
                                state: mSig as Signal<unknown>,
                            };
                            signals[mName] = mSig as Signal<unknown>;
                        }
                    }
                }
                const intentCtx: IntentContext = {
                    signals,
                    machines,
                    actions: rawCtx?.actions,
                    onEmit: rawCtx?.onEmit,
                    nav: rawCtx?.onNav
                        ? (path, params, opts) => {
                            rawCtx.onNav!(path, params, opts);
                        }
                        : undefined,
                    invoke: rawCtx?.onModule
                        ? async (mod, cmd, args) =>
                            rawCtx.onModule!(`${mod}.${cmd}`, args)
                        : undefined,
                };
                void runIntents([{ send: { machine: name, event } }], intentCtx);
                return s.value;
            },
            enumerable: false,
        },
    });
    return s;
}

/** Evalúa un AST `Expr` de SDUI leyendo las señales reactivas de `scope`.
 *  Al ejecutarse dentro de un thunk `() => elurExpr(...)` en `` ui`...` ``,
 *  el `computed()` de Elur suscribe automáticamente cada señal leída. */
export function elurExpr(
    expr: Expr,
    scope: Record<string, Signal<unknown> | unknown> = {},
): unknown {
    const read = (name: string): unknown => {
        const entry = scope[name];
        if (entry && typeof entry === "object" && "value" in (entry as object)) {
            return (entry as Signal<unknown>).value;
        }
        return entry;
    };
    return evalExpr(expr, read);
}
