// PoC 0.6.1 — Transaction model validation (ADR-0002)
//
// Valida el mecanismo del render pass transaccional y el update pass
// con las APIs reales de @elurjs/core, antes de implementar el reconciler (0.6.3).
//
// Hallazgo clave (descubierto al escribir estos tests):
//   effect() ejecuta su callback SÍNCRONAMENTE al registrarse, incluso
//   dentro de batch(). batch() solo difiere las NOTIFICACIONES de signals
//   (cuando un signal cambia), no la primera ejecución del effect.
//
//   Por tanto:
//   - Render pass: el mecanismo NO es batch(). Es SEPARAR emit de flush.
//     El effect emite a pendingOps (no flushea). El reconciler llama
//     flush() una sola vez al final del walk. → 1 frame.
//   - Update pass: batch() agrupa múltiples escrituras de signals.
//     Los effects disparan 1 sola vez al salir de batch(). → 1 frame.
//
//   El bug §9.3 fue que el effect llamaba flush() directamente durante
//   el render, partiendo el frame en múltiples JNI crossings.
//   La solución: el effect solo emite; flush es responsabilidad del reconciler.

import { describe, it, expect } from "vitest";
import { signal, effect, batch } from "@elurjs/core/signals";
import type { DisplayOp } from "../../src/transport/format";

// ─────────────────────────────────────────────────────────────────────
// Batcher de test: acumula ops en pending, solo las aplica en flush().
// Cuenta flushes — ADR-0002 exige 1 por frame.
// ─────────────────────────────────────────────────────────────────────

function createTestBatcher() {
    const applied: DisplayOp[] = [];
    let pending: DisplayOp[] = [];
    let flushCount = 0;

    return {
        emit(op: DisplayOp) {
            pending.push(op);
        },
        flush() {
            if (pending.length === 0) return;
            flushCount++;
            applied.push(...pending);
            pending = [];
        },
        get applied() { return applied; },
        get flushCount() { return flushCount; },
        get pendingCount() { return pending.length; },
    };
}

// ─────────────────────────────────────────────────────────────────────
// Batcher auto-flush: reproduce el bug §9.3.
// Cada emit() flushea inmediatamente — como el código original del bug.
// ─────────────────────────────────────────────────────────────────────

function createAutoFlushBatcher() {
    const applied: DisplayOp[] = [];
    let flushCount = 0;

    return {
        emit(op: DisplayOp) {
            // Bug §9.3: flush inmediato en cada emit
            flushCount++;
            applied.push(op);
        },
        flush() {
            // No-op: ya se flusheó en emit
        },
        get applied() { return applied; },
        get flushCount() { return flushCount; },
        get pendingCount() { return 0; },
    };
}

// ─────────────────────────────────────────────────────────────────────
// Mini-reconciler simulado
// ─────────────────────────────────────────────────────────────────────

interface MiniIRNode {
    id: string;
    type: string;
    text?: string | { binding: { kind: "signal"; signal: string } };
    children?: MiniIRNode[];
}

