// src/sdui/feedback.ts — feedback loop visual e interactivo para agentes IA
// (ADR-0234 §A5): wireframe SVG determinista desde `OracleNode[]`, simulación
// interactiva in-memory (`simulateEnvelope`) y diff estructural/seguridad
// (`diffEnvelopes`). DOM-free (QuickJS-ng / Hermes / V8).

import { createReconciler } from "../reconciler/reconciler";
import type { DisplayOp } from "../transport/format";
import type { Diagnostic } from "./diagnostics";
import { mountEnvelope, validateEnvelope, type SduiEnvelope } from "./envelope";
import { runIntents, type IntentContext } from "./intents";
import type { RichNode } from "./lower";
import type { MachineInstance } from "./machines";

/** Nodo posicionado (salida combinada de `yoga_oracle` + metadatos IR) para
 *  renderizar wireframes SVG deterministas sin navegador headless. */
export type WireframeNode = {
    id: string;
    type: string;
    x: number;
    y: number;
    w: number;
    h: number;
    text?: string;
    est?: boolean;
};

function escapeXml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/** Genera un wireframe SVG determinista desde los rects de `yoga_oracle` +
 *  estilos/textos del IR (<1 ms, sin navegador headless). */
export function renderWireframeSvg(
    nodes: readonly WireframeNode[],
    opts?: {
        width?: number;
        height?: number;
        title?: string;
        showIds?: boolean;
        background?: string;
    },
): string {
    let maxW = opts?.width ?? 390;
    let maxH = opts?.height ?? 844;
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.x + n.w > maxW) maxW = Math.ceil(n.x + n.w);
        if (n.y + n.h > maxH) maxH = Math.ceil(n.y + n.h);
    }
    const showIds = opts?.showIds !== false;
    const bg = opts?.background ?? "#0B1220";
    const lines: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${maxW}" height="${maxH}" viewBox="0 0 ${maxW} ${maxH}">`,
        `<title>${escapeXml(opts?.title ?? "Elur SDUI/A2UI Wireframe Preview")}</title>`,
        `<rect x="0" y="0" width="${maxW}" height="${maxH}" fill="${escapeXml(bg)}"/>`,
    ];

    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const fill = n.type === "button"
            ? "#1D4ED8"
            : n.type === "text-input"
                ? "#1E293B"
                : n.type === "text"
                    ? "none"
                    : "rgba(148,163,184,0.10)";
        const stroke = n.type === "button"
            ? "#60A5FA"
            : n.type === "text"
                ? "none"
                : "#334155";
        const rx = n.type === "button" ? 8 : 4;
        if (fill !== "none" || stroke !== "none") {
            lines.push(
                `<rect x="${n.x}" y="${n.y}" width="${Math.max(0, n.w)}" height="${Math.max(0, n.h)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`,
            );
        }
        const label = n.text
            ? n.text.slice(0, 48)
            : (showIds ? `${n.type}#${n.id}` : "");
        if (label && n.w > 8 && n.h > 8) {
            const fs = Math.max(10, Math.min(14, Math.floor(n.h * 0.55)));
            const tx = n.x + 6;
            const ty = n.y + Math.min(n.h - 4, fs + 4);
            const col = n.type === "button" ? "#FFFFFF" : n.type === "text" ? "#F8FAFC" : "#94A3B8";
            lines.push(
                `<text x="${tx}" y="${ty}" font-family="sans-serif" font-size="${fs}" fill="${col}">${escapeXml(label)}</text>`,
            );
        }
    }
    lines.push("</svg>");
    return lines.join("\n");
}

export type SimulatedEvent =
    | { kind: "press"; nodeId: string; data?: Record<string, unknown> }
    | { kind: "input"; nodeId: string; value: string | number }
    | { kind: "toggle"; nodeId: string; checked?: boolean }
    | { kind: "send"; machine: string; event: string };

export type SimulationResult = {
    ok: boolean;
    initialSignals: Record<string, unknown>;
    finalSignals: Record<string, unknown>;
    emittedIntents: Array<{ name: string; args: Record<string, unknown> }>;
    navigatedTo: string[];
    opsCount: number;
    diagnostics: Diagnostic[];
};

function snapshotSignals(
    sigs: Record<string, { value: unknown }>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const ks = Object.keys(sigs);
    for (let i = 0; i < ks.length; i++) {
        out[ks[i]] = sigs[ks[i]].value;
    }
    return out;
}

