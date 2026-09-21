// repeat() — listas keyed con renderItem factory (ADR-0014)
//
// - Interpolación ${repeat(...)} en ui`` registra items signal + keyFn.
// - La factory corre POR ITEM: handlers cierran sobre el item real.
// - El diff keyed emite ops mínimas (create/remove/move).

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { DisplayOp } from "../../src/transport/format";

type Task = { id: number; title: string };

function makeList(tasks: ReturnType<typeof signal<Task[]>>) {
    const seen: string[] = [];
    const result = ui`
        <column id="root">
            ${repeat({
        items: tasks,
        key: (t) => String(t.id),
        render: (t) => ui`
                    <row>
                        <text>${t.title}</text>
                        <button @press=${() => { seen.push(t.title); }}>
                            <text>sel</text>
                        </button>
                    </row>`,
    })}
        </column>`;
    return { result, seen };
}

describe("repeat()", () => {
    it("produce nodo list + registra items/keyFn", () => {
        const tasks = signal<Task[]>([]);
        const { result } = makeList(tasks);
        const list = result.document.root.children![0];
        expect(list.type).toBe("list");
        // ADR-0037: renderItem es un id serializable — la factory vive
        // en result.factories (el documento no transporta closures).
        expect(typeof list.list!.renderItem).toBe("string");
        expect(result.factories![list.list!.renderItem as string])
            .toBeTypeOf("function");
        // El documento es serializable: round-trip conserva la ref.
        const rt = JSON.parse(JSON.stringify(result.document));
        expect(rt.root.children[0].list.renderItem)
            .toBe(list.list!.renderItem);
        // items binding apunta a un signal registrado en el result
        const items = list.list!.items;
        const sigName = items.kind === "signal" || items.kind === "computed"
            ? items.signal! : "";
        expect(result.signals[sigName]).toBe(tasks);
        // keyFn registrada
        expect(result.keyFns![list.list!.keyFn]).toBeTypeOf("function");
    });

    it("renderiza items via factory + handler cierra sobre el item", () => {
        const tasks = signal<Task[]>([
            { id: 1, title: "alpha" },
            { id: 2, title: "beta" },
        ]);
        const { result, seen } = makeList(tasks);
        const ops: DisplayOp[] = [];
        const handlers: Record<string, (e?: unknown) => void> = {};
        createReconciler({
            ir: result.document,
            signals: result.signals,
            keyFns: result.keyFns,
            factories: result.factories,
            handlers,
            emit: (op) => ops.push(op),
        });

        // dos filas renderizadas con sus textos
        const texts = ops.filter((o) => o.op === "update-text").map((o) => o.value);
        expect(texts).toContain("alpha");
        expect(texts).toContain("beta");

        // los attach-event de los botones despachan el handler del item
        const attaches = ops.filter((o) => o.op === "attach-event");
        expect(attaches.length).toBe(2);
        handlers[(attaches[0] as { handler: string }).handler]();
        handlers[(attaches[1] as { handler: string }).handler]();
        expect(seen).toEqual(["alpha", "beta"]);
    });

    it("diff keyed: add emite create, remove emite remove-child", () => {
        const tasks = signal<Task[]>([{ id: 1, title: "a" }]);
        const { result } = makeList(tasks);
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: result.document,
            signals: result.signals,
            keyFns: result.keyFns,
            factories: result.factories,
            handlers: {},
            emit: (op) => ops.push(op),
        });
        ops.length = 0;

        tasks.value = [
            { id: 1, title: "a" },
            { id: 2, title: "b" },
        ];
        expect(ops.some((o) => o.op === "create-node")).toBe(true);
        expect(ops.some((o) => o.op === "insert-child")).toBe(true);
        expect(ops.some((o) => o.op === "remove-child")).toBe(false);

        ops.length = 0;
        tasks.value = [{ id: 2, title: "b" }];
        expect(ops.some((o) => o.op === "remove-child")).toBe(true);
        expect(ops.some((o) => o.op === "create-node")).toBe(false);
    });
});
