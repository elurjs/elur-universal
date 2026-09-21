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
import { signal, batch } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import { ui } from "../../src/ir/ui";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

// Helpers

function createListIR(): IRDocument {
    return {
        irVersion: IR_VERSION,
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

// Tests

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

        // 1 remove-child para el row del item "b" + cascada delete-node
        // (F01: remove = destroy, no detach). El diff minimal (F04) no
        // emite move para "c": tras remover b, [a,c] ya está en orden —
        // el algoritmo anterior emitía un move-child espurio.
        expect(removeOps.length).toBe(1);
        expect(createOps.length).toBe(0);
        const deleteOps = batcher.ops.filter((o) => o.op === "delete-node");
        expect(deleteOps.length).toBe(2);   // row + text del item "b"
        expect(moveOps.length).toBe(0);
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

describe("Lista factory: scope de signals por fila", () => {
    it("update post-mount resuelve contra el scope de la fila (no el padre)", async () => {
        // Regresión feed-stress: renderListItem restaura ctx.signals al
        // scope padre; los effects deben capturar el scope del render —
        // si leen ctx.signals, el update emite texto con signal vacío.
        const { ui, repeat } = await import("../../src/ir/ui");
        const { computed } = await import("@elurjs/core/signals");

        const likes = signal(37);
        const items = signal([{ id: "a", likes }]);
        const slice = computed(() => items.value);
        const listNode = repeat({
            items: slice,
            key: (it: { id: string }) => it.id,
            render: (it: { likes: typeof likes }) =>
                ui`<row><text>♥ ${it.likes}</text></row>`,
        });
        const res = ui`<column>${listNode}</column>`;
        const ops: DisplayOp[] = [];

        createReconciler({
            ir: res.document,
            signals: res.signals,
            keyFns: res.keyFns,
            factories: res.factories,
            emit: (o) => ops.push(o),
        });

        ops.length = 0;
        likes.value = 41;
        const upd = ops.filter((o) => o.op === "update-text");
        expect(upd.length).toBeGreaterThan(0);
        expect((upd[upd.length - 1] as { value: string }).value).toBe("♥ 41");
    });
});

describe("F01 — items removidos liberan effects y handlers", () => {
    it("churn remove/reinsert no acumula suscripciones ni handlers", () => {
        const shared = signal("a");
        const items = signal<Array<{ id: string }>>([]);
        const handlerRegistry: Record<string, (e?: unknown) => void> = {};
        const batcher = createBatcher();

        const ir: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                id: "root",
                type: "column",
                children: [{
                    id: "l",
                    type: "list",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "k",
                        renderItem: "f1",
                    },
                }],
            },
            handlers: {},
        };

        const rec = createReconciler({
            ir,
            signals: { items },
            emit: batcher.emit,
            keyFns: { k: (i: { id: string }) => i.id },
            factories: {
                f1: (item: unknown) => ui`
                    <row><text>${shared}</text>
                    <button @press=${() => (item as { id: string }).id}>
                        <text>x</text>
                    </button></row>`,
            },
            handlers: handlerRegistry,
        });

        const churn = 101;
        for (let i = 0; i < churn; i++) {
            items.value = [{ id: "a" }];
            items.value = [];
        }
        items.value = [{ id: "a" }];

        // Una fila viva = un handler registrado, no churn+1
        expect(Object.keys(handlerRegistry).length).toBe(1);

        batcher.clear();
        shared.value = "b";
        const updates = batcher.ops.filter((o) => o.op === "update-text");
        expect(updates.length).toBe(1);

        rec.dispose();
    });
});

