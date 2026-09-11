// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { createDisplayListBatcher } from "../../src/backends/web/batcher";
import type { DisplayOp } from "../../src/transport/format";

describe("Display List Batcher", () => {
    it("coalesces duplicate update-text ops — last wins", () => {
        const applied: DisplayOp[] = [];
        const batcher = createDisplayListBatcher((op) => applied.push(op));

        batcher.emit({ op: "update-text", id: 2, value: "Contador: 1" });
        batcher.emit({ op: "update-text", id: 2, value: "Contador: 2" });
        batcher.emit({ op: "update-text", id: 2, value: "Contador: 3" });

        // Flush is scheduled via rAF — wait for it
        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(applied).toHaveLength(1);
                    expect(applied[0]).toEqual({ op: "update-text", id: 2, value: "Contador: 3" });
                    resolve();
                });
            });
        });
    });

    it("coalesces update-text for different ids independently", () => {
        const applied: DisplayOp[] = [];
        const batcher = createDisplayListBatcher((op) => applied.push(op));

        batcher.emit({ op: "update-text", id: 2, value: "Contador: 5" });
        batcher.emit({ op: "update-text", id: 5, value: "Total clicks: 5" });
        batcher.emit({ op: "update-text", id: 2, value: "Contador: 6" });

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(applied).toHaveLength(2);
                    const textOps = applied.filter((o) => o.op === "update-text");
                    expect(textOps.find((o) => o.op === "update-text" && o.id === 2)).toEqual({
                        op: "update-text",
                        id: 2,
                        value: "Contador: 6",
                    });
                    expect(textOps.find((o) => o.op === "update-text" && o.id === 5)).toEqual({
                        op: "update-text",
                        id: 5,
                        value: "Total clicks: 5",
                    });
                    resolve();
                });
            });
        });
    });

    it("merges update-style ops for same id", () => {
        const applied: DisplayOp[] = [];
        const batcher = createDisplayListBatcher((op) => applied.push(op));

        batcher.emit({ op: "update-style", id: 1, style: { gap: 12 } });
        batcher.emit({ op: "update-style", id: 1, style: { padding: 16 } });

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(applied).toHaveLength(1);
                    expect(applied[0].op).toBe("update-style");
                    expect((applied[0] as any).id).toBe(1);
                    expect((applied[0] as any).style).toEqual({ gap: 12, padding: 16 });
                    resolve();
                });
            });
        });
    });

    it("does not coalesce different op types with same id", () => {
        const applied: DisplayOp[] = [];
        const batcher = createDisplayListBatcher((op) => applied.push(op));

        batcher.emit({ op: "create-node", id: 5, type: "text" });
        batcher.emit({ op: "update-text", id: 5, value: "hello" });

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(applied).toHaveLength(2);
                    resolve();
                });
            });
        });
    });

    it("preserves insert-child and remove-child ops (no coalescing)", () => {
        const applied: DisplayOp[] = [];
        const batcher = createDisplayListBatcher((op) => applied.push(op));

        batcher.emit({ op: "insert-child", parentId: 1, childId: 8, index: 4 });
        batcher.emit({ op: "remove-child", parentId: 1, childId: 8 });

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(applied).toHaveLength(2);
                    resolve();
                });
            });
        });
    });
});