/** Ejecuta una secuencia de eventos sintéticos (`press`, `input`, `toggle`, `send`)
 *  sobre `mountEnvelope` + `createReconciler` + máquinas de estado en memoria
 *  (dry-run determinista antes de publicar, ADR-0234 §A5). */
export function simulateEnvelope(
    env: SduiEnvelope,
    events: readonly SimulatedEvent[],
): SimulationResult {
    const val = validateEnvelope(env);
    if (!val.ok) {
        return {
            ok: false,
            initialSignals: {},
            finalSignals: {},
            emittedIntents: [],
            navigatedTo: [],
            opsCount: 0,
            diagnostics: val.diagnostics,
        };
    }

    const emittedIntents: Array<{ name: string; args: Record<string, unknown> }> = [];
    const navigatedTo: string[] = [];
    const mounted = mountEnvelope(env, {
        onEmit: (name, args) => {
            emittedIntents.push({ name, args });
        },
        nav: (to) => {
            navigatedTo.push(to);
        },
    });
    const initialSignals = snapshotSignals(mounted.signals);

    const emittedOps: DisplayOp[] = [];
    const rec = createReconciler({
        ir: mounted.document,
        signals: mounted.signals,
        handlers: mounted.handlers,
        emit: (op) => {
            emittedOps.push(op);
        },
    });

    // Map nodeId -> event -> handlerName from the lowered IR tree.
    const nodeEvents = new Map<string, Record<string, string>>();
    const walkIr = (node: { id?: string; events?: Record<string, { handler?: string }>; children?: unknown[] }) => {
        if (!node || typeof node !== "object") return;
        if (typeof node.id === "string" && node.events) {
            const evMap: Record<string, string> = {};
            for (const [evName, desc] of Object.entries(node.events)) {
                if (desc && typeof desc.handler === "string") {
                    evMap[evName] = desc.handler;
                }
            }
            nodeEvents.set(node.id, evMap);
        }
        if (Array.isArray(node.children)) {
            for (let i = 0; i < node.children.length; i++) {
                walkIr(node.children[i] as typeof node);
            }
        }
    };
    walkIr(mounted.document.root as unknown as Parameters<typeof walkIr>[0]);

    const simMachines: Record<string, MachineInstance> = {};
    if (env.doc.machines) {
        for (const [mName, chart] of Object.entries(env.doc.machines)) {
            const st = mounted.signals[mName];
            if (st) simMachines[mName] = { machine: mName, chart, state: st };
        }
    }
    const simIntentCtx: IntentContext = {
        signals: mounted.signals,
        machines: simMachines,
        onEmit: (name, args) => {
            emittedIntents.push({ name, args });
        },
        nav: (to) => {
            navigatedTo.push(to);
        },
    };

    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.kind === "send") {
            void runIntents(
                [{ send: { machine: ev.machine, event: ev.event } }],
                simIntentCtx,
            );
            continue;
        }
        const evMap = nodeEvents.get(ev.nodeId);
        if (!evMap) continue;
        if (ev.kind === "press" && evMap.press && mounted.handlers[evMap.press]) {
            mounted.handlers[evMap.press]({ type: "press", data: ev.data ?? {} });
        } else if (ev.kind === "input") {
            const hName = evMap.input ?? evMap.change;
            if (hName && mounted.handlers[hName]) {
                const data = typeof ev.value === "number"
                    ? { progress: ev.value, value: ev.value }
                    : { text: ev.value, value: ev.value };
                mounted.handlers[hName]({ type: "input", data });
            }
        } else if (ev.kind === "toggle") {
            const hName = evMap.change ?? evMap.press;
            if (hName && mounted.handlers[hName]) {
                mounted.handlers[hName]({
                    type: "change",
                    data: { checked: ev.checked ?? true },
                });
            }
        }
    }

    const finalSignals = snapshotSignals(mounted.signals);
    rec.dispose();
    return {
        ok: true,
        initialSignals,
        finalSignals,
        emittedIntents,
        navigatedTo,
        opsCount: emittedOps.length,
        diagnostics: mounted.diagnostics,
    };
}

export type BehaviorChange = {
    probe: SimulatedEvent | "sequence";
    kind:
        | "signal_regression"
        | "emit_lost"
        | "emit_added"
        | "emit_args_changed"
        | "nav_lost"
        | "nav_added"
        | "handler_lost"
        | "validation_error";
    nodeId?: string;
    summary: string;
    before?: unknown;
    after?: unknown;
};

export type BehavioralComparison = {
    equivalent: boolean;
    probesRun: number;
    changes: BehaviorChange[];
    regressions: BehaviorChange[];
};

