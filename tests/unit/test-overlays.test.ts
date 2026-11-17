// ADR-0200 — overlays (modal/bottom sheet/toast), back interceptors,
// inert del fondo y foco restaurado. Sin DOM: se inspeccionan las ops
// que el ScreenHost emite al backend.

import { describe, it, expect, afterEach, vi } from "vitest";
import {
    createModal, createBottomSheet, createToast,
    createAnchoredPopover, createAnchoredTooltip, mountSduiOverlay,
    createRouter, createScreenHost, defineRoutes, ui,
    type DisplayOp,
} from "../../src";

function mountHost(): {
    host: ReturnType<typeof createScreenHost>;
    router: ReturnType<typeof createRouter>;
    ops: DisplayOp[];
    handlers: Record<string, (e?: unknown) => void>;
} {
    const ops: DisplayOp[] = [];
    const handlers: Record<string, (e?: unknown) => void> = {};
    const routes = defineRoutes([{
        path: "/",
        component: async () => ({
            default: () => ui`<column><text>home</text></column>`,
        }),
    }]);
    const router = createRouter({ routes });
    const host = createScreenHost({
        router, routes,
        emit: (op) => ops.push(op),
        handlers,
    });
    return { host, router, ops, handlers };
}

function overlayHostId(ops: DisplayOp[]): number | null {
    for (const op of ops) {
        if (op.op === "update-style" && op.style &&
            (op.style as Record<string, unknown>).zIndex === 1000) {
            return op.id;
        }
    }
    return null;
}

function panHandler(ops: DisplayOp[]): {
    id: number; handler: string;
} | null {
    for (const op of ops) {
        if (op.op === "attach-event" && op.event === "pan") {
            return { id: op.id, handler: op.handler };
        }
    }
    return null;
}

function pan(phase: string, dy: number): unknown {
    return { event: "pan", data: { phase, x: 0, y: 0, dx: 0, dy } };
}

let disposeHost: (() => void) | null = null;

afterEach(() => {
    disposeHost?.();
    disposeHost = null;
    vi.useRealTimers();
});

