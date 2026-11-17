// @elurjs/universal/testing — arnés de pantallas DOM-free (ADR-0199).
//
// Monta un UIResult contra el reconciler real y un aplicador en memoria:
// sin jsdom, sin navegador y sin host nativo. Sirve para tests de
// pantalla rápidos (≈ms) con la misma semántica de nodos/props/eventos
// que producción.
//
//   const screen = renderTestScreen(ui`<button @press=${...}>...</button>`);
//   screen.fire.press(screen.byRole("button")[0]);
//   expect(screen.text(screen.root)).toContain("1");
//
// NO sustituye la paridad: el layout, el pintado y los backends reales
// siguen cubiertos por tests/parity, TCK y paridad geométrica.

import { createReconciler, type ReconcilerHandle } from "../reconciler/reconciler";
import { makeEnvelope, type EventName } from "../events";
import type { DisplayOp } from "../transport/format";
import type { UIResult } from "../ir/ui";
import type { Signal } from "@elurjs/core/signals";

/** Nodo en memoria — forma mínima para inspección y eventos. */
export interface TestNode {
    readonly id: number;
    readonly type: string;
    props: Record<string, unknown>;
    style: Record<string, unknown>;
    semantics: Record<string, unknown>;
    text: string;
    children: TestNode[];
    parent: TestNode | null;
    events: Record<string, string>;
}

export interface TestScreen {
    readonly root: TestNode | null;
    readonly nodes: ReadonlyMap<number, TestNode>;
    readonly ops: readonly DisplayOp[];
    readonly handlers: Record<string, (e?: unknown) => void>;
    readonly signals: Record<string, Signal<unknown>>;
    find(predicate: (node: TestNode) => boolean): TestNode | undefined;
    findAll(predicate: (node: TestNode) => boolean): TestNode[];
    byText(text: string | RegExp): TestNode[];
    byRole(role: string): TestNode[];
    byLabel(label: string | RegExp): TestNode[];
    /** Texto del nodo y de sus descendientes, en orden DFS. */
    text(node: TestNode | null): string;
    fire: {
        press(node: TestNode): unknown;
        input(node: TestNode, value: string): unknown;
        change(node: TestNode, value: boolean): unknown;
        custom(node: TestNode, event: string, data?: Record<string, unknown>): unknown;
    };
    unmount(): void;
}

export interface RenderTestOptions {
    strictStyles?: boolean;
    strictProps?: boolean;
    strictEvents?: boolean;
    nativeList?: boolean;
    /** Prefijo de ids de autoría (mismo que el mount real). */
    idPrefix?: string;
}

function mkNode(id: number, type: string): TestNode {
    return {
        id, type,
        props: {}, style: {}, semantics: {},
        text: "", children: [], parent: null, events: {},
    };
}

function detach(node: TestNode): void {
    if (!node.parent) return;
    const i = node.parent.children.indexOf(node);
    if (i >= 0) node.parent.children.splice(i, 1);
    node.parent = null;
}

function insert(node: TestNode, parent: TestNode, index: number): void {
    detach(node);
    const at = Math.max(0, Math.min(index, parent.children.length));
    parent.children.splice(at, 0, node);
    node.parent = parent;
}

function removeSubtree(
    node: TestNode, nodes: Map<number, TestNode>,
): void {
    for (const c of [...node.children]) removeSubtree(c, nodes);
    detach(node);
    nodes.delete(node.id);
}

function matchesText(v: string, q: string | RegExp): boolean {
    return typeof q === "string" ? v.includes(q) : q.test(v);
}

/**
 * Monta `result` en un árbol en memoria y devuelve la pantalla de test.
 * El reconciler emite ops síncronamente; no hay backend que las aplique.
 */
