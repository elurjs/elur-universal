// src/sdui/manifest.ts — superficie declarativa de lógica SDUI.
// ADR-0182 §manifiestos — el header file contra el que compila el
// agente: los intents `module`/`emit`/`nav` validan contra esta
// superficie ANTES de publicar, nunca en el dispositivo. La parte de
// módulos se genera de los `NativeModuleDef` (CommandSpec ya declara
// input/output tipados); acciones y rutas las declara la app.

import type { CommandSpec, NativeModuleDef } from "../native/manifest";
import { parseSpecType, type SpecType } from "../native/specType";
import { diagnostic, type Diagnostic } from "./diagnostics";
import type { Expr } from "./expr";

/** Superficie de cómputo que un documento remoto puede invocar. */
export type SduiManifest = {
    /** `mod` → `cmd` → CommandSpec (input/output tipados del def). */
    modules?: Record<string, Record<string, CommandSpec>>;
    /** Registry de acciones de la app + sus args tipados. */
    actions?: Record<string, { args?: Record<string, string> }>;
    /** Rutas admitidas para `nav` (coincidencia exacta). */
    nav?: string[];
    /** Máquinas a las que el intent `send` puede apuntar (nombres de
     *  `doc.machines`). Ausente → send sin autorización de manifiesto. */
    machines?: string[];
};

/** Genera la parte `modules` del manifiesto desde los defs — el def es
 *  normativo, el manifiesto es derivado (misma disciplina que
 *  `elur.plugin.json`). */
export function manifestFromDefs(
    defs: readonly NativeModuleDef[],
    extra?: Omit<SduiManifest, "modules">,
): SduiManifest {
    const modules: Record<string, Record<string, CommandSpec>> = {};
    for (const def of defs) {
        if (def.commands) modules[def.name] = def.commands;
    }
    return { ...extra, modules };
}

/** ¿`value` (literal del documento) satisface el spec? Refs/exprs se
 *  evalúan antes — esta función solo ve valores ya resueltos o
 *  literales estáticos. `optional`/`nullable` los aplica el llamador
 *  por campo; aquí se evalúa el tipo base. */
export function checkSpecValue(spec: SpecType, value: unknown): boolean {
    if (value === null) return spec.nullable;
    if (value === undefined) return spec.optional;
    switch (spec.kind) {
        case "primitive":
            if (spec.name === "bytes") {
                return typeof value === "object" && value !== null;
            }
            return typeof value === spec.name;
        case "literal":
            return typeof value === "string" && spec.values.includes(value);
        case "array":
            return Array.isArray(value) &&
                value.every((x) => checkSpecValue(spec.element, x));
        case "ref":
            return true;   // referencia opaca o struct — sin proyección aquí
    }
    return false;
}

function checkArgs(
    args: Record<string, Expr> | undefined,
    spec: Record<string, string>,
    rule: string,
    nodeId: string | undefined,
    diags: Diagnostic[],
): void {
    const declared = new Map<string, SpecType>();
    for (const [k, s] of Object.entries(spec)) {
        try {
            declared.set(k, parseSpecType(s));
        } catch {
            continue;   // spec mal parseado es problema del def, no del doc
        }
    }
    const given = new Set(Object.keys(args ?? {}));
    for (const k of given) {
        if (!declared.has(k)) {
            diags.push(diagnostic(rule, "intent-auth", "error",
                `arg no declarado en el manifiesto: ${k}`,
                { nodeId, expected: [...declared.keys()].join(",") }));
        }
    }
    for (const [k, t] of declared) {
        if (!t.optional && !given.has(k)) {
            diags.push(diagnostic(rule, "intent-auth", "error",
                `arg requerido ausente: ${k}`, { nodeId }));
        }
    }
    // Type-check de args con valor literal (exprs se verifican por refs)
    for (const [k, v] of Object.entries(args ?? {})) {
        const t = declared.get(k);
        if (!t) continue;
        const isExpr = v !== null && typeof v === "object" && !Array.isArray(v);
        if (isExpr) continue;                        // expr → eval en runtime
        if (!checkSpecValue(t, v)) {
            diags.push(diagnostic(rule, "intent-auth", "error",
                `arg ${k} no satisface el tipo declarado`,
                { nodeId, expected: spec[k], actual: JSON.stringify(v) }));
        }
    }
}

/** Valida un intent contra el manifiesto: pertenencia del target a la
 *  superficie + args literales contra las type-strings del def. Las
 *  exprs se verifican por forma/refs en el walker del envelope. */
export function checkIntentManifest(
    it: Record<string, unknown>,
    manifest: SduiManifest | undefined,
    diags: Diagnostic[],
    nodeId?: string,
): void {
    if ("module" in it && typeof it.module === "string") {
        const dot = it.module.lastIndexOf(".");
        const mod = it.module.slice(0, dot);
        const cmd = it.module.slice(dot + 1);
        const cmds = manifest?.modules?.[mod];
        if (!cmds) {
            diags.push(diagnostic("sdui.intent.module", "intent-auth",
                "error", `módulo fuera del manifiesto: ${mod}`, { nodeId }));
            return;
        }
        const spec = cmds[cmd];
        if (!spec) {
            diags.push(diagnostic("sdui.intent.module", "intent-auth",
                "error", `command fuera del manifiesto: ${it.module}`,
                { nodeId, expected: Object.keys(cmds).join(",") }));
            return;
        }
        checkArgs(it.args as Record<string, Expr> | undefined,
            spec.input, "sdui.intent.args", nodeId, diags);
    } else if ("emit" in it && typeof it.emit === "string") {
        const a = manifest?.actions?.[it.emit];
        if (manifest && !a) {
            diags.push(diagnostic("sdui.intent.emit", "intent-auth",
                "error", `emit fuera del manifiesto: ${it.emit}`,
                { nodeId, expected: Object.keys(manifest.actions ?? {}).join(",") }));
        } else if (a?.args) {
            checkArgs(it.args as Record<string, Expr> | undefined,
                a.args, "sdui.intent.args", nodeId, diags);
        }
    } else if ("nav" in it) {
        const t = it.nav;
        const path = typeof t === "string" ? t
            : t && typeof t === "object"
                ? (t as { path?: unknown }).path : null;
        if (manifest?.nav && typeof path === "string" &&
            !manifest.nav.includes(path)) {
            diags.push(diagnostic("sdui.intent.nav", "intent-auth",
                "error", `nav fuera del manifiesto: ${path}`,
                { nodeId, expected: manifest.nav.join(",") }));
        }
    } else if ("send" in it) {
        const t = it.send;
        const name = t !== null && typeof t === "object"
            ? (t as { machine?: unknown }).machine : null;
        if (manifest?.machines && typeof name === "string" &&
            !manifest.machines.includes(name)) {
            diags.push(diagnostic("sdui.intent.send", "intent-auth",
                "error", `send a máquina fuera del manifiesto: ${name}`,
                { nodeId, expected: manifest.machines.join(",") }));
        }
    }
}
