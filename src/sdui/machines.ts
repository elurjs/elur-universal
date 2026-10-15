// src/sdui/machines.ts — statecharts como dato SDUI (ADR-0182 §P3b+).
// El documento declara máquinas de estados FINITAS PLANAS — sin
// jerarquía, ni estados paralelos, ni historia (límite declarado:
// el vocabulario cubre flujos de UI servidos, no SCXML completo).
// Cada máquina materializa una signal con su nombre que lleva el
// estado vigente — `switch`/`when`/`{expr:{ref}}` la leen como
// cualquier otra signal del envelope. Las transiciones las dispara
// el intent `{send:{machine,event}}`; `cond` es un Expr del dialecto
// (total, acotado) y `do` una secuencia de intents ya existente.

import { signal, type Signal } from "@elurjs/core/signals";
import { diagnostic, type Diagnostic } from "./diagnostics";
import type { Expr } from "./expr";

/** Transición de una máquina — destino desnudo o con guarda/efectos. */
export type SduiTransition = {
    target: string;
    /** Expr booleano evaluado con las signals del doc — falso → la
     *  transición no se toma (fail-closed, aviso honesto). */
    cond?: Expr;
    /** Intents encadenados al tomar la transición (mismo evaluador
     *  que los `do`-blocks — pueden escribir signals o invocar). */
    do?: unknown[];
};

export type SduiMachine = {
    initial: string;
    states: Record<string, {
        on?: Record<string, string | SduiTransition>;
    }>;
};

/** Instancia materializada: chart + signal de estado vigente. */
export type MachineInstance = {
    machine: string;
    chart: SduiMachine;
    state: Signal<unknown>;
};

/** Hooks que el validador del envelope inyecta — `cond`/`do` reusan
 *  las mismas reglas que el resto del documento (validateExpr +
 *  validateIntent), sin duplicarlas aquí ni crear un ciclo de imports. */
export type MachineValidateHooks = {
    expr?: (e: unknown, where: string) => void;
    intent?: (it: unknown) => void;
};

/** Valida la forma estática de `doc.machines`. `declared` recibe los
 *  nombres de máquina — una máquina ES una signal: `{ref:"wizard"}`
 *  en exprs/`switch` y `set` la ven declarada. */
export function validateMachines(
    machines: Record<string, SduiMachine> | undefined,
    declared: Set<string>,
    diags: Diagnostic[],
    hooks?: MachineValidateHooks,
): void {
    for (const [name, m] of Object.entries(machines ?? {})) {
        if (m === null || typeof m !== "object" ||
            typeof m.initial !== "string" ||
            m.states === null || typeof m.states !== "object") {
            diags.push(diagnostic("sdui.machine.shape", "schema", "error",
                `máquina "${name}" exige {initial, states}`));
            continue;
        }
        if (name.startsWith("__sdui_") || name === "result" ||
            name === "event") {
            diags.push(diagnostic("sdui.machine.reserved", "schema",
                "error", `nombre de máquina reservado: ${name}`));
            continue;
        }
        if (declared.has(name)) {
            diags.push(diagnostic("sdui.machine.collision", "schema",
                "error", `máquina "${name}" colisiona con una signal ` +
            "declarada — una máquina ES una signal"));
            continue;
        }
        const stateNames = Object.keys(m.states);
        if (!(m.initial in m.states)) {
            diags.push(diagnostic("sdui.machine.initial", "schema",
                "error", `máquina "${name}": initial "${m.initial}" ` +
            "no es un estado declarado"));
        }
        if (stateNames.length === 0) {
            diags.push(diagnostic("sdui.machine.shape", "schema", "error",
                `máquina "${name}" sin estados`));
        }
        for (const [sname, s] of Object.entries(m.states)) {
            if (s === null || typeof s !== "object") {
                diags.push(diagnostic("sdui.machine.shape", "schema",
                    "error", `máquina "${name}": estado "${sname}" ` +
                "mal formado"));
                continue;
            }
            for (const [ev, t] of Object.entries(s.on ?? {})) {
                const target = typeof t === "string" ? t
                    : t !== null && typeof t === "object"
                        ? (t as SduiTransition).target : undefined;
                if (typeof target !== "string" ||
                    !(target in m.states)) {
                    diags.push(diagnostic("sdui.machine.target", "schema",
                        "error", `máquina "${name}": transición ` +
                        `"${sname}"/"${ev}" → estado inexistente ` +
                    `"${String(target)}"`));
                }
                if (t !== null && typeof t === "object") {
                    const tr = t as SduiTransition;
                    if (tr.cond !== undefined) {
                        hooks?.expr?.(tr.cond,
                            `${name}.${sname}.on.${ev}.cond`);
                    }
                    if (tr.do !== undefined) {
                        if (!Array.isArray(tr.do)) {
                            diags.push(diagnostic("sdui.machine.do",
                                "schema", "error", `máquina "${name}": ` +
                            `transición "${ev}" — "do" exige array`));
                        } else {
                            for (const it of tr.do) hooks?.intent?.(it);
                        }
                    }
                }
            }
        }
        declared.add(name);
    }
}

/** Materializa las máquinas a instancias con su signal de estado —
 *  el nombre de la máquina queda en `signals` como cualquier signal
 *  del envelope. */
export function materializeMachines(
    machines: Record<string, SduiMachine> | undefined,
    signals: Record<string, Signal<unknown>>,
): Record<string, MachineInstance> {
    const out: Record<string, MachineInstance> = {};
    for (const [name, m] of Object.entries(machines ?? {})) {
        const st = signal<unknown>(m.initial);
        signals[name] = st;
        out[name] = { machine: name, chart: m, state: st };
    }
    return out;
}
