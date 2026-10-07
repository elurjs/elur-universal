// @vitest-environment jsdom
// ADR-0149 — gestión de foco: memoria por entry (tracker __elur_foc),
// restore tras remount (update-semantics focused) y tras pop-back
// (reconciler.restoreFocus). `focus` en NavStackSnapshot es aditivo —
// STATE_SNAPSHOT_VERSION no bumpó; SEMANTICS_VERSION tampoco entonces
// (focused/focusable ya existían, ADR-0117) — v3 llegó con ADR-0152.
import { describe, it, expect, vi, afterEach } from "vitest";
import { ui } from "../../src/ir/ui";
import { SEMANTIC_PROPS, SEMANTICS_VERSION } from "../../src/ir/semantics";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createWebApplier } from "../../src/backends/web";
import { createRouter, defineRoutes } from "../../src/router";
import { snapshotNavStack, restoreNavStack } from "../../src/app/state";
import type { DisplayOp } from "../../src/transport/format";

afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
});

const routes = defineRoutes([
    { path: "/", component: async () => ({ default: () => ui`<text>h</text>` }) },
    { path: "/form", component: async () => ({ default: () => ui`<text>f</text>` }) },
]);

describe("ADR-0149 — snapshot", () => {
    it("serializa focus por entry desde focusSlot", async () => {
        const router = createRouter({ routes });
        await router.push("/form");
        const top = router.stack.value[router.stack.value.length - 1];
        top.focusSlot = { nodeId: "email" };
        const snap = snapshotNavStack(router);
        expect(snap.stack[0].focus).toBe("email");
        // mutar la caja viva no reescribe el snapshot
        top.focusSlot.nodeId = "otro";
        expect(snap.stack[0].focus).toBe("email");
    });

    it("omite focus cuando el entry no recuerda nodo", async () => {
        const router = createRouter({ routes });
        await router.push("/");
        const snap = snapshotNavStack(router);
        expect("focus" in snap.stack[0]).toBe(false);
    });

    it("restoreNavStack siembra focusSlot del entry", async () => {
        const router = createRouter({ routes });
        await restoreNavStack(router, {
            stack: [{ url: "/form", focus: "email" }],
        });
        const top = router.stack.value[router.stack.value.length - 1];
        expect(top.focusSlot).toEqual({ nodeId: "email" });
    });
});

describe("ADR-0149 — reconciler", () => {
    const collect = (
        focusState: { nodeId?: string },
        doc: Parameters<typeof createReconciler>[0]["ir"],
        signals: Parameters<typeof createReconciler>[0]["signals"],
        appHandlers: Record<string, (e?: unknown) => void> = {},
    ) => {
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = { ...appHandlers };
        const h = createReconciler({
            ir: doc, signals, emit: (op) => ops.push(op), handlers,
            focusState,
        });
        return { ops, handlers, handle: h };
    };

    it("nodo enfocable con id cablea tracker __elur_foc y no duplica attach", () => {
        const { document: doc, signals } = ui`
            <button id="ok"><text>ok</text></button>`;
        const { ops, handlers } = collect({}, doc, signals);
        const focusAttaches = ops.filter(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "focus");
        expect(focusAttaches).toHaveLength(1);
        const hname = (focusAttaches[0] as { handler: string }).handler;
        expect(hname).toMatch(/^__elur_foc:/);
        expect(typeof handlers[hname]).toBe("function");
    });

    it("focus real escribe el slot y reenvía el envelope a la app", () => {
        const appFocus = vi.fn();
        const res = ui`<text-input id="email" @focus=${appFocus} />`;
        const focusState: { nodeId?: string } = {};
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {
            ...res.handlers,
        };
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers, focusState,
        });
        const attaches = ops.filter(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "focus");
        // un solo attach — el tracker posee el slot y reenvía a la app
        expect(attaches).toHaveLength(1);
        const hname = (attaches[0] as { handler: string }).handler;
        expect(hname).toMatch(/^__elur_foc:/);
        handlers[hname]({ type: "focus", data: {} });
        expect(focusState.nodeId).toBe("email");
        expect(appFocus).toHaveBeenCalledWith({ type: "focus", data: {} });
    });

    it("remount con focusState.nodeId sembrado emite update-semantics focused y consume", () => {
        const focusState = { nodeId: "email" };
        const { document: doc, signals } = ui`<text-input id="email" />`;
        const { ops } = collect(focusState, doc, signals);
        const sem = ops.find((o) => o.op === "update-semantics") as
            { semantics: Record<string, unknown> } | undefined;
        expect(sem?.semantics.focused).toBe(true);
        expect(focusState.nodeId).toBeUndefined();
    });

    it("nodo sin id no se trackea aunque sea enfocable", () => {
        const { document: doc, signals } = ui`<button><text>x</text></button>`;
        const { ops } = collect({}, doc, signals);
        const attach = ops.find(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "focus");
        expect(attach).toBeUndefined();
    });

    it("restoreFocus re-aplica focused sobre el último nodo enfocado", () => {
        const focusState: { nodeId?: string } = {};
        const { document: doc, signals } = ui`<text-input id="email" />`;
        const { ops, handlers, handle } = collect(focusState, doc, signals);
        // nada enfocado aún — no-op
        ops.length = 0;
        handle.restoreFocus();
        expect(ops.filter((o) => o.op === "update-semantics")).toHaveLength(0);
        // el usuario enfoca → se recuerda el id numérico
        const hname = Object.keys(handlers).find((k) =>
            k.startsWith("__elur_foc:"));
        expect(hname).toBeDefined();
        handlers[hname!]({});
        handle.restoreFocus();
        const sem = ops.find((o) => o.op === "update-semantics") as
            { semantics: Record<string, unknown> } | undefined;
        expect(sem?.semantics.focused).toBe(true);
    });

    it("focusable declarado basta para trackear un contenedor nombrado", () => {
        const { document: doc, signals } = ui`
            <column id="panel" focusable=${true} />`;
        const { ops } = collect({}, doc, signals);
        const attach = ops.find(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "focus");
        expect(attach).toBeDefined();
        expect((attach as { handler: string }).handler)
            .toMatch(/^__elur_foc:/);
    });
});

describe("ADR-0149 — backend web (jsdom)", () => {
    it("update-semantics focused mueve el foco DOM", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "shell" });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "create-node", id: 2, type: "button" });
        applier.emit({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
        applier.emit({
            op: "update-semantics", id: 2, semantics: { focusable: true },
        });
        applier.emit({
            op: "update-semantics", id: 2, semantics: { focused: true },
        });
        applier.flush();
        const el = container.querySelector("button");
        expect(el).not.toBeNull();
        expect(document.activeElement).toBe(el);
        applier.destroy();
    });
});

describe("ADR-0149 — contrato", () => {
    it("vocabulario v3: SEMANTICS_VERSION y focused/focusable ya estaban", () => {
        // ADR-0149 no bumpó (claves ya existían); ADR-0152 sí: v3.
        expect(SEMANTICS_VERSION).toBe(3);
        expect("focused" in SEMANTIC_PROPS).toBe(true);
        expect("focusable" in SEMANTIC_PROPS).toBe(true);
    });
});
