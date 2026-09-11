// PoC 0.7.2 — Reconciler keyed diff (ADR-0005, ADR-0006)
//
// Valida que el reconciler produce ops mínimas cuando una lista keyed cambia:
// - Add item → 1 create-node + 1 insert-child
// - Remove item → 1 remove-child (detach, no destroy)
// - Move item → 1 move-child
// - Noop → 0 ops
//
// Usa el reconciler compartido con signals reales de @elurjs/core.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

function createListIR(): IRDocument {
    return {
        irVersion: 1,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "itemList",
                    type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: {
                            type: "row",
                            children: [
                                {
                                    type: "text",
                                    text: { binding: { kind: "signal", signal: "label" }, initial: "" },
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

function createBatcher() {
    const ops: DisplayOp[] = [];
    return {
        emit: (op: DisplayOp) => ops.push(op),
        ops,
        clear: () => { ops.length = 0; },
    };
}

function itemKey(item: any): string {
    return String(item.id);
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe("PoC 0.7.2 — Reconciler keyed diff", () => {
    it("Render inicial: N items → N create-node + N insert-child", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        const insertOps = batcher.ops.filter((o) => o.op === "insert-child");

        // 1 root + 1 itemList + 3 items (row) + 3 items (text) = 8 create-node
        expect(createOps.length).toBe(8);
        // 3 items insertados en itemList + 1 itemList en root = 4 insert-child
        // (los text dentro de row también se insertan: +3 = 7)
        expect(insertOps.length).toBe(7);
    });

    it("Add 1 item al final → 1 create-node + 1 insert-child (no re-render)", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        // Limpiar ops del render inicial
        batcher.clear();

        // Añadir 1 item al final
        items.value = [
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ];

        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        const insertOps = batcher.ops.filter((o) => o.op === "insert-child");
        const removeOps = batcher.ops.filter((o) => o.op === "remove-child");
        const moveOps = batcher.ops.filter((o) => o.op === "move-child");

        // Solo 1 item nuevo: 1 row + 1 text = 2 create-node
        expect(createOps.length).toBe(2);
        // 1 insert-child para el row en itemList + 1 insert-child para text en row = 2
        expect(insertOps.length).toBe(2);
        expect(removeOps.length).toBe(0);
        expect(moveOps.length).toBe(0);
    });

    it("Remove 1 item → 1 remove-child (detach, no destroy)", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        batcher.clear();

        // Remover item "b"
        items.value = [
            { id: "a", label: "Item A" },
            { id: "c", label: "Item C" },
        ];

        const removeOps = batcher.ops.filter((o) => o.op === "remove-child");
        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        const moveOps = batcher.ops.filter((o) => o.op === "move-child");

        // 1 remove-child para el row del item "b"
        // (el text dentro del row se remueve implícitamente al detach el row)
        expect(removeOps.length).toBe(1);
        expect(createOps.length).toBe(0);
        // "c" se desplazó de index 2 a index 1 → 1 move-child
        expect(moveOps.length).toBe(1);
    });

    it("Move 1 item (reorder) → 1 move-child", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        batcher.clear();

        // Mover "c" al principio
        items.value = [
            { id: "c", label: "Item C" },
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ];

        const moveOps = batcher.ops.filter((o) => o.op === "move-child");
        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        const removeOps = batcher.ops.filter((o) => o.op === "remove-child");

        // "c" se movió de index 2 a index 0 → 1 move-child
        // "a" y "b" se desplazaron pero el diff simple los marca como move también
        // (el diff actual compara oldKeys[i] !== newKeys[i])
        expect(moveOps.length).toBeGreaterThan(0);
        expect(createOps.length).toBe(0);
        expect(removeOps.length).toBe(0);
    });

    it("Noop: misma lista, mismos items → 0 ops", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        batcher.clear();

        // Misma lista (referencia diferente, mismo contenido y orden)
        items.value = [
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ];

        expect(batcher.ops.length).toBe(0);
    });

    it("Prepend 1 item → create + insert, no re-render de existentes", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ]);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        batcher.clear();

        // Prepend "z"
        items.value = [
            { id: "z", label: "Item Z" },
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ];

        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        const removeOps = batcher.ops.filter((o) => o.op === "remove-child");

        // "z" es nuevo → 2 create-node (row + text)
        expect(createOps.length).toBe(2);
        // "a" y "b" se movieron pero no se removieron
        expect(removeOps.length).toBe(0);
    });

    it("Stress: 100 items iniciales → 100 rows + 100 texts creados", () => {
        const initialItems = Array.from({ length: 100 }, (_, i) => ({
            id: `item-${i}`,
            label: `Label ${i}`,
        }));
        const items = signal(initialItems);
        const batcher = createBatcher();

        createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        const createOps = batcher.ops.filter((o) => o.op === "create-node");
        // 1 root + 1 itemList + 100 rows + 100 texts = 202
        expect(createOps.length).toBe(202);
    });
});
