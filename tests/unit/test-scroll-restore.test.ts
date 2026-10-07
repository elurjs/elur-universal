// @vitest-environment jsdom
// ADR-0148 — restauración de scroll tras remount (muerte de proceso).
// Contrato: NavStackSnapshot.stack[i].scroll = {idDeAutoría → y lógica}
// (aditivo, STATE_SNAPSHOT_VERSION sigue 1); los scrolleables con `id`
// auto-cablean un tracker `__elur_sct` que persiste la posición viva en
// RouteEntry.scrollPositions, y al remontar reciben `scrollTop` por
// update-props (web: rAF-retry; android: scrollTo/posición+offset).
import { describe, it, expect, vi, afterEach } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { PROPS_CAPABILITY } from "../../src/ir/schema";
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
    {
        path: "/feed",
        component: async () => ({ default: () => ui`<text>f</text>` }),
    },
]);

describe("ADR-0148 — snapshot", () => {
    it("serializa scroll por entry y lo congela (copia)", async () => {
        const router = createRouter({ routes });
        await router.push("/feed");
        const top = router.stack.value[router.stack.value.length - 1];
        top.scrollPositions = { feed: 420, rail: 30 };
        const snap = snapshotNavStack(router);
        expect(snap.stack[0].scroll).toEqual({ feed: 420, rail: 30 });
        // copia congelada: escribir el mapa vivo no muta el snapshot
        top.scrollPositions.feed = 0;
        expect(snap.stack[0].scroll).toEqual({ feed: 420, rail: 30 });
    });

    it("omite scroll cuando el entry no tiene posiciones", async () => {
        const router = createRouter({ routes });
        await router.push("/");
        const snap = snapshotNavStack(router);
        expect("scroll" in snap.stack[0]).toBe(false);
    });

    it("restoreNavStack siembra el mapa vivo del entry", async () => {
        const router = createRouter({ routes });
        await restoreNavStack(router, {
            stack: [{ url: "/feed", scroll: { feed: 512 } }],
        });
        const top = router.stack.value[router.stack.value.length - 1];
        expect(top.scrollPositions).toEqual({ feed: 512 });
    });
});

describe("ADR-0148 — reconciler", () => {
    const collect = (positions: Record<string, number>, doc: Parameters<typeof createReconciler>[0]["ir"], signals: Parameters<typeof createReconciler>[0]["signals"]) => {
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {};
        createReconciler({
            ir: doc, signals, emit: (op) => ops.push(op), handlers,
            scrollPositions: positions,
        });
        return { ops, handlers };
    };

    it("scroll-view con id restaura scrollTop y cablea el tracker", () => {
        const { document: doc, signals } = ui`
            <scroll-view id="feed"><text>fila</text></scroll-view>`;
        const positions: Record<string, number> = { feed: 240 };
        const { ops, handlers } = collect(positions, doc, signals);
        const svOps = ops.filter((o) => "id" in o);
        const attach = svOps.find(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "scroll");
        expect(attach).toBeDefined();
        const hname = (attach as { handler: string }).handler;
        expect(hname).toMatch(/^__elur_sct:/);
        expect(typeof handlers[hname]).toBe("function");
        const upd = svOps.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> } | undefined;
        expect(upd?.changedProps.scrollTop).toBe(240);
        // la clave se consume — un recreate posterior no restaura otra vez
        expect(positions.feed).toBeUndefined();
    });

    it("el tracker persiste la posición viva y reenvía al handler de la app", () => {
        const appScroll = vi.fn();
        const res = ui`
            <scroll-view id="feed" @scroll=${appScroll}><text>x</text></scroll-view>`;
        const positions: Record<string, number> = {};
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {
            ...res.handlers,
        };
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers,
            scrollPositions: positions,
        });
        const scrollAttaches = ops.filter(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "scroll");
        // un solo attach — el tracker posee el slot y reenvía a la app
        expect(scrollAttaches).toHaveLength(1);
        const hname = (scrollAttaches[0] as { handler: string }).handler;
        handlers[hname]({ data: { y: 96, vh: 600 } });
        expect(positions.feed).toBe(96);
        expect(appScroll).toHaveBeenCalledWith({ data: { y: 96, vh: 600 } });
    });

    it("scroll-view anónimo no se trackea", () => {
        const { document: doc, signals } = ui`
            <scroll-view><text>x</text></scroll-view>`;
        const { ops } = collect({}, doc, signals);
        const attach = ops.find(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "scroll");
        expect(attach).toBeUndefined();
    });

    it("lista virtual js-mode suscribe su feed al bucket del tracker", () => {
        const items = signal([{ id: 1 }, { id: 2 }, { id: 3 }]);
        const res = ui`
            <scroll-view id="feed">${repeat({
            items, key: (t) => String(t.id),
            render: (t) => ui`<text>${t.id}</text>`,
            virtual: { rowHeight: 40 },
        })}</scroll-view>`;
        const positions: Record<string, number> = {};
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {
            ...res.handlers,
        };
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers, scrollPositions: positions,
            factories: res.factories,
        });
        const scrollAttaches = ops.filter(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "scroll");
        // un solo attach: el del tracker — __elur_vscroll no se emite
        expect(scrollAttaches).toHaveLength(1);
        expect((scrollAttaches[0] as { handler: string }).handler)
            .toMatch(/^__elur_sct:/);
        // el scroll alimenta la ventana virtual vía bucket
        const hname = (scrollAttaches[0] as { handler: string }).handler;
        handlers[hname]({ data: { y: 200, vh: 800 } });
        expect(positions.feed).toBe(200);
    });

    it("lista host-materializada con id recibe tracker + scrollTop", () => {
        const items = signal([{ id: 1 }, { id: 2 }]);
        const res = ui`
            <column>${repeat({
            id: "inbox",
            items, key: (t) => String(t.id),
            template: (row) =>
                ui`<text>${row.id}</text>`,
            virtual: { rowHeight: 44 },
            materialization: "host",
        })}</column>`;
        const positions: Record<string, number> = { inbox: 176 };
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers: { ...res.handlers },
            scrollPositions: positions, nativeList: true,
        });
        const upd = ops.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> } | undefined;
        expect(upd?.changedProps.scrollTop).toBe(176);
        const attach = ops.find(
            (o) => o.op === "attach-event" &&
                (o as { event?: string }).event === "scroll");
        expect((attach as { handler: string }).handler)
            .toMatch(/^__elur_sct:/);
    });
});

describe("ADR-0148 — backend web (jsdom)", () => {
    it("aplica scrollTop sobre el elemento del scroll-view", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "shell" });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "create-node", id: 2, type: "scroll-view" });
        applier.emit({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
        applier.emit({
            op: "update-props", id: 2, changedProps: { scrollTop: 333 },
        });
        applier.flush();
        const el = container.querySelector(
            "[data-elur-scroll]") as HTMLElement;
        expect(el.scrollTop).toBe(333);
        applier.destroy();
    });
});

describe("ADR-0148 — contrato", () => {
    it("scrollTop declarada exact/exact en PROPS_CAPABILITY", () => {
        const cap = (PROPS_CAPABILITY as Record<string, { web?: string; android?: string }>)
            .scrollTop;
        expect(cap).toBeDefined();
        expect(cap.web).toBe("exact");
        expect(cap.android).toBe("exact");
    });
});
