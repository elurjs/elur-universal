/**
 * Entorno reactivo (`viewport`, `windowInsets`, `reducedMotion`) y
 * referencias imperativas a nodos (`createNodeRef`) para `@elurjs/universal`.
 *
 * 100 % DOM-free: funciona idéntico en Web, Android (QuickJS-ng / Hermes)
 * y Linux.
 */

import { signal, type Signal } from "@elurjs/core/signals";
import { NATIVE_ABI_VERSION, type NativeModuleDef } from "../native/module";
import type { DisplayOp } from "../transport/format";

export const UI_MODULE = "ui";

/** Módulo builtin del host ("ui") — medida asíncrona de nodos e intercepción de Back. */
export const uiModuleDef: NativeModuleDef = {
    name: UI_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["ui-host"],
    platforms: ["android", "linux", "windows"],
    commands: {
        measureInWindow: {
            input: { id: "number" },
            output: { x: "number", y: "number", width: "number", height: "number" },
        },
        setBackIntercept: {
            input: { active: "boolean" },
            output: {},
        },
    },
};

export type BreakpointName = "compact" | "medium" | "expanded";

export interface ViewportState {
    readonly width: number;
    readonly height: number;
    readonly breakpoint: BreakpointName;
    readonly fontScale: number;
}

export interface WindowInsets {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
    readonly imeBottom: number;
}

export function breakpointOfWidth(width: number): BreakpointName {
    if (width < 600) return "compact";
    if (width < 840) return "medium";
    return "expanded";
}

export const viewport: Signal<ViewportState> = signal<ViewportState>({
    width: 390,
    height: 844,
    breakpoint: "compact",
    fontScale: 1,
});

export const windowInsets: Signal<WindowInsets> = signal<WindowInsets>({
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    imeBottom: 0,
});

export const reducedMotion: Signal<boolean> = signal<boolean>(false);

/** Actualiza reactivamente las dimensiones y escala tipográfica del viewport. */
export function setViewport(patch: {
    width?: number;
    height?: number;
    fontScale?: number;
}): void {
    const cur = viewport.value;
    const width = patch.width ?? cur.width;
    const height = patch.height ?? cur.height;
    const fontScale = patch.fontScale ?? cur.fontScale;
    const breakpoint = breakpointOfWidth(width);
    if (
        cur.width === width &&
        cur.height === height &&
        cur.fontScale === fontScale &&
        cur.breakpoint === breakpoint
    ) {
        return;
    }
    viewport.value = { width, height, breakpoint, fontScale };
}

/** Actualiza reactivamente los insets de sistema y teclado (IME). */
export function setWindowInsets(patch: Partial<WindowInsets>): void {
    const cur = windowInsets.value;
    const next: WindowInsets = {
        top: patch.top ?? cur.top,
        right: patch.right ?? cur.right,
        bottom: patch.bottom ?? cur.bottom,
        left: patch.left ?? cur.left,
        imeBottom: patch.imeBottom ?? cur.imeBottom,
    };
    if (
        cur.top === next.top &&
        cur.right === next.right &&
        cur.bottom === next.bottom &&
        cur.left === next.left &&
        cur.imeBottom === next.imeBottom
    ) {
        return;
    }
    windowInsets.value = next;
}

/** Actualiza la preferencia del sistema de reducir movimiento. */
export function setReducedMotion(enabled: boolean): void {
    const v = Boolean(enabled);
    if (reducedMotion.value !== v) {
        reducedMotion.value = v;
    }
}

export interface NodeRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface ScrollToOptions {
    x?: number;
    y?: number;
    animated?: boolean;
}

export interface ScrollToIndexOptions {
    index: number;
    rowHeight?: number;
    animated?: boolean;
}

export interface NodeRefHostBinding {
    readonly numericId: number;
    readonly emit: (op: DisplayOp) => void;
    readonly measure?: () => Promise<NodeRect> | NodeRect;
    element?: unknown;
}

/** Resolver opcional backend-specific: id numérico → elemento/handle.
 *  Lo instala el aplicador (web: HTMLElement; nativo: host binding). */
export type NodeElementResolver = (numericId: number) => unknown;

/** Resolver opcional de medida en ventana (nativo: comando async al host UI). */
export type NodeMeasureResolver = (numericId: number) => Promise<NodeRect> | NodeRect;

const NODE_REF_STATE_KEY = Symbol.for("elur.noderef.state");

interface NodeRefSharedState {
    elementResolver: NodeElementResolver | null;
    measureResolver: NodeMeasureResolver | null;
    activeRefs: Set<NodeRef<unknown>>;
}

function refState(): NodeRefSharedState {
    const g = globalThis as Record<symbol, unknown>;
    let st = g[NODE_REF_STATE_KEY] as NodeRefSharedState | undefined;
    if (!st) {
        st = {
            elementResolver: null,
            measureResolver: null,
            activeRefs: new Set<NodeRef<unknown>>(),
        };
        g[NODE_REF_STATE_KEY] = st;
    }
    return st;
}

/** Instala el resolver del backend vigente (último gana). */
export function setNodeElementResolver(fn: NodeElementResolver | null): void {
    refState().elementResolver = fn;
}

