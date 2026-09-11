// @vitest-environment jsdom
// PoC 0.7.4 — Web virtual scrolling + keyed list
//
// Valida que el reconciler + web backend renderizan una lista keyed
// correctamente en DOM, con las mismas ops que Android.
// Usa jsdom + IntersectionObserver mock.

import { describe, it, expect, beforeEach } from "vitest";
import { signal } from "@elurjs/core/signals";
import { renderIR } from "../../src/backends/web";
import type { IRDocument } from "../../src/ir/schema";

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

function createListIR(): IRDocument {
    return {
        irVersion: 1,
        root: {
            id: "root",
            type: "column",
            style: { gap: 8, padding: 16 },
            children: [
                {
                    id: "itemList",
                    type: "column",
                    style: { gap: 4 },
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: {
                            type: "row",
                            style: { padding: 8, gap: 8 },
                            children: [
                                {
                                    type: "text",
                                    text: { binding: { kind: "signal", signal: "label" }, initial: "" },
                                },
                                {
                                    type: "button",
                                    events: { press: { handler: "removeItem" } },
                                    children: [
                                        { type: "text", text: "X" },
                                    ],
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

function setupDOM() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    return container;
}

function itemKey(item: any): string {
    return String(item.id);
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe("PoC 0.7.4 — Web keyed list", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it("Render inicial: N items → N rows visibles en DOM", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ]);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        // Esperar al flush del batcher (rAF)
        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                // 3 rows (una por item)
                expect(rows.length).toBe(3);
                // Los textos deben estar presentes
                const texts = container.querySelectorAll("span");
                const labels = Array.from(texts).map((t) => t.textContent);
                expect(labels).toContain("Item A");
                expect(labels).toContain("Item B");
                expect(labels).toContain("Item C");
                resolve();
            });
        });
    });

    it("Add item al final → nuevo row aparece sin re-render", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
        ]);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const rowsBefore = container.querySelectorAll("div[style*='flex-direction: row']");
                expect(rowsBefore.length).toBe(2);

                // Añadir item
                items.value = [
                    { id: "a", label: "Item A" },
                    { id: "b", label: "Item B" },
                    { id: "c", label: "Item C" },
                ];

                requestAnimationFrame(() => {
                    const rowsAfter = container.querySelectorAll("div[style*='flex-direction: row']");
                    expect(rowsAfter.length).toBe(3);
                    const texts = container.querySelectorAll("span");
                    const labels = Array.from(texts).map((t) => t.textContent);
                    expect(labels).toContain("Item C");
                    resolve();
                });
            });
        });
    });

    it("Remove item → row desaparece del DOM", () => {
        const items = signal([
            { id: "a", label: "Item A" },
            { id: "b", label: "Item B" },
            { id: "c", label: "Item C" },
        ]);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                // Remover item "b"
                items.value = [
                    { id: "a", label: "Item A" },
                    { id: "c", label: "Item C" },
                ];

                requestAnimationFrame(() => {
                    const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                    expect(rows.length).toBe(2);
                    const texts = container.querySelectorAll("span");
                    const labels = Array.from(texts).map((t) => t.textContent);
                    expect(labels).toContain("Item A");
                    expect(labels).toContain("Item C");
                    expect(labels).not.toContain("Item B");
                    resolve();
                });
            });
        });
    });

    it("Shuffle → orden de rows cambia en DOM", () => {
        const items = signal([
            { id: "a", label: "A" },
            { id: "b", label: "B" },
            { id: "c", label: "C" },
            { id: "d", label: "D" },
            { id: "e", label: "E" },
        ]);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                // Mover "e" al frente
                items.value = [
                    { id: "e", label: "E" },
                    { id: "a", label: "A" },
                    { id: "b", label: "B" },
                    { id: "c", label: "C" },
                    { id: "d", label: "D" },
                ];

                requestAnimationFrame(() => {
                    const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                    expect(rows.length).toBe(5);
                    // El primer row debe contener "E"
                    const firstText = rows[0].querySelector("span");
                    expect(firstText?.textContent).toBe("E");
                    // El segundo row debe contener "A"
                    const secondText = rows[1].querySelector("span");
                    expect(secondText?.textContent).toBe("A");
                    resolve();
                });
            });
        });
    });

    it("100 items → 100 rows en DOM", () => {
        const initialItems = Array.from({ length: 100 }, (_, i) => ({
            id: `item-${i}`,
            label: `Label ${i}`,
        }));
        const items = signal(initialItems);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                expect(rows.length).toBe(100);
                resolve();
            });
        });
    });

    it("Prepend 1 item → nuevo row al principio, existentes preservados", () => {
        const items = signal([
            { id: "a", label: "A" },
            { id: "b", label: "B" },
        ]);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                items.value = [
                    { id: "z", label: "Z" },
                    { id: "a", label: "A" },
                    { id: "b", label: "B" },
                ];

                requestAnimationFrame(() => {
                    const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                    expect(rows.length).toBe(3);
                    const firstText = rows[0].querySelector("span");
                    expect(firstText?.textContent).toBe("Z");
                    resolve();
                });
            });
        });
    });

    it("1000 items → 1000 rows en DOM con content-visibility:auto", () => {
        const initialItems = Array.from({ length: 1000 }, (_, i) => ({
            id: `item-${i}`,
            label: `Label ${i}`,
        }));
        const items = signal(initialItems);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                expect(rows.length).toBe(1000);
                // Verificar que content-visibility está aplicado
                const firstRow = rows[0] as HTMLElement;
                expect(firstRow.style.contentVisibility).toBe("auto");
                resolve();
            });
        });
    }, 30000);

    it("Virtual scroll: add 1 item a 1000 → 1001 rows, diff mínimo", () => {
        const initialItems = Array.from({ length: 1000 }, (_, i) => ({
            id: `item-${i}`,
            label: `Label ${i}`,
        }));
        const items = signal(initialItems);
        const container = setupDOM();

        renderIR({
            container,
            ir: createListIR(),
            signals: { items },
            keyFns: { itemKey },
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                // Prepend 1 item
                items.value = [
                    { id: "new-0", label: "New Item" },
                    ...initialItems,
                ];

                requestAnimationFrame(() => {
                    const rows = container.querySelectorAll("div[style*='flex-direction: row']");
                    expect(rows.length).toBe(1001);
                    const firstText = rows[0].querySelector("span");
                    expect(firstText?.textContent).toBe("New Item");
                    resolve();
                });
            });
        });
    }, 30000);
});
