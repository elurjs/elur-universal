// Display List — encoder binario ABI v1 (ADR-0008)
//
// Round-trip: encodeDisplayList → decoder de referencia (spec A.5) →
// ops idénticas. Valida header, orden de ops y payloads por opcode.

import { describe, it, expect } from "vitest";
import { encodeDisplayList, DL_ABI_VERSION, type DisplayOp } from "../../src/transport/format";

// ── Decoder de referencia (spec A.5, solo para tests) ──────────────

function makeReader(buf: ArrayBuffer) {
    const view = new DataView(buf);
    let pos = 0;
    return {
        get pos() { return pos; },
        u8: () => view.getUint8(pos++),
        u16: () => { const v = view.getUint16(pos, false); pos += 2; return v; },
        i32: () => { const v = view.getInt32(pos, false); pos += 4; return v; },
        f64: () => { const v = view.getFloat64(pos, false); pos += 8; return v; },
        str16() {
            const len = this.u16();
            const bytes = new Uint8Array(buf, pos, len);
            pos += len;
            return new TextDecoder().decode(bytes);
        },
        str32() {
            const len = this.i32();
            const bytes = new Uint8Array(buf, pos, len);
            pos += len;
            return new TextDecoder().decode(bytes);
        },
    };
}

describe("encodeDisplayList (ABI v5)", () => {
    it("header ABI v5: magic EL + abiVersion + flags + frame + opCount", () => {
        const buf = encodeDisplayList({ frame: 7, ops: [] });
        const r = makeReader(buf);
        expect(r.u8()).toBe(0x45);            // 'E'
        expect(r.u8()).toBe(0x4c);            // 'L'
        expect(r.u8()).toBe(DL_ABI_VERSION);  // 5
        expect(r.u8()).toBe(0);               // flags
        expect(r.i32()).toBe(7);              // frame
        expect(r.i32()).toBe(0);              // opCount
        expect(buf.byteLength).toBe(12);
    });

    it("ops estructurales + strings round-trip", () => {
        const ops: DisplayOp[] = [
            { op: "create-node", id: 1, type: "column" },
            { op: "update-text", id: 5, value: "Héllo 🌍" },
            {
                op: "update-style", id: 1,
                // v5: num + str + null (retirada de parte de transform)
                style: { gap: 12, flexDirection: "row", translateX: null } as never,
            },
            { op: "update-props", id: 2, changedProps: { placeholder: "a…b" } },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "remove-child", parentId: 1, childId: 2 },
            { op: "move-child", parentId: 1, childId: 3, index: 2 },
            { op: "attach-event", id: 2, event: "press", handler: "h7" },
            { op: "detach-event", id: 2, event: "press" },
            { op: "delete-node", id: 9 },
            {
                op: "nav-push", shellId: "main", entryId: "entry-3",
                depth: 3, v: 1, stack: ["entry-1", "entry-2", "entry-3"]
            },
            {
                op: "nav-replace", shellId: "main", fromId: "entry-2", toId: "entry-3",
                depth: 2, v: 1, stack: ["entry-1", "entry-3"]
            },
            { op: "create-platform-view", id: 4, module: "web", view: "webview", props: { url: "x" } },
            { op: "update-platform-view-props", id: 4, changedProps: { url: "y" } },
            { op: "set-platform-view-visible", id: 4, visible: true },
            { op: "reset-node", id: 6 },   // ABI v7 (ADR-0057)
        ];
        const buf = encodeDisplayList({ frame: 3, ops });
        const r = makeReader(buf);
        r.u8(); r.u8(); r.u8(); r.u8();       // header magic+abi+flags
        expect(r.i32()).toBe(3);
        expect(r.i32()).toBe(ops.length);

        // decode secuencial
        expect(r.u8()).toBe(1); expect(r.i32()).toBe(1); expect(r.str16()).toBe("column");
        expect(r.u8()).toBe(2); expect(r.i32()).toBe(5); expect(r.str32()).toBe("Héllo 🌍");
        expect(r.u8()).toBe(3); expect(r.i32()).toBe(1);
        // ABI v5 (ADR-0050): i32 count + [str16 key · u8 tag · payload]
        expect(r.i32()).toBe(3);                              // 3 entradas
        expect(r.str16()).toBe("gap");
        expect(r.u8()).toBe(0); expect(r.f64()).toBe(12);     // tag num
        expect(r.str16()).toBe("flexDirection");
        expect(r.u8()).toBe(1); expect(r.str16()).toBe("row"); // tag str
        expect(r.str16()).toBe("translateX");
        expect(r.u8()).toBe(2);                               // tag null
        expect(r.u8()).toBe(4); expect(r.i32()).toBe(2);
        expect(JSON.parse(r.str32())).toEqual({ placeholder: "a…b" });
        expect(r.u8()).toBe(5);
        expect([r.i32(), r.i32(), r.i32()]).toEqual([1, 2, 0]);
        expect(r.u8()).toBe(6); expect([r.i32(), r.i32()]).toEqual([1, 2]);
        expect(r.u8()).toBe(7);
        expect([r.i32(), r.i32(), r.i32()]).toEqual([1, 3, 2]);
        expect(r.u8()).toBe(9); expect(r.i32()).toBe(2);
        expect(r.str16()).toBe("press"); expect(r.str16()).toBe("h7");
        expect(r.u8()).toBe(0); // ADR-0034: class (0=discrete, sin class en el literal)
        expect(r.u8()).toBe(0); // ADR-0054: payload-flag (0=sin payload)
        expect(r.u8()).toBe(10); expect(r.i32()).toBe(2); expect(r.str16()).toBe("press");
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(9);
        expect(r.u8()).toBe(11);
        expect(r.str16()).toBe("main"); expect(r.str16()).toBe("entry-3");
        expect(r.u8()).toBe(0); // transition system
        // ADR-0032: tramo autoritativo — u16 depth · u8 navV · u8 n · str16 ids
        expect(r.u16()).toBe(3); expect(r.u8()).toBe(1);
        expect(r.u8()).toBe(3);
        expect([r.str16(), r.str16(), r.str16()]).toEqual(["entry-1", "entry-2", "entry-3"]);
        expect(r.u8()).toBe(13);
        expect(r.str16()).toBe("main"); expect(r.str16()).toBe("entry-2");
        expect(r.str16()).toBe("entry-3");
        expect(r.u8()).toBe(0); // transition — nav-replace la porta desde ABI v3
        expect(r.u16()).toBe(2); expect(r.u8()).toBe(1);
        expect(r.u8()).toBe(2);
        expect([r.str16(), r.str16()]).toEqual(["entry-1", "entry-3"]);
        expect(r.u8()).toBe(14); expect(r.i32()).toBe(4);
        expect(r.str16()).toBe("web"); expect(r.str16()).toBe("webview");
        expect(JSON.parse(r.str32())).toEqual({ url: "x" });
        expect(r.u8()).toBe(15); expect(r.i32()).toBe(4);
        expect(JSON.parse(r.str32())).toEqual({ url: "y" });
        expect(r.u8()).toBe(16); expect(r.i32()).toBe(4); expect(r.u8()).toBe(1);
        expect(r.u8()).toBe(23); expect(r.i32()).toBe(6);   // reset-node

        expect(r.pos).toBe(buf.byteLength); // consumo exacto
    });

    it("batch-update se expande, no viaja como op", () => {
        const buf = encodeDisplayList({
            frame: 1,
            ops: [
                {
                    op: "batch-update", ops: [
                        { op: "delete-node", id: 1 },
                        { op: "delete-node", id: 2 },
                    ]
                },
                { op: "delete-node", id: 3 },
            ],
        });
        const r = makeReader(buf);
        r.u8(); r.u8(); r.u8(); r.u8(); r.i32(); // header 12B
        expect(r.i32()).toBe(3); // 2 expandidos + 1
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(1);
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(2);
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(3);
    });

    it("batch-update anidado: opCount = ops reales expandidas (F12)", () => {
        // El encoder expande recursivamente pero opCount contaba el batch
        // interno como UNA op → el decoder leía menos ops de las escritas
        // y los bytes sobrantes desalineaban el stream.
        const buf = encodeDisplayList({
            frame: 1,
            ops: [{
                op: "batch-update", ops: [
                    {
                        op: "batch-update", ops: [
                            { op: "delete-node", id: 1 },
                            { op: "delete-node", id: 2 },
                        ],
                    },
                    { op: "delete-node", id: 3 },
                ],
            }],
        });
        const r = makeReader(buf);
        r.u8(); r.u8(); r.u8(); r.u8(); r.i32(); // header 12B
        expect(r.i32()).toBe(3); // 2 del batch interno + 1
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(1);
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(2);
        expect(r.u8()).toBe(8); expect(r.i32()).toBe(3);
        expect(r.pos).toBe(buf.byteLength); // consumo exacto del frame
    });
});