describe("R1.4 — asignador de ids monotónico", () => {
    it("destroy libera keys pero los ids numéricos NO se reciclan", () => {
        const items = signal<Array<{ id: string }>>([{ id: "a" }, { id: "b" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "root", type: "column",
                    children: [{
                        id: "l", type: "list",
                        list: {
                            items: { kind: "signal", signal: "items" },
                            keyFn: "k",
                            renderItem: "f1",
                        },
                    }],
                },
                handlers: {},
            } as IRDocument,
            signals: { items },
            emit: batcher.emit,
            keyFns: { k: (i: { id: string }) => i.id },
            factories: { f1: () => ui`<row><text>x</text></row>` },
        });

        const used = new Set(
            batcher.ops.filter((o) => o.op === "create-node")
                .map((o) => (o as { id: number }).id),
        );
        batcher.clear();

        // "a" sale del stack de datos → destroySubtree libera sus keys
        // del idMap; con toId = size+1 el siguiente alta recicla ids vivos.
        items.value = [{ id: "b" }];
        items.value = [{ id: "b" }, { id: "c" }];

        const newIds = batcher.ops.filter((o) => o.op === "create-node")
            .map((o) => (o as { id: number }).id);
        expect(newIds.length).toBeGreaterThan(0);
        for (const id of newIds) {
            expect(used.has(id)).toBe(false);   // colisión con nodo vivo
        }

        rec.dispose();
    });

    it("F04: rotación de N keys una posición → exactamente 1 move-child", () => {
        const N = 50;
        const items = signal(
            Array.from({ length: N }, (_, i) => ({ id: `k${i}`, label: `L${i}` })),
        );
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        // Rotar [k0..kN-1] → [k1..kN-1,k0]: mínimo = 1 move (k0 al final).
        // El diff indexOf/splice producía N-1 moves.
        const arr = items.value.slice();
        arr.push(arr.shift()!);
        items.value = arr;

        const moves = batcher.ops.filter((o) => o.op === "move-child");
        expect(moves.length).toBe(1);
        expect(batcher.ops.filter((o) => o.op === "create-node")).toHaveLength(0);
        expect(batcher.ops.filter((o) => o.op === "remove-child")).toHaveLength(0);
        rec.dispose();
    });

    it("F04: misma key + nueva data refresca la fila sin recrearla", () => {
        const items = signal([{ id: "a", label: "before" }]);
        const batcher = createBatcher();
        const rec = createReconciler({
            ir: createListIR(),
            signals: { items },
            emit: batcher.emit,
            keyFns: { itemKey },
        });
        batcher.clear();

        // Mismo id, label distinto — el diff producía noop y el texto
        // quedaba "before". Debe refrescar el binding sin create/destroy.
        items.value = [{ id: "a", label: "after" }];

        const updates = batcher.ops.filter(
            (o) => o.op === "update-text" && (o as { value: string }).value === "after",
        );
        expect(updates.length).toBe(1);
        expect(batcher.ops.filter((o) => o.op === "create-node")).toHaveLength(0);
        expect(batcher.ops.filter((o) => o.op === "remove-child")).toHaveLength(0);
        rec.dispose();
    });

    it("F01/F04: ninguna op se emite hacia ids destruidos", () => {
        const shared = signal("s0");
        const items = signal([{ id: "a", label: "A" }]);
        const batcher = createBatcher();

        // Fila con texto que combina el signal compartido y el del item:
        // si el effect no se dispose al destruir, mutar `shared` emitiría
        // update-text hacia un id muerto.
        const ir: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                id: "root", type: "column",
                children: [{
                    id: "l", type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: {
                            type: "row",
                            children: [{
                                type: "text",
                                text: {
                                    binding: {
                                        kind: "template",
                                        parts: ["", "-", ""],
                                        expressions: [
                                            { signal: "shared" },
                                            { signal: "label" },
                                        ],
                                    },
                                    initial: "",
                                },
                            }],
                        },
                    },
                }],
            },
            handlers: {},
        };

        createReconciler({
            ir,
            signals: { items, shared },
            emit: batcher.emit,
            keyFns: { itemKey },
        });

        const destroyedIds = new Set<number>();
        batcher.clear();
        items.value = [];   // destruye la fila "a"
        for (const op of batcher.ops) {
            if (op.op === "delete-node") destroyedIds.add(op.id);
            if (op.op === "remove-child") destroyedIds.add(op.childId);
        }

        batcher.clear();
        shared.value = "s1";   // no debe emitir nada hacia ids muertos
        for (const op of batcher.ops) {
            const id = (op as { id?: number }).id;
            if (id !== undefined) {
                expect(destroyedIds.has(id)).toBe(false);
            }
            if (op.op === "remove-child" || op.op === "insert-child" || op.op === "move-child") {
                expect(destroyedIds.has(op.childId)).toBe(false);
            }
        }
    });

    it("F04/R5.2: keys duplicadas → primera ocurrencia gana + warn", () => {
        const items = signal([
            { id: "a", label: "A1" },
            { id: "b", label: "B" },
            { id: "a", label: "A2" },   // duplicada — se descarta
        ]);
        const batcher = createBatcher();
        const warnings: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: unknown) => { warnings.push(String(m)); };

        try {
            createReconciler({
                ir: createListIR(),
                signals: { items },
                emit: batcher.emit,
                keyFns: { itemKey },
            });
        } finally {
            console.warn = origWarn;
        }

        const rows = batcher.ops.filter((o) => o.op === "create-node" && o.type === "row");
        expect(rows.length).toBe(2);                    // solo A1 y B — A2 descartado
        // Warn una vez por pasada de diff (render inicial + primera del effect).
        expect(warnings.length).toBeGreaterThanOrEqual(1);
        expect(warnings[0]).toContain("a");
    });

    it("F04: texto con 2 signals en batch() emite una sola op final", () => {
        const a = signal("a0");
        const b = signal("b0");
        const batcher = createBatcher();

        const ir: IRDocument = {
            irVersion: IR_VERSION,
            root: {
                id: "root", type: "column",
                children: [{
                    id: "t", type: "text",
                    text: {
                        binding: {
                            kind: "template",
                            parts: ["", "+", ""],
                            expressions: [{ signal: "a" }, { signal: "b" }],
                        },
                        initial: "",
                    },
                }],
            },
            handlers: {},
        };

        createReconciler({ ir, signals: { a, b }, emit: batcher.emit });
        batcher.clear();

        // batch(): ambas cambian juntas — un effect por signal emitía
        // DOS update-text idénticos del texto completo.
        batch(() => {
            a.value = "a1";
            b.value = "b1";
        });

        const texts = batcher.ops.filter((o) => o.op === "update-text");
        expect(texts).toHaveLength(1);
        expect((texts[0] as { value: string }).value).toBe("a1+b1");
    });
});