export type EnvelopeDiff = {
    addedNodes: string[];
    removedNodes: string[];
    changedNodes: string[];
    addedSignals: string[];
    removedSignals: string[];
    addedEmits: string[];
    removedEmits: string[];
    addedModules: string[];
    behavior: BehavioralComparison;
};

function stableJson(v: unknown): string {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(",")}}`;
}

/** Deriva automáticamente una lista determinista de eventos sintéticos
 *  para sondear todos los nodos interactivos y transiciones de máquinas
 *  declaradas en un `SduiEnvelope`. */
export function deriveInteractiveProbes(env: SduiEnvelope): SimulatedEvent[] {
    const probes: SimulatedEvent[] = [];
    const seen = new Set<string>();
    const push = (ev: SimulatedEvent) => {
        const key = stableJson(ev);
        if (!seen.has(key)) {
            seen.add(key);
            probes.push(ev);
        }
    };

    const val = validateEnvelope(env);
    if (val.ok) {
        const mounted = mountEnvelope(env, {});
        const walkIr = (node: {
            id?: string;
            type?: string;
            events?: Record<string, { handler?: string }>;
            children?: unknown[];
        }) => {
            if (!node || typeof node !== "object") return;
            if (typeof node.id === "string" && node.events) {
                const evKeys = Object.keys(node.events).sort();
                for (let i = 0; i < evKeys.length; i++) {
                    const evName = evKeys[i];
                    if (evName === "press") {
                        push({ kind: "press", nodeId: node.id });
                    } else if (evName === "input") {
                        push({
                            kind: "input",
                            nodeId: node.id,
                            value: node.type === "slider" ? 1 : "elur-probe",
                        });
                    } else if (evName === "change") {
                        if (node.type === "slider") {
                            push({ kind: "input", nodeId: node.id, value: 1 });
                        } else if (node.type === "input") {
                            push({ kind: "input", nodeId: node.id, value: "elur-probe" });
                        } else {
                            push({ kind: "toggle", nodeId: node.id, checked: true });
                        }
                    }
                }
            }
            if (Array.isArray(node.children)) {
                for (let i = 0; i < node.children.length; i++) {
                    walkIr(node.children[i] as typeof node);
                }
            }
        };
        walkIr(mounted.document.root as unknown as Parameters<typeof walkIr>[0]);
    }

    if (env.doc?.machines) {
        const mNames = Object.keys(env.doc.machines).sort();
        for (let i = 0; i < mNames.length; i++) {
            const mName = mNames[i];
            const mach = env.doc.machines[mName];
            const initOn = mach?.states?.[mach.initial]?.on;
            if (initOn) {
                const evs = Object.keys(initOn).sort();
                for (let j = 0; j < evs.length; j++) {
                    push({ kind: "send", machine: mName, event: evs[j] });
                }
            }
        }
    }

    return probes;
}

function describeProbe(probe: SimulatedEvent | "sequence"): { label: string; nodeId?: string } {
    if (probe === "sequence") return { label: "la secuencia de eventos" };
    if (probe.kind === "send") return { label: `send "${probe.event}" a máquina "${probe.machine}"` };
    return { label: `${probe.kind} en "${probe.nodeId}"`, nodeId: probe.nodeId };
}

function compareSimResults(
    probe: SimulatedEvent | "sequence",
    r1: SimulationResult,
    r2: SimulationResult,
    out: BehaviorChange[],
): void {
    const { label, nodeId } = describeProbe(probe);
    if (!r1.ok || !r2.ok) {
        if (r1.ok !== r2.ok) {
            out.push({
                probe,
                kind: "validation_error",
                nodeId,
                summary: `Al ejecutar ${label}, cambió la validez de simulación (${r1.ok} → ${r2.ok})`,
                before: r1.ok,
                after: r2.ok,
            });
        }
        return;
    }

    // 1. Signals: comparar señales declaradas (excluyendo derivadas internas __sdui_*)
    const sigKeys = new Set<string>([
        ...Object.keys(r1.finalSignals).filter((k) => !k.startsWith("__sdui_")),
        ...Object.keys(r2.finalSignals).filter((k) => !k.startsWith("__sdui_")),
    ]);
    for (const k of Array.from(sigKeys).sort()) {
        const bVal = r1.finalSignals[k];
        const aVal = r2.finalSignals[k];
        if (stableJson(bVal) !== stableJson(aVal)) {
            out.push({
                probe,
                kind: "signal_regression",
                nodeId,
                summary: `Al ejecutar ${label}, la signal "${k}" terminó en ${JSON.stringify(aVal)} en vez de ${JSON.stringify(bVal)}`,
                before: bVal,
                after: aVal,
            });
        }
    }

    // 2. Emitted intents
    const beforeEmits = r1.emittedIntents;
    const afterEmits = r2.emittedIntents;
    const afterByName = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < afterEmits.length; i++) {
        const e = afterEmits[i];
        const list = afterByName.get(e.name) ?? [];
        list.push(e.args);
        afterByName.set(e.name, list);
    }
    const beforeByName = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < beforeEmits.length; i++) {
        const e = beforeEmits[i];
        const list = beforeByName.get(e.name) ?? [];
        list.push(e.args);
        beforeByName.set(e.name, list);
    }
    for (const [name, bArgs] of beforeByName.entries()) {
        const aArgs = afterByName.get(name);
        if (!aArgs || aArgs.length === 0) {
            out.push({
                probe,
                kind: "emit_lost",
                nodeId,
                summary: `Al ejecutar ${label}, se perdió la acción emitida "${name}"`,
                before: bArgs,
                after: null,
            });
        } else if (stableJson(bArgs) !== stableJson(aArgs)) {
            out.push({
                probe,
                kind: "emit_args_changed",
                nodeId,
                summary: `Al ejecutar ${label}, cambiaron los argumentos de emit "${name}"`,
                before: bArgs,
                after: aArgs,
            });
        }
    }
    for (const [name, aArgs] of afterByName.entries()) {
        if (!beforeByName.has(name)) {
            out.push({
                probe,
                kind: "emit_added",
                nodeId,
                summary: `Al ejecutar ${label}, apareció una nueva acción emitida "${name}"`,
                before: null,
                after: aArgs,
            });
        }
    }

    // 3. Navigation
    if (stableJson(r1.navigatedTo) !== stableJson(r2.navigatedTo)) {
        for (const t of r1.navigatedTo) {
            if (!r2.navigatedTo.includes(t)) {
                out.push({
                    probe,
                    kind: "nav_lost",
                    nodeId,
                    summary: `Al ejecutar ${label}, se perdió la navegación a "${t}"`,
                    before: r1.navigatedTo,
                    after: r2.navigatedTo,
                });
            }
        }
        for (const t of r2.navigatedTo) {
            if (!r1.navigatedTo.includes(t)) {
                out.push({
                    probe,
                    kind: "nav_added",
                    nodeId,
                    summary: `Al ejecutar ${label}, se añadió navegación a "${t}"`,
                    before: r1.navigatedTo,
                    after: r2.navigatedTo,
                });
            }
        }
    }
}

const REGRESSION_KINDS = new Set<BehaviorChange["kind"]>([
    "signal_regression",
    "emit_lost",
    "emit_args_changed",
    "nav_lost",
    "handler_lost",
    "validation_error",
]);

/** Compara el comportamiento observable de dos `SduiEnvelope` ejecutando
 *  sondas interactivas (auto-derivadas + opcionales `events`) sobre el
 *  reconciliador real (`simulateEnvelope`). Detecta regresiones silenciosas
 *  incluso cuando el árbol visual es idéntico. */
export function compareBehavior(
    prevEnv: SduiEnvelope,
    nextEnv: SduiEnvelope,
    events?: readonly SimulatedEvent[],
): BehavioralComparison {
    const probes: SimulatedEvent[] = [];
    const seen = new Set<string>();
    const addProbes = (list: readonly SimulatedEvent[]) => {
        for (let i = 0; i < list.length; i++) {
            const k = stableJson(list[i]);
            if (!seen.has(k)) {
                seen.add(k);
                probes.push(list[i]);
            }
        }
    };
    addProbes(deriveInteractiveProbes(prevEnv));
    addProbes(deriveInteractiveProbes(nextEnv));
    if (events && events.length > 0) addProbes(events);

    const changes: BehaviorChange[] = [];
    let probesRun = 0;

    for (let i = 0; i < probes.length; i++) {
        const p = probes[i];
        const r1 = simulateEnvelope(prevEnv, [p]);
        const r2 = simulateEnvelope(nextEnv, [p]);
        probesRun++;
        compareSimResults(p, r1, r2, changes);
    }

    if (events && events.length > 1) {
        const r1 = simulateEnvelope(prevEnv, events);
        const r2 = simulateEnvelope(nextEnv, events);
        probesRun++;
        compareSimResults("sequence", r1, r2, changes);
    }

    const regressions = changes.filter((c) => REGRESSION_KINDS.has(c.kind));
    return {
        equivalent: changes.length === 0,
        probesRun,
        changes,
        regressions,
    };
}

function collectNodeIndex(
    root: RichNode | undefined,
    docHandlers?: Record<string, unknown>,
): { nodes: Map<string, string>; emits: Set<string>; modules: Set<string> } {
    const nodes = new Map<string, string>();
    const emits = new Set<string>();
    const modules = new Set<string>();
    let anon = 0;

    const scanIntents = (list: unknown) => {
        if (!Array.isArray(list)) return;
        for (let i = 0; i < list.length; i++) {
            const it = list[i] as Record<string, unknown> | null;
            if (!it || typeof it !== "object") continue;
            if (typeof it.emit === "string") emits.add(it.emit);
            if (typeof it.module === "string") {
                modules.add(it.module);
            } else if (it.module && typeof it.module === "object") {
                const m = it.module as { name?: string; command?: string };
                if (m.name && m.command) modules.add(`${m.name}.${m.command}`);
            }
        }
    };

    if (docHandlers && typeof docHandlers === "object") {
        for (const h of Object.values(docHandlers)) {
            if (h && typeof h === "object" && "do" in h) {
                scanIntents((h as { do?: unknown }).do);
            } else if (h && typeof h === "object" && "intents" in h) {
                scanIntents((h as { intents?: unknown }).intents);
            }
        }
    }

    const walk = (n: RichNode | undefined) => {
        if (!n || typeof n !== "object") return;
        const id = typeof n.id === "string" && n.id ? n.id : `#anon-${anon++}`;
        const sig = JSON.stringify({
            type: n.type,
            text: n.text,
            style: n.style,
            props: n.props,
            events: n.events,
        });
        nodes.set(id, sig);
        if (n.events) {
            for (const ev of Object.values(n.events)) {
                if (ev && typeof ev === "object" && "do" in ev) {
                    scanIntents((ev as { do?: unknown }).do);
                }
            }
        }
        if (n.then) walk(n.then);
        if (n.else) walk(n.else);
        if (n.cases) {
            for (const c of Object.values(n.cases)) walk(c);
        }
        if (n.default) walk(n.default);
        if (Array.isArray(n.children)) {
            for (let i = 0; i < n.children.length; i++) walk(n.children[i]);
        }
    };
    walk(root);
    return { nodes, emits, modules };
}

