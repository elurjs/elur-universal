// R1.1/R1.6/R1.7 — modelo de Scope formal, métricas vivas y límite de
// propiedad entre filas y store compartido.
//
// R1.1: árbol app→pantalla→nodo; dispose() recursivo, idempotente;
//       recurso registrado en scope muerto se libera al instante.
// R1.6: handle.metrics() expone contadores de recursos vivos.
// R1.7: destruir una fila no toca signals/effects del store compartido.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

function createBatcher() {
    const ops: DisplayOp[] = [];
    return {
        emit: (op: DisplayOp) => ops.push(op),
        ops,
        clear: () => { ops.length = 0; },
    };
}

function listIR(extraRootText = false): IRDocument {
    return {
        irVersion: IR_VERSION,
        root: {
            id: "root",
            type: "column",
            children: [
                ...(extraRootText ? [{
                    id: "sharedText",
                    type: "text" as const,
                    text: { binding: { kind: "signal" as const, signal: "shared" }, initial: "" },
                }] : []),
                {
                    id: "itemList",
                    type: "column",
                    list: {
                        items: { kind: "signal" as const, signal: "items" },
                        keyFn: "itemKey",
                        renderItem: {
                            type: "row",
                            children: [
                                {
                                    type: "text",
                                    text: { binding: { kind: "signal" as const, signal: "shared" }, initial: "" },
                                },
                            ],
                        },
                    },
                },
            ],
        },
        handlers: {},
    };
}

const itemKey = (item: { id: string }) => item.id;

describe("R1.1 — Scope: dispose recursivo e idempotente", () => {
    it("destroyNode dos veces sobre el mismo id no emite ni falla dos veces", () => {
        const items = signal([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
        const batcher = createBatcher();
        createReconciler({
            ir: listIR(),
            signals: { items, shared: signal("s") },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        items.value = [{ id: "a", label: "A" }];      // destruye fila b
        const deletes1 = batcher.ops.filter((o) => o.op === "delete-node").length;
        batcher.clear();
        items.value = [];                              // destruye fila a
        const deletes2 = batcher.ops.filter((o) => o.op === "delete-node").length;
        expect(deletes1).toBe(2);                      // row + text de b
        expect(deletes2).toBe(2);                      // row + text de a
    });

    it("dispose() del handle es idempotente", () => {
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: listIR(),
            signals: { items: signal([{ id: "a", label: "A" }]), shared: signal("s") },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        rec.dispose();
        expect(() => rec.dispose()).not.toThrow();
        expect(rec.metrics().nodes).toBe(0);
        expect(rec.metrics().effects).toBe(0);
    });
});

describe("R1.6 — métricas de recursos vivos", () => {
    it("nodes/effects/idMapEntries reflejan el churn acotado", () => {
        const items = signal([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: listIR(),
            signals: { items, shared: signal("s") },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        const base = rec.metrics();
        // root + itemList + 2×(row+text) = 6 nodos
        expect(base.nodes).toBe(6);
        // un effect de texto por fila (shared) + effect del diff de lista
        expect(base.effects).toBe(3);
        expect(base.lists).toBe(1);

        // churn: 1000 ciclos remove/reinsert (aceptación R1) — los
        // contadores vuelven al baseline, no crecen con el historial.
        for (let i = 0; i < 1000; i++) {
            items.value = [{ id: "a", label: "A" }];
            items.value = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
        }
        const after = rec.metrics();
        expect(after.nodes).toBe(base.nodes);
        expect(after.effects).toBe(base.effects);
        expect(after.idMapEntries).toBe(base.idMapEntries);
        rec.dispose();
    });
});

describe("R1.7 — límite de propiedad: fila vs store compartido", () => {
    it("destruir una fila no mata el effect del texto raíz sobre el mismo signal", () => {
        const shared = signal("v0");
        const items = signal([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: listIR(true),   // root además tiene texto ligado a `shared`
            signals: { items, shared },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        // Destruir la fila "b" — su effect sobre `shared` muere con ella
        items.value = [{ id: "a", label: "A" }];
        const deleted = new Set(
            batcher.ops.filter((o) => o.op === "delete-node").map((o) => o.id),
        );
        expect(deleted.size).toBe(2);
        batcher.clear();

        // El signal compartido sigue vivo: root text + fila a actualizan,
        // y ninguna op apunta a los ids destruidos.
        shared.value = "v1";
        const updates = batcher.ops.filter((o) => o.op === "update-text");
        expect(updates.length).toBe(2);               // rootText + row a
        for (const u of updates) expect(deleted.has(u.id!)).toBe(false);
        rec.dispose();
    });
});

describe("R1.2/R1.5 — pool LRU de filas removidas (ADR-0031)", () => {
    function poolIR(poolSize: number): IRDocument {
        const doc = listIR();
        const listNode = doc.root.children!.find((c) => c.list)!;
        // El pool verifica refresh de campos: la fila muestra `label`.
        listNode.list = {
            ...listNode.list!,
            poolSize,
            renderItem: {
                type: "row",
                children: [{
                    type: "text",
                    text: { binding: { kind: "signal" as const, signal: "label" }, initial: "" },
                }],
            },
        };
        return doc;
    }

    it("key reaparece → re-attach de la instancia (sin create-node ni delete)", () => {
        const items = signal([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: poolIR(4),
            signals: { items, shared: signal("s") },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        items.value = [{ id: "a", label: "A" }];   // b → pool (detach, no destroy)
        expect(batcher.ops.filter((o) => o.op === "remove-child")).toHaveLength(1);
        expect(batcher.ops.filter((o) => o.op === "delete-node")).toHaveLength(0);
        expect(rec.metrics().nodes).toBe(6);       // la fila aparcada sigue viva

        batcher.clear();
        items.value = [{ id: "a", label: "A" }, { id: "b", label: "B*" }];
        const creates = batcher.ops.filter((o) => o.op === "create-node");
        const inserts = batcher.ops.filter((o) => o.op === "insert-child");
        expect(creates).toHaveLength(0);           // re-attach, no create
        expect(inserts).toHaveLength(1);
        // refresh: el texto de la fila reaparecida lleva el dato nuevo
        const texts = batcher.ops.filter((o) => o.op === "update-text");
        expect(texts.some((o) => o.value === "B*")).toBe(true);
        rec.dispose();
    });

    it("pool desbordado → la menos reciente se destruye (acotado)", () => {
        const items = signal([{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: poolIR(1),                          // pool de 1
            signals: { items, shared: signal("s") },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        // Salen b y c — pool=1: c queda aparcada, b se destruye al desbordar
        items.value = [{ id: "a", label: "A" }];
        const deletes = batcher.ops.filter((o) => o.op === "delete-node");
        expect(deletes.length).toBe(2);            // row+text de la expulsada (b)
        expect(rec.metrics().nodes).toBe(6);       // root+list+a(row+text)+c(row+text)
        rec.dispose();
    });
});
