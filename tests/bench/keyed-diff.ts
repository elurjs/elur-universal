// tests/bench/keyed-diff.ts — benchmark R5.2: coste del diff keyed en
// los 5 escenarios del plan (append, remove, reverse, rotate, shuffle).
// Corre el reconciler real contando ops emitidas y ms de cada mutación.
// Uso: bun run bench:diff [N]

import { signal } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";
import type { DisplayOp } from "../../src/transport/format";

const N = parseInt(process.argv[2] ?? "1000", 10);

const ir: IRDocument = {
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
                                text: {
                                    binding: { kind: "signal", signal: "label" },
                                    initial: "",
                                },
                            },
                        ],
                    },
                },
            },
        ],
    },
    handlers: {},
};

function itemKey(item: any): string {
    return String(item.id);
}

function makeItems(n: number) {
    return Array.from({ length: n }, (_, i) => ({ id: `k${i}`, label: `Item ${i}` }));
}

function bench(name: string, mutate: (items: { id: string; label: string }[]) => typeof items) {
    const items = signal(makeItems(N));
    const ops: DisplayOp[] = [];
    createReconciler({
        ir, signals: { items }, emit: (op) => ops.push(op),
        keyFns: { itemKey },
    });
    ops.length = 0;
    const t0 = performance.now();
    items.value = mutate(items.value.slice());
    const ms = performance.now() - t0;
    const byOp: Record<string, number> = {};
    for (const op of ops) byOp[op.op] = (byOp[op.op] ?? 0) + 1;
    const detail = Object.entries(byOp).map(([k, v]) => `${k}=${v}`).join(" ");
    console.log(
        `${name.padEnd(10)} N=${N}  ${ms.toFixed(2)}ms  ops=${ops.length}  ${detail}`,
    );
    return { ms, ops: ops.length, byOp };
}

console.log(`=== R5.2 — benchmark diff keyed (reconciler real, bun) ===\n`);

bench("append", (a) => { a.push({ id: "kN", label: "new" }); return a; });
bench("remove", (a) => { a.splice(Math.floor(a.length / 2), 1); return a; });
bench("reverse", (a) => a.reverse());
bench("rotate", (a) => { const f = a.shift()!; a.push(f); return a; });
bench("shuffle", (a) => {
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
});

console.log(`\nCriterio R5: rotate(N) → 1 move; append/remove → trabajo O(1) en ops.`);