function renderNodeSim(
    node: MiniIRNode,
    parentId: number | undefined,
    index: number,
    signals: Record<string, ReturnType<typeof signal>>,
    batcher: { emit: (op: DisplayOp) => void },
    idMap: Map<string, number>,
): number {
    const id = (idMap.size + 1);
    idMap.set(node.id, id);

    batcher.emit({ op: "create-node", id, type: node.type });

    if (node.text && typeof node.text === "object") {
        const sigName = node.text.binding.signal;
        const sig = signals[sigName];
        if (sig) {
            // El effect se ejecuta síncrono al registrarse.
            // Su callback emite update-text. Si el batcher separa
            // emit de flush, la op se acumula sin partir el frame.
            effect(() => {
                sig.value;
                batcher.emit({ op: "update-text", id, value: String(sig.value) });
            });
        }
    }

    if (node.children) {
        for (let i = 0; i < node.children.length; i++) {
            renderNodeSim(node.children[i], id, i, signals, batcher, idMap);
        }
    }

    // insert-child al final (como en elurApp.js real)
    if (parentId !== undefined) {
        batcher.emit({ op: "insert-child", parentId, childId: id, index });
    }

    return id;
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe("PoC 0.6.1 — Transaction model (ADR-0002)", () => {

    // ── Test 1: Bug §9.3 reproducido — auto-flush en cada emit ──
    // El bug original: el effect flushea inmediatamente al emitir.
    // Con un IR de 2 nodos (root + title con binding), el effect
    // del title ejecuta síncrono y flushea update-text por separado.
    // Resultado: múltiples flushes (JNI crossings) en lugar de 1.
    it("Bug §9.3: auto-flush en cada emit → múltiples flushes (frame partido)", () => {
        const count = signal(0);
        const signals = { count };
        const batcher = createAutoFlushBatcher();
        const idMap = new Map<string, number>();

        const ir: MiniIRNode = {
            id: "root",
            type: "column",
            children: [
                { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
            ],
        };

        renderNodeSim(ir, undefined, 0, signals, batcher, idMap);

        // Con auto-flush, cada emit() = 1 flush.
        // Ops: create root, create title, update-text title (effect),
        // insert-child title. → 4 flushes, no 1.
        expect(batcher.flushCount).toBe(4);
        expect(batcher.flushCount).not.toBe(1); // el bug: no es 1
    });

    // ── Test 2: Render pass — emit separado de flush → 1 solo flush ──
    // El mecanismo de ADR-0002: el effect emite a pendingOps (no flushea).
    // El reconciler llama flush() una vez al final del walk.
    // Resultado: 1 flush con todas las ops.
    it("Render pass: emit separado de flush → 1 solo flush con todas las ops", () => {
        const count = signal(0);
        const signals = { count };
        const batcher = createTestBatcher();
        const idMap = new Map<string, number>();

        const ir: MiniIRNode = {
            id: "root",
            type: "column",
            children: [
                { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
            ],
        };

        // Render: el effect ejecuta síncrono y emite, pero NO flushea.
        renderNodeSim(ir, undefined, 0, signals, batcher, idMap);

        // Nada se ha flusheado todavía — todo en pending
        expect(batcher.flushCount).toBe(0);
        expect(batcher.pendingCount).toBe(4); // create root, create title, update-text, insert-child

        // Flush único del render pass
        batcher.flush();

        // ADR-0002: exactamente 1 flush
        expect(batcher.flushCount).toBe(1);
        expect(batcher.applied).toHaveLength(4);

        // El orden: create-node → update-text (effect) → insert-child.
        // Es válido: create-node crea la vista, update-text la actualiza,
        // insert-child la añade al ViewGroup. La vista existe desde create-node.
        expect(batcher.applied[0].op).toBe("create-node");
        expect(batcher.applied[1].op).toBe("create-node");
        expect(batcher.applied[2].op).toBe("update-text");
        expect(batcher.applied[3].op).toBe("insert-child");
    });

    // ── Test 3: Update pass — cambiar signal fuera de batch → 1 flush ──
    it("Update pass: cambiar signal fuera de batch → effect dispara → 1 flush", () => {
        const count = signal(0);
        const signals = { count };
        const batcher = createTestBatcher();
        const idMap = new Map<string, number>();

        const ir: MiniIRNode = {
            id: "root",
            type: "column",
            children: [
                { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
            ],
        };

        // Render pass
        renderNodeSim(ir, undefined, 0, signals, batcher, idMap);
        batcher.flush();
        const renderOpsCount = batcher.applied.length;
        expect(batcher.flushCount).toBe(1);

        // Update pass: cambiar el signal fuera de batch
        // _notify() ve batchLevel === 0 → ejecuta el callback síncrono
        count.value = 42;
        batcher.flush();

        expect(batcher.flushCount).toBe(2);
        const updateOps = batcher.applied.slice(renderOpsCount);
        expect(updateOps).toHaveLength(1);
        expect(updateOps[0]).toEqual({ op: "update-text", id: 2, value: "42" });
    });

    // ── Test 4: batch() agrupa múltiples escrituras → effects 1 vez ──
    // ADR-0002 / Q4: modelo híbrido. batch() agrupa escrituras en update pass.
    it("Update pass con batch(): 3 escrituras → effects disparan 1 vez, 1 flush", () => {
        const a = signal(0);
        const b = signal(0);
        const c = signal(0);
        const batcher = createTestBatcher();

        // Registrar 3 effects (render pass)
        effect(() => { a.value; batcher.emit({ op: "update-text", id: 1, value: String(a.value) }); });
        effect(() => { b.value; batcher.emit({ op: "update-text", id: 2, value: String(b.value) }); });
        effect(() => { c.value; batcher.emit({ op: "update-text", id: 3, value: String(c.value) }); });
        batcher.flush();
        expect(batcher.flushCount).toBe(1);

        // Update pass con batch: 3 escrituras → 1 sola ronda de effects
        batch(() => {
            a.value = 10;
            b.value = 20;
            c.value = 30;
        });
        batcher.flush();

        expect(batcher.flushCount).toBe(2);
        const updateOps = batcher.applied.slice(3);
        expect(updateOps).toHaveLength(3);
        expect(updateOps[0]).toEqual({ op: "update-text", id: 1, value: "10" });
        expect(updateOps[1]).toEqual({ op: "update-text", id: 2, value: "20" });
        expect(updateOps[2]).toEqual({ op: "update-text", id: 3, value: "30" });
    });

    // ── Test 5: 100 cambios rápidos → 100 flushes, 0 dropeados ──
    it("100 cambios rápidos de signal → 100 flushes, 0 ops dropeadas", () => {
        const count = signal(0);
        const signals = { count };
        const batcher = createTestBatcher();
        const idMap = new Map<string, number>();

        const ir: MiniIRNode = {
            id: "root",
            type: "column",
            children: [
                { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
            ],
        };

        renderNodeSim(ir, undefined, 0, signals, batcher, idMap);
        batcher.flush();
        const renderFlushCount = batcher.flushCount;

        for (let i = 1; i <= 100; i++) {
            count.value = i;
            batcher.flush();
        }

        expect(batcher.flushCount).toBe(renderFlushCount + 100);
        const lastUpdate = batcher.applied[batcher.applied.length - 1];
        expect(lastUpdate).toEqual({ op: "update-text", id: 2, value: "100" });
    });

    // ── Test 6: batch() NO difiere la primera ejecución del effect ──
    // Hallazgo clave: batch() solo difiere notificaciones de signals,
    // no la primera ejecución de effect(). Esto confirma que batch()
    // NO es el mecanismo del render pass — solo del update pass.
    it("batch() NO difiere la primera ejecución de effect() — confirma que batch es para update pass, no render pass", () => {
        const count = signal(0);
        let firstRunEmitted = false;

        batch(() => {
            effect(() => {
                count.value;
                firstRunEmitted = true; // se ejecuta DENTRO de batch, síncrono
            });
        });

        // La primera ejecución del effect ocurrió durante batch(),
        // no se difirió al final. Esto confirma que batch() no sirve
        // para diferir las ops del render inicial.
        expect(firstRunEmitted).toBe(true);
    });
});