/** Compara la revisión publicada actual contra una propuesta (nodos añadidos/
 *  eliminados/modificados, cambios en signals, nuevos intents/grants y
 *  regresiones de comportamiento verificadas en el reconciliador real,
 *  ADR-0234 §A5). */
export function diffEnvelopes(
    prevEnv: SduiEnvelope | null | undefined,
    nextEnv: SduiEnvelope,
    opts?: { events?: readonly SimulatedEvent[] },
): EnvelopeDiff {
    const a = collectNodeIndex(prevEnv?.doc?.root, prevEnv?.doc?.handlers as Record<string, unknown> | undefined);
    const b = collectNodeIndex(nextEnv.doc?.root, nextEnv.doc?.handlers as Record<string, unknown> | undefined);
    const addedNodes: string[] = [];
    const removedNodes: string[] = [];
    const changedNodes: string[] = [];

    b.nodes.forEach((sig, id) => {
        if (!a.nodes.has(id)) addedNodes.push(id);
        else if (a.nodes.get(id) !== sig) changedNodes.push(id);
    });
    a.nodes.forEach((_sig, id) => {
        if (!b.nodes.has(id)) removedNodes.push(id);
    });

    const prevSigs = new Set(Object.keys(prevEnv?.signals ?? {}));
    const nextSigs = new Set(Object.keys(nextEnv.signals ?? {}));
    const addedSignals = Array.from(nextSigs).filter((k) => !prevSigs.has(k));
    const removedSignals = Array.from(prevSigs).filter((k) => !nextSigs.has(k));

    const addedEmits = Array.from(b.emits).filter((k) => !a.emits.has(k));
    const removedEmits = Array.from(a.emits).filter((k) => !b.emits.has(k));
    const addedModules = Array.from(b.modules).filter((k) => !a.modules.has(k));

    const behavior: BehavioralComparison = prevEnv
        ? compareBehavior(prevEnv, nextEnv, opts?.events)
        : { equivalent: true, probesRun: 0, changes: [], regressions: [] };

    return {
        addedNodes,
        removedNodes,
        changedNodes,
        addedSignals,
        removedSignals,
        addedEmits,
        removedEmits,
        addedModules,
        behavior,
    };
}
