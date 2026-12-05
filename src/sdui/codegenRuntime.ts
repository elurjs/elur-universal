// src/sdui/codegenRuntime.ts — helpers de runtime DOM-free usados por el
// código TypeScript generado por `elur sdui eject` (ADR-0237 §A8).
// Permiten que un componente exportado con `doc.machines` o expresiones
// `Expr` complejas se importe y ejecute directamente en Web, Android, Linux
// y Windows sobre el mismo `signal`/`ui` de `@elurjs/universal`.

import { signal, type Signal } from "@elurjs/core/signals";
import { evalExpr, type Expr } from "./expr";

export type ElurMachineTransition =
    | string
    | { target: string; cond?: Expr };

export type ElurMachineSpec = {
    initial: string;
    states: Record<string, { on?: Record<string, ElurMachineTransition> }>;
};

export type ElurMachineSignal = Signal<string> & {
    readonly machineName: string;
    readonly spec: ElurMachineSpec;
    send(event: string): string;
};

/** Crea una `Signal<string>` reactiva respaldada por una máquina de estados
 *  declarativa (compatible con `${machine}` en `` ui`...` `` y con `.send(ev)`
 *  en handlers `@press`/`@change`). */
export function elurMachine(
    name: string,
    spec: ElurMachineSpec,
): ElurMachineSignal {
    const s = signal<string>(spec.initial) as ElurMachineSignal;
    Object.defineProperties(s, {
        machineName: { value: name, enumerable: false },
        spec: { value: spec, enumerable: false },
        send: {
            value: (event: string): string => {
                const cur = s.value;
                const tr = spec.states?.[cur]?.on?.[event];
                const next = typeof tr === "string" ? tr : tr?.target;
                if (next && spec.states?.[next]) {
                    s.value = next;
                }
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
