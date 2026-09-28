// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { IR_VERSION } from "../../src/ir/schema";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { DisplayOp } from "../../src/transport/format";

describe("ui`` template → IRDocument", () => {
    it("genera el shape del counter validado en la PoC", () => {
        const count = signal(0);
        const inc = () => { count.value++; };

        const { document, signals, handlers } = ui`
            <column style=${{ gap: 12, padding: 16 }}>
                <text as="h1">Contador: ${count}</text>
                <button @press=${inc}><text>+</text></button>
            </column>
        `;

        expect(document.irVersion).toBe(IR_VERSION);
        expect(document.root.type).toBe("column");
        expect(document.root.style).toEqual({ gap: 12, padding: 16 });

        // <text> con binding template + hoist a node.text
        const title = document.root.children![0];
        expect(title.type).toBe("text");
        expect(title.props?.as).toBe("h1");
        expect(typeof title.text).toBe("object");
        const tb = title.text as { binding: { kind: string; parts: string[]; expressions: Array<{ signal: string }> } };
        expect(tb.binding.kind).toBe("template");
        expect(tb.binding.parts[0]).toContain("Contador:");

        // signal registrada por nombre
        const sigName = tb.binding.expressions[0].signal;
        expect(signals[sigName]).toBe(count);

        // button con evento press → handler registrado
        const btn = document.root.children![1];
        expect(btn.type).toBe("button");
        const hName = btn.events!.press.handler;
        expect(handlers[hName]).toBe(inc);
        expect(document.handlers![hName].kind).toBe("js");
        expect(btn.events!.press.class).toBe("discrete");

        // <text>+</text> hoist a nodo text con text estático
        const btnText = btn.children![0];
        expect(btnText.type).toBe("text");
        expect(btnText.text).toBe("+");
    });

    it("props con Signal → Binding inline", () => {
        const val = signal("hola");
        const { document, signals } = ui`<text-input placeholder=${val} />`;
        const binding = document.root.props!.placeholder as { kind: string; signal: string };
        expect(binding.kind).toBe("signal");
        expect(signals[binding.signal]).toBe(val);
    });

    it("interpola arrays de hijos (UIResult[] / IRNode) — patrón items.map", () => {
        const n = signal(0);
        const rows = [0, 1, 2].map(
            (i) => ui`<row><text>fila ${i}</text></row>`,
        );
        const { document, signals, handlers } = ui`
            <column>
                ${rows}
                <text>n=${n}</text>
            </column>
        `;

        const kids = document.root.children!;
        expect(kids.map((k) => k.type)).toEqual(["row", "row", "row", "text"]);
        // registries de los UIResult anidados mergeados (signals globales)
        expect(Object.keys(signals).length).toBeGreaterThanOrEqual(1);
        expect(signals[kids[3].text ? Object.keys(signals)[0] : ""]).toBeDefined();

        // arrays mixtos con repeat()/IRNode plano
        const extra = { type: "row" as const, id: "extra" };
        const mixed = ui`<column>${[ui`<text>a</text>`, extra, ui`<text>b</text>`]}</column>`;
        expect(mixed.document.root.children!.map((k) => k.type)).toEqual([
            "text", "row", "text",
        ]);
        void handlers;
    });

    it("ui`` anidado con varios hijos raíz no descarta hermanos", () => {
        // El documento anidado con >1 hijo top-level conserva todos —
        // la columna sintética pasa a ser el root (antes solo montaba
        // el primero: ${cond ? ui`a b` : ui`c`} perdía b).
        const frag = ui`
            <image src="x" />
            <text>primero</text>
            <text>segundo</text>
        `;
        const { document } = ui`
            <column id="root">
                ${frag}
            </column>
        `;
        const nested = document.root.children![0];
        expect(nested.type).toBe("column");
        expect(nested.children!.map((c) => c.type)).toEqual(
            ["image", "text", "text"]);
    });

    it("round-trip: reconciler emite ops correctas", () => {
        const count = signal(0);
        const { document, signals } = ui`
            <column>
                <text>Contador: ${count}</text>
            </column>
        `;

        const ops: DisplayOp[] = [];
        createReconciler({ ir: document, signals, emit: (op) => ops.push(op) });

        const types = ops.map((o) => o.op);
        expect(types).toContain("create-node");
        expect(types).toContain("update-text");
        expect(types).toContain("insert-child");

        // update reactivo: cambiar el signal emite update-text con el valor nuevo
        ops.length = 0;
        count.value = 41;
        const upd = ops.find((o) => o.op === "update-text");
        expect(upd).toBeDefined();
        expect((upd as { value: string }).value).toContain("41");
    });
});
