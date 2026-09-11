// @vitest-environment jsdom
// Swipe-back interactivo (ADR-0013): edge-drag conduce ambas pantallas,
// commit por progreso/flick → router.back(none); cancel → re-detach.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createWebApplier, attachSwipeBack } from "../../src/backends/web";
import type { DisplayOp } from "../../src/transport/format";

function mountShellTwoScreens() {
    const container = document.createElement("div");
    const applier = createWebApplier(container, {});
    for (const op of [
        { op: "create-node", id: 1, type: "shell" },
        { op: "insert-child", parentId: 0, childId: 1, index: 0 },
        { op: "create-node", id: 2, type: "column" },
        { op: "insert-child", parentId: 1, childId: 2, index: 0 },
        { op: "create-node", id: 3, type: "column" },
        { op: "insert-child", parentId: 1, childId: 3, index: 1 },
    ] as DisplayOp[]) applier.emit(op);
    applier.flush();
    const shell = applier.elementMap.get(1)!;
    // jsdom no hace layout — viewport falso de 300px
    Object.defineProperty(shell, "clientWidth", { value: 300, configurable: true });
    return { container, applier, shell };
}

function fire(el: HTMLElement, type: string, clientX: number) {
    const e = new Event(type, { bubbles: true });
    (e as any).clientX = clientX;
    (e as any).pointerId = 1;
    el.dispatchEvent(e);
}

function stubWAAPI() {
    const anims: any[] = [];
    (HTMLElement.prototype as any).animate = vi.fn(() => {
        const a = { finished: Promise.resolve(), cancel: vi.fn() };
        anims.push(a);
        return a;
    });
    return anims;
}

describe("swipe-back interactivo (ADR-0013)", () => {
    beforeEach(() => { delete (HTMLElement.prototype as any).animate; });

    it("pointerdown en el borde → begin() monta la previa a -30%", () => {
        const { shell, applier } = mountShellTwoScreens();
        const prev = applier.elementMap.get(2)!;
        const hooks = {
            begin: vi.fn(() => ({ prevId: 2, topId: 3 })),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 10);
        expect(hooks.begin).toHaveBeenCalledTimes(1);
        expect(prev.style.transform).toBe("translateX(-30%)");
    });

    it("pointerdown fuera del borde → gesto ignorado", () => {
        const { shell, applier } = mountShellTwoScreens();
        const hooks = {
            begin: vi.fn(() => ({ prevId: 2, topId: 3 })),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 200);
        expect(hooks.begin).not.toHaveBeenCalled();
    });

    it("begin() null (stack raíz) → gesto no arranca", () => {
        const { shell, applier } = mountShellTwoScreens();
        const hooks = {
            begin: vi.fn(() => null),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 10);
        fire(shell, "pointermove", 150);
        expect(applier.elementMap.get(3)!.style.transform).toBe("");
    });

    it("drag >33% + release → commit() tras el settle animado", async () => {
        const { shell, applier } = mountShellTwoScreens();
        stubWAAPI();
        const top = applier.elementMap.get(3)!;
        const prev = applier.elementMap.get(2)!;
        const hooks = {
            begin: vi.fn(() => ({ prevId: 2, topId: 3 })),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 10);
        fire(shell, "pointermove", 150);           // dx=140/300 = 47%
        expect(top.style.transform).toBe("translateX(140px)");
        expect(prev.style.transform).toContain("translateX(-");
        fire(shell, "pointerup", 150);
        await Promise.resolve();                    // settle animado → done()
        await Promise.resolve();
        expect(hooks.commit).toHaveBeenCalledTimes(1);
        expect(hooks.cancel).not.toHaveBeenCalled();
        expect(prev.style.transform).toBe("");      // prev persiste → limpio
    });

    it("drag corto + release → cancel() y prev re-detach", async () => {
        const { shell, applier } = mountShellTwoScreens();
        stubWAAPI();
        const top = applier.elementMap.get(3)!;
        const hooks = {
            begin: vi.fn(() => ({ prevId: 2, topId: 3 })),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 10);
        fire(shell, "pointermove", 50);             // dx=40/300 = 13%
        fire(shell, "pointerup", 50);
        await Promise.resolve(); await Promise.resolve();
        expect(hooks.cancel).toHaveBeenCalledTimes(1);
        expect(hooks.commit).not.toHaveBeenCalled();
        expect(top.style.transform).toBe("");       // top persiste → limpio
    });

    it("pointercancel → cancel()", async () => {
        const { shell, applier } = mountShellTwoScreens();
        stubWAAPI();
        const hooks = {
            begin: vi.fn(() => ({ prevId: 2, topId: 3 })),
            commit: vi.fn(), cancel: vi.fn(),
        };
        attachSwipeBack(shell, hooks, applier.elementMap);
        fire(shell, "pointerdown", 10);
        fire(shell, "pointermove", 200);
        fire(shell, "pointercancel", 200);
        await Promise.resolve(); await Promise.resolve();
        expect(hooks.cancel).toHaveBeenCalledTimes(1);
    });
});