/** Retira el resolver solo si sigue siendo el vigente. */
export function clearNodeElementResolver(fn: NodeElementResolver): void {
    const st = refState();
    if (st.elementResolver === fn) st.elementResolver = null;
}

/** Instala el resolver de medida en ventana del host vigente. */
export function setNodeMeasureResolver(fn: NodeMeasureResolver | null): void {
    refState().measureResolver = fn;
}

/** Retira el resolver de medida solo si sigue siendo el vigente. */
export function clearNodeMeasureResolver(fn: NodeMeasureResolver): void {
    const st = refState();
    if (st.measureResolver === fn) st.measureResolver = null;
}

export interface NodeRef<T = unknown> {
    readonly current: Signal<T | null>;
    readonly nodeId: Signal<number | null>;
    focus(): void;
    blur(): void;
    scrollTo(opts: ScrollToOptions): void;
    scrollToIndex(opts: ScrollToIndexOptions): void;
    measureInWindow(): Promise<NodeRect>;
    _bind(binding: NodeRefHostBinding | null): void;
    /** Re-resuelve el elemento si el backend lo creó después del bind
     *  (el reconciler emite create-node y el flush llega después). */
    _refresh(): void;
}

/** Re-resuelve todos los NodeRef vivos contra el resolver vigente. El
 *  aplicador lo llama tras el flush que materializa los elementos. */
export function refreshNodeRefs(): void {
    for (const ref of refState().activeRefs) ref._refresh();
}

/**
 * Crea una referencia imperativa a un nodo del árbol `ui` sin añadir
 * opcodes nuevos al Display List:
 * - `.focus()` / `.blur()` emiten `update-semantics: { focused: true|false }`
 * - `.scrollTo()` / `.scrollToIndex()` emiten `update-props: { scrollTop, scrollLeft }`
 * - `.measureInWindow()` devuelve el rectángulo `{ x, y, width, height }`
 */
export function createNodeRef<T = unknown>(): NodeRef<T> {
    const current = signal<T | null>(null);
    const nodeId = signal<number | null>(null);
    let activeBinding: NodeRefHostBinding | null = null;
    const ref: NodeRef<T> = {
        current,
        nodeId,
        focus(): void {
            if (!activeBinding) return;
            activeBinding.emit({
                op: "update-semantics",
                id: activeBinding.numericId,
                semantics: { focused: true },
            });
        },
        blur(): void {
            if (!activeBinding) return;
            activeBinding.emit({
                op: "update-semantics",
                id: activeBinding.numericId,
                semantics: { focused: false },
            });
        },
        scrollTo(opts: ScrollToOptions): void {
            if (!activeBinding) return;
            const changedProps: Record<string, unknown> = {};
            if (opts.y !== undefined) changedProps.scrollTop = opts.y;
            if (opts.x !== undefined) changedProps.scrollLeft = opts.x;
            if (Object.keys(changedProps).length > 0) {
                activeBinding.emit({
                    op: "update-props",
                    id: activeBinding.numericId,
                    changedProps,
                });
            }
        },
        scrollToIndex(opts: ScrollToIndexOptions): void {
            if (!activeBinding) return;
            const rowH = opts.rowHeight ?? 48;
            const y = Math.max(0, opts.index * rowH);
            activeBinding.emit({
                op: "update-props",
                id: activeBinding.numericId,
                changedProps: { scrollTop: y },
            });
        },
        async measureInWindow(): Promise<NodeRect> {
            if (!activeBinding) {
                return { x: 0, y: 0, width: 0, height: 0 };
            }
            if (activeBinding.measure) {
                return activeBinding.measure();
            }
            const mr = refState().measureResolver;
            if (mr) {
                return mr(activeBinding.numericId);
            }
            if (activeBinding.element === undefined) {
                ref._refresh();
            }
            const el = activeBinding.element as
                | { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } }
                | undefined;
            if (el && typeof el.getBoundingClientRect === "function") {
                const r = el.getBoundingClientRect();
                return { x: r.left, y: r.top, width: r.width, height: r.height };
            }
            return { x: 0, y: 0, width: 0, height: 0 };
        },
        _bind(binding: NodeRefHostBinding | null): void {
            const st = refState();
            const resolved = binding && binding.element === undefined &&
                st.elementResolver
                ? { ...binding, element: st.elementResolver(binding.numericId) }
                : binding;
            activeBinding = resolved;
            nodeId.value = resolved ? resolved.numericId : null;
            if (resolved) st.activeRefs.add(ref as NodeRef<unknown>);
            else st.activeRefs.delete(ref as NodeRef<unknown>);
            current.value = (resolved?.element as T | undefined) ?? null;
        },
        _refresh(): void {
            if (!activeBinding || activeBinding.element !== undefined) return;
            const er = refState().elementResolver;
            if (!er) return;
            const el = er(activeBinding.numericId);
            if (el !== undefined && el !== null) {
                activeBinding.element = el;
                current.value = el as T;
            }
        },
    };
    return ref;
}

export function isNodeRef(v: unknown): v is NodeRef<unknown> {
    return (
        typeof v === "object" &&
        v !== null &&
        typeof (v as NodeRef<unknown>)._bind === "function" &&
        typeof (v as NodeRef<unknown>).focus === "function"
    );
}
