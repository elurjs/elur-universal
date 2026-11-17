// Pruebas de @elurjs/core 4.0.5 en @elurjs/universal:
// - createScope / Owner / getCurrentOwner / onCleanup
// - Limpieza automática de effects y onCleanup en filas de repeat() y ScreenHost
// - Computed perezoso en campos de items de lista (peekSignal via untrack)

import { describe, it, expect } from "vitest";
import {
    signal,
    computed,
    effect,
    createScope,
    getCurrentOwner,
    onCleanup,
    ui,
    repeat,
    createReconciler,
    createRouter,
    defineRoutes,
    createScreenHost,
    type DisplayOp,
} from "../../src";

describe("@elurjs/core 4.0.5 — reactividad, scopes y computed perezoso", () => {
    it("createScope y getCurrentOwner agrupan y disponen effects y onCleanup", () => {
        const src = signal(1);
        let runs = 0;
        let cleaned = 0;
        const scope = createScope();

        scope.run(() => {
            expect(getCurrentOwner()).toBe(scope.owner);
            onCleanup(() => { cleaned++; });
            effect(() => {
                src.value;
                runs++;
            });
        });

        expect(runs).toBe(1);
        src.value = 2;
        expect(runs).toBe(2);

        scope.dispose();
        expect(cleaned).toBe(1);
        src.value = 3;
        expect(runs).toBe(2);
    });

    it("repeat() con factory limpia automáticamente effects y onCleanup al eliminar una fila", () => {
        const tick = signal(0);
        const items = signal([{ id: "a", name: "Uno" }, { id: "b", name: "Dos" }]);
        const cleanedKeys: string[] = [];
        let rowEffectRuns = 0;

        const view = ui`
            <column>
                ${repeat({
            items,
            key: (it) => it.id,
            render: (it) => {
                onCleanup(() => cleanedKeys.push(it.id));
                effect(() => {
                    tick.value;
                    rowEffectRuns++;
                });
                return ui`<text>${it.name}</text>`;
            },
        })}
            </column>
        `;

        const ops: DisplayOp[] = [];
        const rec = createReconciler({
            ir: view.document,
            signals: view.signals,
            handlers: view.handlers,
            keyFns: view.keyFns,
            factories: view.factories,
            emit: (op) => ops.push(op),
        });

        expect(rowEffectRuns).toBe(2);
        tick.value = 1;
        expect(rowEffectRuns).toBe(4);

        items.value = [{ id: "a", name: "Uno" }];
        expect(cleanedKeys).toEqual(["b"]);

        tick.value = 2;
        expect(rowEffectRuns).toBe(5);

        rec.dispose();
        expect(cleanedKeys).toEqual(["b", "a"]);
    });

    it("ScreenHost ejecuta la factory bajo un Owner que limpia onCleanup y effects al hacer pop", async () => {
        const pulse = signal(0);
        let detailCleaned = 0;
        let detailRuns = 0;

        const routes = defineRoutes([
            {
                path: "/",
                component: async () => ({
                    default: () => ui`<text>Home</text>`,
                }),
            },
            {
                path: "/detail",
                component: async () => ({
                    default: () => {
                        onCleanup(() => { detailCleaned++; });
                        effect(() => {
                            pulse.value;
                            detailRuns++;
                        });
                        return ui`<text>Detail</text>`;
                    },
                }),
            },
        ]);

        const router = createRouter({ routes });
        const host = createScreenHost({
            router,
            routes,
            emit: () => { },
            handlers: {},
        });

        await router.push("/");
        await router.push("/detail");
        await host.settled();
        expect(detailRuns).toBe(1);

        pulse.value = 1;
        expect(detailRuns).toBe(2);

        await router.back();
        await host.settled();
        expect(detailCleaned).toBe(1);

        pulse.value = 2;
        expect(detailRuns).toBe(2);
        host.dispose();
    });

    it("lista nativa evalúa correctamente Computed perezoso frío en campos de item", () => {
        const base = signal(10);
        const derived = computed(() => base.value * 2);
        const items = signal([{ id: "k1", label: derived }]);

        const ops: DisplayOp[] = [];
        const rec = createReconciler({
            ir: {
                irVersion: 10,
                root: {
                    type: "list",
                    id: "l1",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "kf",
                        materialization: "host",
                        renderItem: {
                            type: "text",
                            text: { binding: { kind: "signal", signal: "label" }, initial: "" },
                        },
                    },
                },
            },
            signals: { items },
            keyFns: { kf: (x: { id: string }) => x.id },
            nativeList: true,
            emit: (op) => ops.push(op),
        });

        const setOp = ops.find((o) => o.op === "set-list-items") as
            | { op: "set-list-items"; items: Array<{ key: string; fields: Record<string, unknown> }> }
            | undefined;
        expect(setOp).toBeDefined();
        expect(setOp!.items[0].fields.label).toBe(20);

        base.value = 15;
        const updateOp = ops.find((o) => o.op === "list-update") as
            | { op: "list-update"; key: string; fields: Record<string, unknown> }
            | undefined;
        expect(updateOp).toBeDefined();
        expect(updateOp!.fields.label).toBe(30);
        rec.dispose();
    });
});
