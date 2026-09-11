import { describe, it, expect } from "vitest";
import { signal, effect, computed, batch } from "@elurjs/core/signals";

describe("Signal Reactivity", () => {
    it("signal holds initial value", () => {
        const count = signal(0);
        expect(count.value).toBe(0);
    });

    it("signal value can be set", () => {
        const count = signal(0);
        count.value = 5;
        expect(count.value).toBe(5);
    });

    it("effect runs on signal change", () => {
        const count = signal(0);
        let captured = -1;
        effect(() => {
            captured = count.value;
        });
        expect(captured).toBe(0);
        count.value = 42;
        expect(captured).toBe(42);
    });

    it("effect runs multiple times on multiple changes", () => {
        const count = signal(0);
        let runs = 0;
        effect(() => {
            count.value;
            runs++;
        });
        expect(runs).toBe(1);
        count.value = 1;
        expect(runs).toBe(2);
        count.value = 2;
        count.value = 3;
        expect(runs).toBe(4);
    });

    it("computed derives from signal", () => {
        const count = signal(5);
        const doubled = computed(() => count.value * 2);
        expect(doubled.value).toBe(10);
        count.value = 8;
        expect(doubled.value).toBe(16);
    });

    it("batch defers effects until end", () => {
        const count = signal(0);
        const total = signal(0);
        let runs = 0;
        effect(() => {
            count.value;
            total.value;
            runs++;
        });
        expect(runs).toBe(1);

        batch(() => {
            count.value = 1;
            total.value = 1;
        });
        // Should only run once after batch, not twice
        expect(runs).toBe(2);
    });

    it("multiple signals update independently", () => {
        const count = signal(0);
        const total = signal(0);
        const showExtra = signal(true);

        let countVal = -1;
        let totalVal = -1;
        let showVal = false;

        effect(() => { countVal = count.value; });
        effect(() => { totalVal = total.value; });
        effect(() => { showVal = showExtra.value; });

        expect(countVal).toBe(0);
        expect(totalVal).toBe(0);
        expect(showVal).toBe(true);

        count.value = 5;
        expect(countVal).toBe(5);
        expect(totalVal).toBe(0);
        expect(showVal).toBe(true);

        showExtra.value = false;
        expect(showVal).toBe(false);
        expect(countVal).toBe(5);
    });
});
