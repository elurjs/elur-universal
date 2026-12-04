// src/sdui/feedback.ts — feedback loop visual e interactivo para agentes IA
// (ADR-0234 §A5): wireframe SVG determinista desde `OracleNode[]`, simulación
// interactiva in-memory (`simulateEnvelope`) y diff estructural/seguridad
// (`diffEnvelopes`). DOM-free (QuickJS-ng / Hermes / V8).

import { createReconciler } from "../reconciler/reconciler";
import type { DisplayOp } from "../transport/format";
import type { Diagnostic } from "./diagnostics";
import { mountEnvelope, validateEnvelope, type SduiEnvelope } from "./envelope";
import type { RichNode } from "./lower";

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

    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.kind === "send") {
            const sig = mounted.signals[ev.machine];
            const mach = env.doc.machines?.[ev.machine];
            if (sig && mach) {
                const cur = String(sig.value);
                const trans = mach.states[cur]?.on?.[ev.event];
                const next = typeof trans === "string" ? trans : trans?.target;
                if (next && mach.states[next]) sig.value = next;
            }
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

export type EnvelopeDiff = {
    addedNodes: string[];
    removedNodes: string[];
    changedNodes: string[];
    addedSignals: string[];
    removedSignals: string[];
    addedEmits: string[];
    removedEmits: string[];
    addedModules: string[];
};

function collectNodeIndex(
    root: RichNode | undefined,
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
            if (it.module && typeof it.module === "object") {
                const m = it.module as { name?: string; command?: string };
                if (m.name && m.command) modules.add(`${m.name}.${m.command}`);
            }
        }
    };

    const walk = (n: RichNode | undefined) => {
        if (!n || typeof n !== "object") return;
        const id = typeof n.id === "string" && n.id ? n.id : `#anon-${anon++}`;
        const sig = JSON.stringify({
            type: n.type,
            text: n.text,
            style: n.style,
            props: n.props,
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
 *  eliminados/modificados, cambios en signals y nuevos intents/grants, ADR-0234 §A5). */
export function diffEnvelopes(
    prevEnv: SduiEnvelope | null | undefined,
    nextEnv: SduiEnvelope,
): EnvelopeDiff {
    const a = collectNodeIndex(prevEnv?.doc?.root);
    const b = collectNodeIndex(nextEnv.doc?.root);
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

    return {
        addedNodes,
        removedNodes,
        changedNodes,
        addedSignals,
        removedSignals,
        addedEmits,
        removedEmits,
        addedModules,
    };
}
