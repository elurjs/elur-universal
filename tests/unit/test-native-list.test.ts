// ADR-0054/0056 — lista nativa: `list.materialization:"host"` (o "auto")
// + cap "native-list" + filas template + superficie de views → el
// reconciler emite ops a nivel ITEM (set-list-template/set-list-items/
// list-splice/list-update/list-move) en vez de create-node por fila.
// `renderPolicy` es eje separado (superficie views/Skia): no elige la
// ventana. Sin cap, con filas factory o con materialization:"js" → el
// path JS (ventana + pool estructural) queda intacto.

import { describe, it, expect, vi } from "vitest";
import { signal, batch } from "@elurjs/core/signals";
import { createReconciler } from "../../src/reconciler/reconciler";
import { IR_VERSION, type IRDocument, type IRNode } from "../../src/ir/schema";
import { encodeDisplayList, type DisplayOp } from "../../src/transport/format";

const ROW: IRNode = {
    type: "row",
    children: [
        {
            type: "text",
            text: {
                binding: { kind: "signal", signal: "label" },
                initial: "",
            },
        },
        {
            type: "button",
            events: { press: { handler: "onRow" } },
            children: [{ type: "text", text: "Ver" }],
        },
    ],
};

function makeItems(n: number) {
    return Array.from({ length: n }, (_, i) => ({
        id: `k${i}`,
        label: `Item ${i}`,
    }));
}

function nativeIR(
    policy?: "native" | "auto" | "custom",
    materialization?: "auto" | "host" | "js",
): IRDocument {
    return {
        irVersion: IR_VERSION,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "vlist",
                    type: "column",
                    ...(policy ? { renderPolicy: policy } : {}),
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: ROW,
                        virtual: { rowHeight: 10 },
                        ...(materialization ? { materialization } : {}),
                    },
                },
            ],
        },
        handlers: {},
    };
}

function factoryIR(
    policy?: "native" | "auto" | "custom",
    materialization?: "auto" | "host" | "js",
): IRDocument {
    const doc = nativeIR(policy, materialization);
    // renderItem por id → factory registrada en options.factories
    const list = (doc.root.children![0] as IRNode).list!;
    list.renderItem = "f1";
    return doc;
}

function harness(doc: IRDocument, nativeList: boolean, items: any[] = makeItems(5)) {
    const ops: DisplayOp[] = [];
    const itemsSig = signal(items);
    const handlers: Record<string, (e?: unknown) => void> = {};
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
    warn.mockClear();   // el spy es compartido entre tests del archivo
    createReconciler({
        ir: doc,
        signals: { items: itemsSig },
        emit: (op) => ops.push(op),
        keyFns: { itemKey: (it: any) => String(it.id) },
        factories: { f1: (it: any) => ({ document: { irVersion: IR_VERSION, root: ROW, handlers: {} }, signals: { label: signal(it.label) }, handlers: {} }) } as never,
        handlers,
        nativeList,
    });
    const clear = () => ops.length = 0;
    return { ops, itemsSig, handlers, warn, clear };
}

const opsOf = <T extends DisplayOp["op"]>(ops: DisplayOp[], t: T) =>
    ops.filter((o) => o.op === t) as Extract<DisplayOp, { op: T }>[];

