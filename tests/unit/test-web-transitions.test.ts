// @vitest-environment jsdom
// Transiciones de navegación web (Phase 1.5 · WAAPI).
// La op nav-* anima la pantalla entrante/revelada: cuando llega, la
// saliente ya está detached (parallax de dos pantallas = ADR-0013).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createWebApplier, registerTransition } from "../../src/backends/web";
import type { DisplayOp } from "../../src/transport/format";

function mountShellWithScreen() {
    const container = document.createElement("div");
    const applier = createWebApplier(container, {});
    const ops: DisplayOp[] = [
        { op: "create-node", id: 1, type: "shell" },
        { op: "insert-child", parentId: 0, childId: 1, index: 0 },
        { op: "create-node", id: 2, type: "column" },
        { op: "insert-child", parentId: 1, childId: 2, index: 0 },
    ];
    for (const op of ops) applier.emit(op);
    applier.flush();
    const screen = applier.elementMap.get(2)!;
    const animate = vi.fn();
    (screen as any).animate = animate;
    return { applier, container, screen, animate };
}

describe("transiciones nav-* en web", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it("nav-push sin transition → animación slide-in por defecto", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({ op: "nav-push", shellId: "shell-1", entryId: "entry-2", depth: 2, v: 1, stack: ["entry-1", "entry-2"] });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);
        const [frames, timing] = animate.mock.calls[0];
        expect(frames[0].transform).toContain("translateX(100%)");
        expect(timing.duration).toBe(250);
    });

    it("nav-pop sin transition → animación desde la izquierda", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({ op: "nav-pop", shellId: "shell-1", entryId: "entry-1", depth: 1, v: 1, stack: ["entry-1"] });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);
        const [frames] = animate.mock.calls[0];
        expect(frames[0].transform).toContain("translateX(-30%)");
    });

    it("nav-replace → fade corto", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({ op: "nav-replace", shellId: "shell-1", fromId: "a", toId: "b", depth: 1, v: 1, stack: ["b"] });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);
        const [frames, timing] = animate.mock.calls[0];
        expect(frames[0].opacity).toBe(0);
        expect(timing.duration).toBe(180);
    });

    it("transition kind:none → sin animación", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: { kind: "none" },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(animate).not.toHaveBeenCalled();
    });

    it("transition custom registrada → usa el callback del registry", () => {
        const custom = vi.fn();
        registerTransition("mi-slide", custom);
        const { applier, screen, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: { kind: "custom", name: "mi-slide", duration: 400 },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(custom).toHaveBeenCalledTimes(1);
        expect(custom.mock.calls[0][0]).toBe(screen);
        expect(custom.mock.calls[0][1]).toBe("nav-push");
        expect(custom.mock.calls[0][2]).toBe(400);
        expect(animate).not.toHaveBeenCalled();
    });

    it("transition custom desconocida → fallback a system con su duration", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: { kind: "custom", name: "no-existe", duration: 500 },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);
        expect(animate.mock.calls[0][1].duration).toBe(500);
    });

    it("parallax: el saliente detachado se re-inserta como overlay y sale", () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        // shell + dos pantallas (A visible, B nueva)
        for (const op of [
            { op: "create-node", id: 1, type: "shell" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
            { op: "create-node", id: 2, type: "column" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "create-node", id: 3, type: "column" },
        ] as DisplayOp[]) applier.emit(op);
        applier.flush();
        const shell = applier.elementMap.get(1)!;
        const a = applier.elementMap.get(2)!;
        const b = applier.elementMap.get(3)!;
        const aAnim = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
        const bAnim = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
        (a as any).animate = aAnim;
        (b as any).animate = bAnim;

        // Secuencia real del screen-host en push: detach A → attach B → nav-push
        applier.emit({ op: "remove-child", parentId: 1, childId: 2 });
        applier.emit({ op: "insert-child", parentId: 1, childId: 3, index: 0 });
        applier.emit({ op: "nav-push", shellId: "shell-1", entryId: "entry-2", depth: 2, v: 1, stack: ["entry-1", "entry-2"] });
        applier.flush();

        // A re-insertado como overlay absoluto + animado hacia -30%
        expect(a.parentNode).toBe(shell);
        expect(a.style.position).toBe("absolute");
        const aFrames = (aAnim.mock.calls as unknown as [Array<Record<string, string>>][])[0][0];
        expect(aFrames[1]?.transform).toContain("translateX(-30%)");
        // B animado desde la derecha
        const bFrames = (bAnim.mock.calls as unknown as [Array<Record<string, string>>][])[0][0];
        expect(bFrames[0]?.transform).toContain("translateX(100%)");
    });

    it("parallax: el saliente no conserva fill ni transform al re-attachar", async () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        for (const op of [
            { op: "create-node", id: 1, type: "shell" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
            { op: "create-node", id: 2, type: "column" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "create-node", id: 3, type: "column" },
        ] as DisplayOp[]) applier.emit(op);
        applier.flush();
        const a = applier.elementMap.get(2)!;
        const cancel = vi.fn();
        let resolveFinished!: () => void;
        const finished = new Promise<void>((r) => { resolveFinished = r; });
        const aAnim = vi.fn(() => ({ finished, cancel }));
        (a as any).animate = aAnim;
        (applier.elementMap.get(3) as any).animate =
            vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));

        applier.emit({ op: "remove-child", parentId: 1, childId: 2 });
        applier.emit({ op: "insert-child", parentId: 1, childId: 3, index: 0 });
        applier.emit({ op: "nav-push", shellId: "shell-1", entryId: "entry-2", depth: 2, v: 1, stack: ["entry-1", "entry-2"] });
        applier.flush();

        // Sin fill:forwards — persistiría el translateX(-30%) sobre el
        // elemento vivo y corrompería su re-attach en un pop posterior.
        const aOpts = (aAnim.mock.calls as unknown as [unknown, Record<string, unknown>][])[0][1];
        expect(aOpts.fill).toBeUndefined();

        resolveFinished();
        await finished;
        await Promise.resolve();
        expect(cancel).toHaveBeenCalledTimes(1); // libera el efecto WAAPI
        expect(a.parentNode).toBeNull();         // retirado del DOM
        expect(a.style.transform).toBe("");
        expect(a.style.position).toBe("");
    });

    it("nav-push sin detach previo → solo anima la entrante (primer mount)", () => {
        const { applier, animate, screen } = mountShellWithScreen();
        applier.emit({ op: "nav-push", shellId: "shell-1", entryId: "entry-2", depth: 2, v: 1, stack: ["entry-1", "entry-2"] });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);          // solo la entrante
        expect(screen.parentNode?.nodeName).not.toBe("");
    });

    it("custom con def (ADR-0165) → keyframes del descriptor via WAAPI", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: {
                kind: "custom", name: "zoom",
                def: {
                    duration: 280, easing: "ease-out",
                    incoming: { from: { x: "100%", scale: 0.5, opacity: 0.3 }, to: { x: 0, scale: 1, opacity: 1 } },
                },
            },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(animate).toHaveBeenCalledTimes(1);
        const [frames, timing] = animate.mock.calls[0];
        expect(frames[0].transform).toBe("translateX(100%) scale(0.5)");
        expect(frames[0].opacity).toBe("0.3");
        expect(frames[1].transform).toBe("translateX(0px) scale(1)");
        expect(timing.duration).toBe(280);
        expect(timing.easing).toBe("ease-out");
    });

    it("def: spec.duration explícita gana a def.duration", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: {
                kind: "custom", name: "zoom", duration: 90,
                def: { duration: 280, incoming: { from: { opacity: 0 }, to: { opacity: 1 } } },
            },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(animate.mock.calls[0][1].duration).toBe(90);
    });

    it("def: easing spring → aproximación cubic-bezier documentada", () => {
        const { applier, animate } = mountShellWithScreen();
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: {
                kind: "custom", name: "pop",
                def: { easing: "spring", incoming: { from: { opacity: 0 }, to: { opacity: 1 } } },
            },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();
        expect(animate.mock.calls[0][1].easing).toBe("cubic-bezier(.34,1.56,.64,1)");
    });

    it("def: el saliente detachado se anima con sus propios keyframes", () => {
        const container = document.createElement("div");
        const applier = createWebApplier(container, {});
        for (const op of [
            { op: "create-node", id: 1, type: "shell" },
            { op: "insert-child", parentId: 0, childId: 1, index: 0 },
            { op: "create-node", id: 2, type: "column" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "create-node", id: 3, type: "column" },
        ] as DisplayOp[]) applier.emit(op);
        applier.flush();
        const shell = applier.elementMap.get(1)!;
        const a = applier.elementMap.get(2)!;
        const aAnim = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
        const bAnim = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
        (a as any).animate = aAnim;
        (applier.elementMap.get(3) as any).animate = bAnim;

        applier.emit({ op: "remove-child", parentId: 1, childId: 2 });
        applier.emit({ op: "insert-child", parentId: 1, childId: 3, index: 0 });
        applier.emit({
            op: "nav-push", shellId: "shell-1", entryId: "entry-2",
            transition: {
                kind: "custom", name: "parallax",
                def: {
                    incoming: { from: { x: "100%" }, to: { x: 0 } },
                    outgoing: { from: { x: 0, opacity: 1 }, to: { x: "-60%", opacity: 0.5 } },
                },
            },
            depth: 2, v: 1, stack: ["entry-1", "entry-2"],
        });
        applier.flush();

        expect(a.parentNode).toBe(shell);
        expect(a.style.position).toBe("absolute");
        const aFrames = (aAnim.mock.calls as unknown as [Array<Record<string, string>>][])[0][0];
        expect(aFrames[0]?.transform).toBe("translateX(0px)");
        expect(aFrames[1]?.transform).toBe("translateX(-60%)");
        expect(aFrames[1]?.opacity).toBe("0.5");
        const bFrames = (bAnim.mock.calls as unknown as [Array<Record<string, string>>][])[0][0];
        expect(bFrames[0]?.transform).toBe("translateX(100%)");
        expect(bFrames[1]?.transform).toBe("translateX(0px)");
    });

    it("sin WAAPI (animate undefined) → no-op silencioso", () => {
        const { applier, screen } = mountShellWithScreen();
        delete (screen as any).animate;
        applier.emit({ op: "nav-push", shellId: "shell-1", entryId: "entry-2", depth: 2, v: 1, stack: ["entry-1", "entry-2"] });
        expect(() => applier.flush()).not.toThrow();
    });
});
