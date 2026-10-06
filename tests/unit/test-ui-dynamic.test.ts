// ui`` — autoría reactiva (ADR-0130/0133/0138):
//  - ${() => expr} en texto, props, style y regiones dinámicas
//  - regiones que devuelven UIResult | null | false | arrays
//  - repeat({ template: (row) => ui`…` }) con row.campo → binding de campo
//  - href sin @press → as:"a" + press navegable generado
import { describe, it, expect, vi } from "vitest";
import { signal, effect } from "@elurjs/core/signals";
import { ui, repeat, setLinkNavigator } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { DisplayOp } from "../../src/transport/format";

describe("ui`` — ${() => expr} (ADR-0130)", () => {
    it("texto: la función se envuelve en computed y re-emite", async () => {
        const count = signal(0);
        const { document: doc, signals } = ui`
            <text>total: ${() => count.value}</text>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({ ir: doc, signals, emit: (o) => ops.push(o) });
        expect(ops.find((o) => o.op === "update-text")).toMatchObject({
            value: "total: 0",
        });
        count.value = 3;
        await Promise.resolve();
        const upd = ops.filter((o) => o.op === "update-text").pop();
        expect(upd).toMatchObject({ value: "total: 3" });
    });

    it("prop: ${() => bool} genera binding de signal", () => {
        const on = signal(false);
        const { document: doc } = ui`
            <button selected=${() => on.value}>x</button>
        `;
        const sel = doc.root.props!.selected as { kind: string; signal: string };
        expect(sel.kind).toBe("signal");
    });

    it("style=${() => ({...})} crea binding por clave", () => {
        const c = signal("#111");
        const { document: doc } = ui`
            <text style=${() => ({ color: c.value, fontSize: 12 })}>x</text>
        `;
        const st = doc.root.style as Record<string, { kind: string }>;
        expect(st.color.kind).toBe("signal");
        expect(st.fontSize.kind).toBe("signal");
    });

    it("región: ${() => cond ? ui`…` : null} monta y desmonta", async () => {
        const on = signal(false);
        const res = ui`
            <column>${() => on.value ? ui`<text>visible</text>` : null}</column>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: res.document, signals: res.signals, emit: (o) => ops.push(o),
            keyFns: res.keyFns, factories: res.factories, handlers: res.handlers,
        });
        // La región es una list keyed no-virtual — sin hijos al inicio
        expect(ops.filter((o) => o.op === "update-text")).toHaveLength(0);
        on.value = true;
        await Promise.resolve();
        const texts = ops.filter((o) => o.op === "update-text");
        expect(texts).toContainEqual(
            expect.objectContaining({ value: "visible" }));
    });

    it("región con array: ${() => [ui`…`, ui`…']} inserta todos", async () => {
        const items = signal(2);
        const res = ui`
            <column>${() => Array.from({ length: items.value },
            (_, i) => ui`<text>fila ${i}</text>`)}</column>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: res.document, signals: res.signals, emit: (o) => ops.push(o),
            keyFns: res.keyFns, factories: res.factories, handlers: res.handlers,
        });
        const texts = ops.filter((o) => o.op === "update-text")
            .map((o) => (o as { value: string }).value);
        expect(texts).toEqual(["fila 0", "fila 1"]);
    });
});

describe("ui`` — repeat({ template }) con row.* (ADR-0138)", () => {
    it("row.campo → binding serializable por nombre de campo", () => {
        const items = signal([{ name: "A", bg: "#fff" }]);
        const res = ui`
            <list>${repeat({
            items,
            key: (r: { name: string }) => r.name,
            template: (row) => ui`
                    <row style=${{ backgroundColor: row.bg }}>
                        <text>${row.name}</text>
                    </row>`,
        })}</list>
        `;
        const tmpl = res.document.root.children![0].list!.renderItem as
            { type: string; style: Record<string, { signal: string }> };
        expect(tmpl.type).toBe("row");
        expect(tmpl.style.backgroundColor.signal).toBe("bg");
        // El texto de la fila referencia el campo "name" — binding de
        // template con la expresión apuntando al nombre de campo.
        expect(JSON.stringify(tmpl)).toContain('"signal":"name"');
    });

    it("row.campo fuera de template lanza", () => {
        const row = (undefined as never);
        void row;
        expect(() => ui`
            <text>${{ __elurField: "x" } as never}</text>
        `).toThrow(/solo es válido dentro de repeat/);
    });

    it("row.s3 lanza — colisión con el registro de signals", () => {
        const items = signal([{ s3: "x" }]);
        expect(() => repeat({
            items,
            key: () => "k",
            template: (row) => ui`<text>${row.s3}</text>`,
        })).toThrow(/colisiona/);
    });
});

describe("ui`` — href navegable (ADR-0133)", () => {
    it("href sin @press → as:'a' + press que delega en el navegador", () => {
        const spy = vi.fn();
        setLinkNavigator(spy);
        try {
            const res = ui`<text href="/ruta">ir</text>`;
            const n = res.document.root;
            expect(n.props!.as).toBe("a");
            expect(n.props!.href).toBe("/ruta");
            const h = n.events!.press.handler;
            res.handlers[h]!({});
            expect(spy).toHaveBeenCalledWith("/ruta");
        } finally { setLinkNavigator(undefined); }
    });

    it("href con @press explícito no genera handler", () => {
        const mine = vi.fn();
        const res = ui`<text href="/ruta" @press=${() => mine()}>ir</text>`;
        expect(res.document.root.events!.press).toBeDefined();
        res.handlers[res.document.root.events!.press.handler]!({});
        expect(mine).toHaveBeenCalled();
    });

    it("href por signal resuelve el valor al pulsar", () => {
        const spy = vi.fn();
        setLinkNavigator(spy);
        try {
            const dest = signal("/a");
            const res = ui`<text href=${dest}>ir</text>`;
            res.handlers[res.document.root.events!.press.handler]!({});
            expect(spy).toHaveBeenCalledWith("/a");
            dest.value = "/b";
            res.handlers[res.document.root.events!.press.handler]!({});
            expect(spy).toHaveBeenLastCalledWith("/b");
        } finally { setLinkNavigator(undefined); }
    });
});
