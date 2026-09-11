// @vitest-environment jsdom
// PoC 0.6.2 — Detach vs destroy semantics (ADR-0002)
//
// Valida el contrato de ADR-0002:
//   remove-child = detach: el nodo y su estado sobreviven; re-insertable.
//   delete-node  = destroy: el nodo y sus recursos se liberan.
//
// Test integracional sobre el backend web real (web.ts + jsdom + reconciler).
// Renderiza un IR, emite ops de detach/reattach/destroy, y verifica
// que el estado se preserva o se libera según el contrato.

import { describe, it, expect } from "vitest";
import { renderIR } from "../../src/backends/web";
import type { IRDocument } from "../../src/ir/schema";

// ─────────────────────────────────────────────────────────────────────
// Helper: crear un IR mínimo con un nodo detachable
// ─────────────────────────────────────────────────────────────────────

function createTestIR(): IRDocument {
    return {
        irVersion: 1,
        root: {
            id: "root",
            type: "column",
            style: { padding: 16, gap: 8 },
            children: [
                {
                    id: "title",
                    type: "text",
                    text: "Contador: 0",
                },
                {
                    id: "extraInfo",
                    type: "text",
                    text: "Info adicional",
                    style: { color: "blue", fontSize: 14 },
                },
                {
                    id: "toggleButton",
                    type: "button",
                    events: { press: { handler: "toggle" } },
                },
            ],
        },
        handlers: {
            toggle: { kind: "js" },
        },
    };
}

// Helper: esperar N frames de rAF (para que el batcher aplique las ops)
function waitForFrames(n: number): Promise<void> {
    return new Promise((resolve) => {
        let count = 0;
        const tick = () => {
            count++;
            if (count >= n) resolve();
            else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe("PoC 0.6.2 — Detach vs destroy (ADR-0002)", () => {
    it("remove-child (detach): el nodo se remueve del DOM pero sigue en elementMap", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: { toggle: () => { } },
        });

        // Esperar a que el batcher aplique las ops del render inicial
        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const rootId = idMap.get("root")!;
        const extraEl = elementMap.get(extraId)!;

        // El nodo está en el DOM
        expect(extraEl).toBeDefined();
        expect(extraEl.isConnected).toBe(true);
        expect(elementMap.has(extraId)).toBe(true);

        // Detach: emitir remove-child
        batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
        await waitForFrames(2);

        // El nodo ya NO está en el DOM
        expect(extraEl.isConnected).toBe(false);
        // Pero SIGUE en elementMap — detach, no destroy
        expect(elementMap.has(extraId)).toBe(true);
        // La referencia al elemento sigue válida
        expect(elementMap.get(extraId)).toBe(extraEl);
    });

    it("detach → re-attach: el nodo preserva texto, estilo y event listeners", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        let toggleCount = 0;
        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: {
                toggle: () => { toggleCount++; },
            },
        });

        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const rootId = idMap.get("root")!;
        const buttonId = idMap.get("toggleButton")!;
        const extraEl = elementMap.get(extraId)!;
        const buttonEl = elementMap.get(buttonId)! as HTMLButtonElement;

        // Estado inicial: capturar texto y estilo antes del detach
        const originalText = extraEl.textContent;
        const originalColor = extraEl.style.color;
        expect(originalText).toBe("Info adicional");

        // Detach el extraInfo
        batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
        await waitForFrames(2);

        expect(extraEl.isConnected).toBe(false);

        // Re-attach el extraInfo en el mismo índice (1)
        batcher.emit({ op: "insert-child", parentId: rootId, childId: extraId, index: 1 });
        await waitForFrames(2);

        // El nodo volvió al DOM
        expect(extraEl.isConnected).toBe(true);

        // Preserva texto
        expect(extraEl.textContent).toBe(originalText);
        // Preserva estilo
        expect(extraEl.style.color).toBe(originalColor);

        // Preserva event listener en el botón (no fue detachado)
        expect(toggleCount).toBe(0);
        buttonEl.click();
        expect(toggleCount).toBe(1);
    });

    it("delete-node (destroy): el nodo se remueve del DOM Y de elementMap", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: { toggle: () => { } },
        });

        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const extraEl = elementMap.get(extraId)!;

        expect(extraEl.isConnected).toBe(true);
        expect(elementMap.has(extraId)).toBe(true);

        // Destroy: emitir delete-node
        batcher.emit({ op: "delete-node", id: extraId });
        await waitForFrames(2);

        // El nodo ya NO está en el DOM
        expect(extraEl.isConnected).toBe(false);
        // Y NO está en elementMap — destroy, no detach
        expect(elementMap.has(extraId)).toBe(false);
    });

    it("detach → detach (idempotente): segundo detach no rompe", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: { toggle: () => { } },
        });

        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const rootId = idMap.get("root")!;

        // Primer detach
        batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
        // Segundo detach (el nodo ya está detachado)
        batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
        await waitForFrames(2);

        // No hay error, el nodo sigue en elementMap (detach, no destroy)
        expect(elementMap.has(extraId)).toBe(true);
    });

    it("detach → re-attach → detach → re-attach: ciclo múltiple preserva estado", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: { toggle: () => { } },
        });

        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const rootId = idMap.get("root")!;
        const extraEl = elementMap.get(extraId)!;
        const originalText = extraEl.textContent;

        // 3 ciclos de detach → re-attach
        for (let i = 0; i < 3; i++) {
            batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
            await waitForFrames(2);
            batcher.emit({ op: "insert-child", parentId: rootId, childId: extraId, index: 1 });
            await waitForFrames(2);
        }

        // Después de 3 ciclos, el texto se preserva
        expect(extraEl.isConnected).toBe(true);
        expect(extraEl.textContent).toBe(originalText);
        expect(elementMap.has(extraId)).toBe(true);
    });

    it("delete-node después de detach: no rompe (el nodo ya estaba fuera del árbol)", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);

        const { elementMap, idMap, batcher } = renderIR({
            container,
            ir: createTestIR(),
            handlers: { toggle: () => { } },
        });

        await waitForFrames(2);

        const extraId = idMap.get("extraInfo")!;
        const rootId = idMap.get("root")!;

        // Detach primero
        batcher.emit({ op: "remove-child", parentId: rootId, childId: extraId });
        // Luego destroy (el nodo está en elementMap pero fuera del DOM)
        batcher.emit({ op: "delete-node", id: extraId });
        await waitForFrames(2);

        // El nodo fue destruido — no está en elementMap
        expect(elementMap.has(extraId)).toBe(false);
    });
});