export function renderTestScreen(
    result: UIResult,
    opts: RenderTestOptions = {},
): TestScreen {
    const nodes = new Map<number, TestNode>();
    const ops: DisplayOp[] = [];
    let root: TestNode | null = null;
    let handle: ReconcilerHandle | null = null;

    const apply = (op: DisplayOp): void => {
        ops.push(op);
        switch (op.op) {
            case "create-node": {
                const n = mkNode(op.id, op.type);
                nodes.set(op.id, n);
                if (root === null) root = n;
                break;
            }
            case "update-text": {
                const n = nodes.get(op.id);
                if (n) n.text = op.value;
                break;
            }
            case "update-props": {
                const n = nodes.get(op.id);
                if (n) Object.assign(n.props, op.changedProps);
                break;
            }
            case "update-style": {
                const n = nodes.get(op.id);
                if (n) Object.assign(n.style, op.style);
                break;
            }
            case "update-semantics": {
                const n = nodes.get(op.id);
                if (!n) break;
                for (const [k, v] of Object.entries(op.semantics)) {
                    if (v === null || v === undefined) delete n.semantics[k];
                    else n.semantics[k] = v;
                }
                break;
            }
            case "insert-child": {
                const child = nodes.get(op.childId);
                const parent = op.parentId === 0
                    ? null : nodes.get(op.parentId);
                if (!child) break;
                if (parent) insert(child, parent, op.index);
                else detach(child);
                break;
            }
            case "remove-child": {
                const child = nodes.get(op.childId);
                if (child) detach(child);
                break;
            }
            case "move-child": {
                const child = nodes.get(op.childId);
                const parent = nodes.get(op.parentId);
                if (child && parent) insert(child, parent, op.index);
                break;
            }
            case "delete-node": {
                const n = nodes.get(op.id);
                if (n) removeSubtree(n, nodes);
                break;
            }
            case "attach-event": {
                const n = nodes.get(op.id);
                if (n) n.events[op.event] = op.handler;
                break;
            }
            case "detach-event": {
                const n = nodes.get(op.id);
                if (n) delete n.events[op.event];
                break;
            }
            case "batch-update": {
                for (const inner of op.ops) apply(inner);
                break;
            }
            default:
                // layout/list/nav/platform-view se conservan en `ops` para
                // inspección; el árbol de nodos no los materializa.
                break;
        }
    };

    handle = createReconciler({
        ir: result.document,
        signals: result.signals,
        emit: apply,
        handlers: result.handlers,
        keyFns: result.keyFns,
        factories: result.factories,
        strictStyles: opts.strictStyles,
        strictProps: opts.strictProps,
        strictEvents: opts.strictEvents,
        nativeList: opts.nativeList,
        idPrefix: opts.idPrefix,
    });

    const all = (): TestNode[] => [...nodes.values()];
    const textOf = (node: TestNode | null): string => {
        if (!node) return "";
        let out = node.text;
        for (const c of node.children) out += textOf(c);
        return out;
    };

    const fire = (node: TestNode, event: string,
        data: Record<string, unknown>): unknown => {
        const handler = node.events[event];
        if (!handler) {
            throw new Error(
                `[testing] el nodo ${node.id} (${node.type}) no tiene ` +
                `handler para "${event}"`);
        }
        const fn = result.handlers[handler];
        if (typeof fn !== "function") {
            throw new Error(
                `[testing] handler "${handler}" no está en UIResult.handlers`);
        }
        return fn(makeEnvelope(
            event as EventName, "user", data as never, Date.now(),
        ));
    };

    return {
        get root() { return root; },
        nodes,
        ops,
        handlers: result.handlers,
        signals: result.signals,
        find(predicate) { return all().find(predicate); },
        findAll(predicate) { return all().filter(predicate); },
        byText(text) {
            return all().filter((n) => matchesText(textOf(n), text));
        },
        byRole(role) {
            return all().filter((n) =>
                n.semantics.role === role || n.props.role === role);
        },
        byLabel(label) {
            return all().filter((n) => {
                const v = n.semantics.label ?? n.props.label;
                return typeof v === "string" && matchesText(v, label);
            });
        },
        text(node) { return textOf(node); },
        fire: {
            press(node) {
                return fire(node, "press", { x: 0, y: 0 });
            },
            input(node, value) {
                return fire(node, "input", { text: value });
            },
            change(node, value) {
                return fire(node, "change", { checked: value });
            },
            custom(node, event, data) {
                return fire(node, event, data ?? {});
            },
        },
        unmount() {
            if (!handle) return;
            handle.destroy();
            handle.dispose();
            handle = null;
            nodes.clear();
            root = null;
        },
    };
}