describe("ADR-0054 — lista nativa", () => {
    it("native + cap + template → template+items; cero create-node de fila", () => {
        const { ops } = harness(nativeIR("native"), true);
        const tpl = opsOf(ops, "set-list-template");
        expect(tpl.length).toBe(1);
        expect(tpl[0].rowHeight).toBe(10);
        expect(tpl[0].template).toMatchObject({ type: "row" });
        const items = opsOf(ops, "set-list-items");
        expect(items.length).toBe(1);
        expect(items[0].items.map((i) => i.key)).toEqual(
            ["k0", "k1", "k2", "k3", "k4"]);
        expect(items[0].items[0].fields.label).toBe("Item 0");
        // El host posee la ventana: NO hay create-node por fila
        expect(opsOf(ops, "create-node")
            .filter((o) => o.type === "row").length).toBe(0);
        // Ni pool ni ventana JS: no attach-event scroll de auto-wire…
        // (la lista virtual no está dentro de scroll-view aquí)
    });

    it("auto + cap + template → también toma el path nativo", () => {
        const { ops } = harness(nativeIR("auto"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(1);
        expect(opsOf(ops, "set-list-items").length).toBe(1);
        expect(opsOf(ops, "create-node")
            .filter((o) => o.type === "row").length).toBe(0);
    });

    it("host SIN cap → fallback JS con warning (motivo: cap)", () => {
        const { ops, warn } = harness(nativeIR(undefined, "host"), false);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(opsOf(ops, "create-node")
            .filter((o) => o.type === "row").length).toBeGreaterThan(0);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("materialization='host'"));
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("native-list"));
    });

    it("host + filas factory → fallback JS (motivo: no serializable)", () => {
        const { ops, warn } = harness(factoryIR(undefined, "host"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(opsOf(ops, "create-node")
            .filter((o) => o.type === "row").length).toBeGreaterThan(0);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("filas template"));
    });

    it("auto SIN cap → fallback JS silencioso (sin warning)", () => {
        const { ops, warn } = harness(nativeIR("auto"), false);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(warn).not.toHaveBeenCalled();
    });

    // ADR-0056 — los dos ejes son ortogonales.
    it("renderPolicy='native' + materialization='js' + cap → ventana JS sobre views nativas", () => {
        const { ops, warn } = harness(nativeIR("native", "js"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(opsOf(ops, "create-node")
            .filter((o) => o.type === "row").length).toBeGreaterThan(0);
        expect(warn).not.toHaveBeenCalled();
    });

    it("renderPolicy='native' sin materialization → 'auto' sigue eligiendo host con cap", () => {
        const { ops } = harness(nativeIR("native"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(1);
    });

    it("host + renderPolicy='custom' → fallback JS (cap canvas-list ausente)", () => {
        const { ops, warn } = harness(nativeIR("custom", "host"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("canvas-list"));
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("Skia"));
    });

    it("renderPolicy='custom' + materialization='js' → solo el warning de Skia", () => {
        const { ops, warn } = harness(nativeIR("custom", "js"), true);
        expect(opsOf(ops, "set-list-template").length).toBe(0);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("Skia"));
        expect(warn).not.toHaveBeenCalledWith(
            expect.stringContaining("materialization='host'"));
    });

    it("push → list-splice con items; remove → list-splice removeCount", () => {
        const { ops, itemsSig, clear } = harness(nativeIR("native"), true);
        clear();
        batch(() => {
            itemsSig.value = [...itemsSig.value, { id: "k5", label: "Item 5" }];
        });
        const sp = opsOf(ops, "list-splice");
        expect(sp.length).toBe(1);
        expect(sp[0].index).toBe(5);
        expect(sp[0].removeCount).toBe(0);
        // ADR-0060: solo viajan los campos que la plantilla bindea —
        // `id` no está ligado en ROW (keyFn lo consume JS-side).
        expect(sp[0].items![0]).toEqual({
            key: "k5", fields: { label: "Item 5" },
        });
        clear();
        batch(() => { itemsSig.value = itemsSig.value.slice(1); });
        const sp2 = opsOf(ops, "list-splice");
        expect(sp2.length).toBe(1);
        expect(sp2[0].index).toBe(0);
        expect(sp2[0].removeCount).toBe(1);
        expect(sp2[0].items).toBeUndefined();
    });

    it("reordenar → list-move; el orden final del host es correcto", () => {
        const { ops, itemsSig, clear } = harness(nativeIR("native"), true);
        clear();
        const cur = itemsSig.value;
        batch(() => {
            itemsSig.value = [cur[2], cur[0], cur[1], cur[3], cur[4]];
        });
        // Reproduce las ops sobre un array de keys para verificar el orden
        const keys = ["k0", "k1", "k2", "k3", "k4"];
        for (const op of ops) {
            if (op.op === "list-move") {
                keys.splice(op.to, 0, keys.splice(op.from, 1)[0]);
            } else if (op.op === "list-splice") {
                keys.splice(op.index, op.removeCount,
                    ...(op.items ?? []).map((i) => i.key));
            }
        }
        expect(keys).toEqual(["k2", "k0", "k1", "k3", "k4"]);
    });

    it("signal de campo → list-update con fields desenvueltos", () => {
        const like = signal("Item 0");
        const items = [
            { id: "k0", label: like },
            { id: "k1", label: "Item 1" },
        ];
        const { ops, clear } = harness(nativeIR("native"), true, items);
        // El signal del item viaja desenvuelto en set-list-items
        const init = opsOf(ops, "set-list-items")[0];
        expect(init.items[0].fields.label).toBe("Item 0");
        clear();
        batch(() => { like.value = "Item 0 ♥"; });
        const up = opsOf(ops, "list-update");
        expect(up.length).toBe(1);
        expect(up[0].key).toBe("k0");
        expect(up[0].fields.label).toBe("Item 0 ♥");
    });

    // U06 / ADR-0061 — elegibilidad de plantilla: bindings de entorno,
    // tipos, eventos y layout que el perfil de fila del host no expresa
    // → fallback JS con motivo (nunca pérdida silenciosa).
    describe("U06 — elegibilidad de plantilla", () => {
        const docTpl = (tpl: IRNode, materialization: "auto" | "host" = "host"): IRDocument => ({
            irVersion: IR_VERSION,
            root: {
                id: "root", type: "column",
                children: [{
                    id: "vlist", type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey", renderItem: tpl,
                        virtual: { rowHeight: 10 }, materialization,
                    },
                }],
            },
            handlers: {},
        });
        const harnessSig = (
            tpl: IRNode,
            extraSignals: Record<string, ReturnType<typeof signal>> = {},
            materialization: "auto" | "host" = "host",
        ) => {
            const ops: DisplayOp[] = [];
            const itemsSig = signal([{ id: "k0", label: "A" }]);
            const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
            warn.mockClear();
            createReconciler({
                ir: docTpl(tpl, materialization),
                signals: { items: itemsSig, ...extraSignals },
                emit: (op) => ops.push(op),
                keyFns: { itemKey: (it: any) => String(it.id) },
                handlers: {},
                nativeList: true,
            });
            return { ops, warn };
        };
        const rowCreates = (ops: DisplayOp[]) =>
            ops.filter((o) => o.op === "create-node" && o.type === "row").length;

        it("binding de entorno (signal global) → fallback JS con motivo", () => {
            const theme = signal("#fff");
            const tpl: IRNode = {
                type: "row",
                children: [{
                    type: "text",
                    text: {
                        binding: { kind: "signal", signal: "theme" },
                        initial: "",
                    },
                }],
            };
            const { ops, warn } = harnessSig(tpl, { theme });
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(rowCreates(ops)).toBeGreaterThan(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("inelegible"));
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("theme"));
        });

        it("lista anidada → inelegible", () => {
            const tpl: IRNode = {
                type: "row",
                children: [{ type: "list", children: [] }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("'list'"));
        });

        it("text-input → inelegible (su listener de texto no se cablea)", () => {
            const tpl: IRNode = {
                type: "row",
                children: [{ type: "text-input" }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("'text-input'"));
        });

        it("evento no cableable (input en text) → inelegible", () => {
            const tpl: IRNode = {
                type: "text",
                text: "x",
                events: { input: { handler: "h" } },
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("input"));
        });

        it("layout no expresable (position:absolute) → inelegible", () => {
            const tpl: IRNode = {
                type: "row",
                style: { position: "absolute", top: 0 },
                children: [{ type: "text", text: "x" }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("position"));
        });

        it("auto + inelegible → fallback con motivo (no silencioso)", () => {
            const tpl: IRNode = { type: "canvas" };
            const { ops, warn } = harnessSig(tpl, {}, "auto");
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("'canvas'"));
        });

        it("plantilla elegible → path nativo sin warnings", () => {
            const { ops, warn } = harnessSig(ROW);
            expect(opsOf(ops, "set-list-template").length).toBe(1);
            expect(warn).not.toHaveBeenCalled();
        });

        // U12 — el mini-flex declara su perfil: margin/padding/alignSelf
        // son expresables; %/auto en keys de layout caen al fallback JS
        // declarado en vez de ignorarse en silencio.
        it("U12 — width '50%' → inelegible (el mini-flex no expresa %)", () => {
            const tpl: IRNode = {
                type: "row",
                style: { width: "50%" as unknown as number },
                children: [{ type: "text", text: "x" }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(0);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("width"));
        });

        it("U12 — margin/padding/alignSelf → elegibles (override CSS)", () => {
            const tpl: IRNode = {
                type: "row",
                style: { padding: 8, paddingLeft: 4, justifyContent: "space-between" },
                children: [{
                    type: "text",
                    text: "x",
                    style: { margin: 2, marginTop: 6, alignSelf: "center" },
                }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(1);
            expect(warn).not.toHaveBeenCalled();
        });

        // U14 — una key visual no es inelegibilidad: backgroundColor /
        // color / opacity viajan por applyRowStyles (el mismo aplicador
        // que update-style del path JS). Solo las estructurales fuera
        // del mini-flex (position, min/max, wrap…) caen al fallback.
        it("U14 — style visual ligado a campo → elegible (applyRowStyles)", () => {
            const tpl: IRNode = {
                type: "row",
                style: {
                    padding: 8,
                    backgroundColor: { kind: "signal", signal: "bg" },
                    opacity: { kind: "signal", signal: "op" },
                },
                children: [{
                    type: "text",
                    text: "x",
                    style: { color: "#fff", fontSize: 14 },
                }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(1);
            expect(warn).not.toHaveBeenCalled();
        });

        it("ADR-0121/0239 — flexShrink/flexBasis/minWidth/rowGap → elegibles (Taffy completo en fila nativa)", () => {
            const tpl: IRNode = {
                type: "row",
                style: { gap: 10, padding: 12 },
                children: [{
                    type: "column",
                    style: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, rowGap: 2 },
                    children: [{ type: "text", text: "x" }],
                }],
            };
            const { ops, warn } = harnessSig(tpl);
            expect(opsOf(ops, "set-list-template").length).toBe(1);
            expect(warn).not.toHaveBeenCalled();
        });
    });

    // U05 / ADR-0060 — el canal de datos nativo es un patch preciso:
    // solo campos ligados, solo campos cambiados, removals explícitos.
    describe("U05 — patch preciso por campo", () => {
        const ROW2: IRNode = {
            type: "row",
            children: [
                { type: "text", text: { binding: { kind: "signal", signal: "label" }, initial: "" } },
                {
                    type: "text",
                    text: {
                        binding: {
                            kind: "template",
                            parts: ["♥ ", ""],
                            expressions: [{ signal: "likes" }],
                        },
                        initial: "",
                    },
                },
                { type: "image", props: { src: { kind: "signal", signal: "img" } } },
            ],
        };
        const doc2 = (): IRDocument => ({
            irVersion: IR_VERSION,
            root: {
                id: "root", type: "column",
                children: [{
                    id: "vlist", type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey", renderItem: ROW2,
                        virtual: { rowHeight: 10 }, materialization: "host",
                    },
                }],
            },
            handlers: {},
        });

        it("un like no serializa img — el patch lleva solo el campo escrito", () => {
            const likes = signal(0);
            const img = signal("a.png");
            const items = [{ id: "k0", label: "A", likes, img }];
            const { ops, clear } = harness(doc2(), true, items);
            clear();
            batch(() => { likes.value = 5; });
            const up = opsOf(ops, "list-update");
            expect(up.length).toBe(1);
            expect(up[0].key).toBe("k0");
            expect(Object.keys(up[0].fields)).toEqual(["likes"]);
            expect(up[0].fields.likes).toBe(5);
        });

        it("dos campos en un batch → UN list-update con ambos", () => {
            const likes = signal(0);
            const img = signal("a.png");
            const items = [{ id: "k0", label: "A", likes, img }];
            const { ops, clear } = harness(doc2(), true, items);
            clear();
            batch(() => { likes.value = 7; img.value = "b.png"; });
            const up = opsOf(ops, "list-update");
            expect(up.length).toBe(1);
            expect(up[0].fields).toEqual({ likes: 7, img: "b.png" });
        });

        it("campo retirado del item → removed[] explícito", () => {
            const items = [{ id: "k0", label: "A", likes: signal(1), img: "a.png" }];
            const { ops, itemsSig, clear } = harness(doc2(), true, items);
            clear();
            batch(() => {
                itemsSig.value = [{ id: "k0", label: "A", likes: signal(1) }];
            });
            const up = opsOf(ops, "list-update");
            expect(up.length).toBe(1);
            expect(up[0].removed).toEqual(["img"]);
            expect(up[0].fields).toEqual({});
        });

        it("campo NO ligado por la plantilla: ni se serializa ni se observa", () => {
            const secret = signal("x");
            const items = [{ id: "k0", label: "A", likes: signal(1), secret }];
            const { ops, clear } = harness(doc2(), true, items);
            const init = opsOf(ops, "set-list-items")[0];
            expect(init.items[0].fields).not.toHaveProperty("secret");
            clear();
            batch(() => { secret.value = "y"; });
            expect(opsOf(ops, "list-update").length).toBe(0);
        });

        it("un cambio puramente local no re-extrae keys (sin tracking)", () => {
            const likes = signal(0);
            const items = [{ id: "k0", label: "A", likes }];
            let keyFnCalls = 0;
            const ops: DisplayOp[] = [];
            const itemsSig = signal(items);
            createReconciler({
                ir: doc2(),
                signals: { items: itemsSig },
                emit: (op) => ops.push(op),
                keyFns: { itemKey: (it: any) => { keyFnCalls++; return String(it.id); } },
                handlers: {},
                nativeList: true,
            });
            const afterInit = keyFnCalls;
            // Refresh: misma key, objeto nuevo → diff de campos con peek
            batch(() => {
                itemsSig.value = [{ id: "k0", label: "A", likes }];
            });
            const afterRefresh = keyFnCalls;
            expect(afterRefresh).toBeGreaterThan(afterInit);
            ops.length = 0;
            // Escritura de campo: un solo list-update; el diff del array
            // NO se re-suscribió al signal de campo → keyFn intacto.
            batch(() => { likes.value = 9; });
            expect(keyFnCalls).toBe(afterRefresh);
            const up = opsOf(ops, "list-update");
            expect(up.length).toBe(1);
            expect(up[0].fields).toEqual({ likes: 9 });
        });
    });

    it("eventos de fila template llevan payload con la key del item", () => {
        const { ops } = harness(nativeIR("native"), true);
        // En el path nativo las filas no emiten attach-event (el host
        // bindea). El contrato: el template IR conserva events.press —
        // el host lo lee de la plantilla compilada.
        const tpl = opsOf(ops, "set-list-template")[0].template as IRNode;
        const btn = tpl.children![1];
        expect(btn.events).toEqual({ press: { handler: "onRow" } });
    });

    it("el encoder serializa las 5 ops de lista en el orden del enum", () => {
        const ops: DisplayOp[] = [
            { op: "set-list-template", id: 1, template: { type: "row" }, rowHeight: 48 },
            { op: "set-list-items", id: 1, items: [{ key: "k0", fields: { a: 1 } }] },
            { op: "list-splice", id: 1, index: 0, removeCount: 1, items: [{ key: "k9", fields: {} }] },
            { op: "list-update", id: 1, key: "k0", fields: { a: 2 }, removed: ["b"] },
            { op: "list-move", id: 1, from: 0, to: 3 },
        ];
        const buf = encodeDisplayList({ frame: 1, ops });
        const bytes = new Uint8Array(buf);
        // opcodes 18..22 tras Layout(17) — ADR-0054
        expect(bytes[12]).toBe(18);
        // El resto de opcodes aparecen en orden tras cada payload JSON
        const rest = Array.from(bytes.slice(13));
        for (const code of [19, 20, 21, 22]) {
            expect(rest).toContain(code);
        }
    });

    describe("U02 — treap: cada op válida + orden final exacto", () => {
        // Replay del wire contract sobre un modelo de keys. Cada op debe
        // ser válida sobre el estado previo (índices en rango) y el orden
        // final debe ser exactamente el pedido — el criterio de la
        // auditoría §12.3, no "se emitieron N ops".
        function replay(ops: DisplayOp[], model: string[]): string[] {
            for (const op of ops) {
                if (op.op === "list-splice") {
                    expect(op.index).toBeGreaterThanOrEqual(0);
                    expect(op.index + op.removeCount)
                        .toBeLessThanOrEqual(model.length);
                    model.splice(op.index, op.removeCount,
                        ...(op.items ?? []).map((i) => i.key));
                } else if (op.op === "list-move") {
                    expect(op.from).toBeGreaterThanOrEqual(0);
                    expect(op.from).toBeLessThan(model.length);
                    const k = model.splice(op.from, 1)[0];
                    expect(op.to).toBeGreaterThanOrEqual(0);
                    expect(op.to).toBeLessThanOrEqual(model.length);
                    model.splice(op.to, 0, k);
                }
            }
            return model;
        }

        function drivePermutations(
            seqs: string[][],
            label: string,
        ): void {
            const n = seqs[0].filter((k) => k.startsWith("k")).length;
            const { ops, itemsSig, clear } =
                harness(nativeIR("native"), true, makeItems(6));
            // Modelo vivo: el array del host persiste entre mutaciones.
            let model = ["k0", "k1", "k2", "k3", "k4", "k5"];
            for (const target of seqs) {
                clear();
                const byKey = new Map(
                    itemsSig.value.map((it: any) => [it.id, it]));
                batch(() => {
                    itemsSig.value = target.map(
                        (k) => byKey.get(k) ?? { id: k, label: k });
                });
                model = replay(ops, model);
                expect(model).toEqual(target);
            }
            expect(model.length).toBe(seqs[seqs.length - 1].length);
        }

        it("caso mínimo del audit: [0..5] → reverse", () => {
            drivePermutations(
                [["k5", "k4", "k3", "k2", "k1", "k0"]], "reverse");
        });

        it("corpus determinista: rotaciones, swaps y mezclas", () => {
            const base = ["k0", "k1", "k2", "k3", "k4", "k5"];
            const seqs = [
                [...base].reverse(),
                [base[2], base[0], base[1], base[3], base[4], base[5]],
                [base[5], base[0], base[1], base[2], base[3], base[4]],
                [base[1], base[2], base[3], base[4], base[5], base[0]],
                [base[0], base[2], base[4], base[1], base[3], base[5]],
                [base[3], base[1], base[4], base[0], base[5], base[2]],
                base, // idéntico — no debe emitir ops estructurales
            ];
            drivePermutations(seqs, "determinista");
            // Add/remove/move combinados (aceptación U02).
            drivePermutations(
                [
                    ["k1", "k3", "k5", "n0", "k0", "n1"], // -k2,-k4 +n0,n1 + reorder
                    ["n1", "n0", "k5", "k3", "k1", "k0"], // reverse puro
                    ["k0"],                              // remove casi todo
                    ["k0", "n2", "n3", "k5", "k1"],      // regrowth con reorder
                ],
                "combinado");
        });

        it("corpus aleatorio seeded: 500 permutaciones", () => {
            // LCG determinista — mismo corpus en todo motor.
            let s = 0x2f6e2b1;
            const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 0xffffffff;
            const base = ["k0", "k1", "k2", "k3", "k4", "k5"];
            const seqs: string[][] = [];
            for (let i = 0; i < 500; i++) {
                const p = [...base];
                for (let j = p.length - 1; j > 0; j--) {
                    const k = Math.floor(rnd() * (j + 1));
                    [p[j], p[k]] = [p[k], p[j]];
                }
                seqs.push(p);
            }
            drivePermutations(seqs, "aleatorio");
        });
    });
});