describe("overlays (ADR-0200)", () => {
    it("modal: abre encima, inertea el fondo, back cierra y restaura", async () => {
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();

        const modal = createModal(() => ui`<text>Hola</text>`);
        modal.open();
        expect(modal.isOpen.value).toBe(true);
        const oid = overlayHostId(ops);
        expect(oid).not.toBeNull();
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === oid &&
            (o.style as Record<string, unknown>).display === "flex")).toBe(true);
        const inert = ops.filter((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === false);
        expect(inert.length).toBeGreaterThan(0);

        expect(host.handleBack()).toBe(true);
        expect(modal.isOpen.value).toBe(false);
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === oid &&
            (o.style as Record<string, unknown>).display === "none")).toBe(true);
        const restored = ops.filter((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === null);
        expect(restored.length).toBeGreaterThan(0);
        expect(host.handleBack()).toBe(false);
    });

    it("modal no dismissible: back se consume pero no cierra", async () => {
        const { host, router } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const modal = createModal(() => ui`<text>Fijo</text>`,
            { dismissible: false });
        modal.open();
        expect(host.handleBack()).toBe(true);
        expect(modal.isOpen.value).toBe(true);
        modal.close();
        expect(modal.isOpen.value).toBe(false);
    });

    it("bottom sheet usa el mismo contrato de back/cierre", async () => {
        const { host, router } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const sheet = createBottomSheet(() => ui`<text>Sheet</text>`);
        sheet.open();
        expect(sheet.isOpen.value).toBe(true);
        expect(host.handleBack()).toBe(true);
        expect(sheet.isOpen.value).toBe(false);
    });

    it("bottom sheet: drag traslada y umbral confirma cierre", async () => {
        const { host, router, ops, handlers } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const sheet = createBottomSheet(() => ui`<text>Sheet</text>`,
            { closeThreshold: 96 });
        sheet.open();
        expect(sheet.isOpen.value).toBe(true);

        const bind = panHandler(ops);
        expect(bind).not.toBeNull();
        const fire = handlers[bind!.handler];
        expect(fire).toBeTypeOf("function");

        fire!(pan("move", 40));
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === bind!.id &&
            (o.style as Record<string, unknown>).translateY === 40)).toBe(true);

        fire!(pan("end", 150));
        expect(sheet.isOpen.value).toBe(false);
    });

    it("bottom sheet: drag bajo el umbral vuelve a 0 sin cerrar", async () => {
        const { host, router, ops, handlers } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const sheet = createBottomSheet(() => ui`<text>Sheet</text>`,
            { closeThreshold: 96 });
        sheet.open();
        const bind = panHandler(ops)!;
        handlers[bind.handler]!(pan("move", 30));
        handlers[bind.handler]!(pan("end", 30));
        expect(sheet.isOpen.value).toBe(true);
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === bind.id &&
            (o.style as Record<string, unknown>).translateY === 0)).toBe(true);
    });

    it("bottom sheet dragToDismiss:false ignora el gesto", async () => {
        const { host, router, ops, handlers } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const sheet = createBottomSheet(() => ui`<text>Sheet</text>`,
            { dragToDismiss: false });
        sheet.open();
        const bind = panHandler(ops)!;
        handlers[bind.handler]!(pan("move", 60));
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === bind.id &&
            (o.style as Record<string, unknown>).translateY === 60)).toBe(false);
        handlers[bind.handler]!(pan("end", 200));
        expect(sheet.isOpen.value).toBe(true);
        sheet.close();
    });

    it("popover anclado: mide el ancla y posiciona debajo", async () => {
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const pop = createAnchoredPopover(() => ui`<text>pop</text>`, {
            anchor: { measureInWindow: async () =>
                ({ x: 10, y: 20, width: 50, height: 30 }) },
            placement: "bottom",
        });
        const opened = pop.open();
        await new Promise((r) => setTimeout(r, 0));
        expect(pop.isOpen.value).toBe(true);
        expect(ops.some((o) =>
            o.op === "update-style" &&
            (o.style as Record<string, unknown>).top === 58 &&
            (o.style as Record<string, unknown>).left === 10)).toBe(true);
        expect(host.handleBack()).toBe(true);
        await opened;
        expect(pop.isOpen.value).toBe(false);
    });

    it("popover sin ancla cae al frame modal centrado", async () => {
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const pop = createAnchoredPopover(() => ui`<text>pop</text>`);
        pop.open();
        await new Promise((r) => setTimeout(r, 0));
        expect(pop.isOpen.value).toBe(true);
        const inert = ops.filter((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === false);
        expect(inert.length).toBeGreaterThan(0);
        pop.close();
    });

    it("tooltip anclado: no inertea el fondo y se autodestruye", async () => {
        vi.useFakeTimers();
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const tip = createAnchoredTooltip("detalle", {
            anchor: { x: 5, y: 5, width: 10, height: 10 },
            duration: 40,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(ops.some((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === false)).toBe(false);
        vi.advanceTimersByTime(50);
        expect(ops.some((o) =>
            o.op === "update-style" &&
            (o.style as Record<string, unknown>).display === "none")).toBe(true);
        tip.close();
    });

    it("overlay SDUI: envelope bajado monta en el host modal", async () => {
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();
        const handle = mountSduiOverlay({
            sdui: 1,
            doc: { root: { type: "column", children: [
                { type: "text", text: "remoto" },
            ] } },
        }, {}, { mode: "static" });
        const inert = ops.filter((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === false);
        expect(inert.length).toBeGreaterThan(0);
        expect(ops.some((o) =>
            o.op === "update-text" && o.value === "remoto")).toBe(true);
        handle.close();
        expect(ops.some((o) =>
            o.op === "update-style" &&
            (o.style as Record<string, unknown>).display === "none")).toBe(true);
    });

    it("toast: host propio, no inertea el fondo y se autodestruye", async () => {
        vi.useFakeTimers();
        const { host, router, ops } = mountHost();
        disposeHost = () => host.dispose();
        await router.push("/");
        await host.settled();

        const toast = createToast("Guardado", { duration: 40 });
        const toastStyle = ops.find((o) =>
            o.op === "update-style" &&
            (o.style as Record<string, unknown>).zIndex === 1001);
        const toastId = toastStyle && toastStyle.op === "update-style"
            ? toastStyle.id : undefined;
        expect(toastId).toBeTypeOf("number");
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === toastId &&
            (o.style as Record<string, unknown>).display === "flex")).toBe(true);
        expect(ops.some((o) =>
            o.op === "update-semantics" &&
            (o.semantics as Record<string, unknown>).accessible === false)).toBe(false);

        vi.advanceTimersByTime(50);
        expect(ops.some((o) =>
            o.op === "update-style" && o.id === toastId &&
            (o.style as Record<string, unknown>).display === "none")).toBe(true);
        toast.close();
    });
});
