// tests/unit/test-wire-property.test.ts — property-based tests del
// wire (§5 tooling, ADR-0119). Los arbitrarios se derivan del
// wireSchema canónico: un op nuevo en la tabla obtiene cobertura sin
// tocar este archivo. El decoder es un espejo que lee la MISMA tabla —
// divergencia encode↔decode = el esquema no se interpreta igual en
// ambos sentidos.
//
// Propiedades verificadas:
//   P1 determinismo — encode(ops) ≡ encode(ops) byte-exact.
//   P2 header coherente — opCount == hojas tras expandir batch-update.
//   P3 roundtrip — decode(encode(ops)) ≡ ops proyectados por las
//      guardas del encoder (objOrEmpty→"", arrDefault→[], enum8→bit…).
//   P4 límites — str16 >0xffff B y navState >0xff entradas lanzan
//      (fail-fast; truncar desincronizaría el frame).

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
    encodeDisplayList,
    type DisplayOp,
} from "../../src/transport/format";
import { WIRE_OPS, type WireField, type WireOpDef } from "../../src/transport/wireSchema";

// ── Arbitrarios derivados del esquema ──────────────────────────────

const arbI32 = fc.integer({ min: -2147483648, max: 2147483647 });
const arbFinite = fc
    .double({ noNaN: true, min: -1e15, max: 1e15 })
    .map((v) => (v === 0 ? 0 : v)); // -0: el wire lo conserva pero
// Object.is(-0,0) es falso — normalizado en ambos lados.

const arbStr16 = fc.string({ unit: "grapheme", maxLength: 32 });
const arbStr32 = fc.string({ unit: "grapheme", maxLength: 64 });

const arbEntryVal = fc.oneof(
    arbFinite,
    arbStr16,
    fc.boolean(),
    fc.constant(null),
);
const arbEntries = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 12 }),
    arbEntryVal,
    { maxKeys: 6 },
);

const arbJsonScalar = fc.oneof(
    fc.string({ maxLength: 16 }),
    arbFinite,
    fc.boolean(),
    fc.constant(null),
);
const arbJsonObj = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 8 }),
    arbJsonScalar,
    { maxKeys: 5 },
);
const arbJsonArr = fc.array(arbJsonScalar, { maxLength: 5 });
const arbItem = fc.record({
    key: fc.string({ maxLength: 12 }),
    fields: arbJsonObj,
});

function arbTransition() {
    return fc.record({
        kind: fc.constantFrom("system", "none", "custom"),
        name: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        duration: fc.option(arbFinite, { nil: undefined }),
    });
}

function arbField(f: WireField): fc.Arbitrary<unknown> {
    switch (f.k) {
        case "num":
            if (f.t === "i32") return arbI32;
            if (f.t === "u16") return fc.integer({ min: 0, max: 0xffff });
            if (f.t === "u8") return fc.integer({ min: 0, max: 0xff });
            return arbFinite; // f32/f64
        case "str":
            return f.t === "str16" ? arbStr16 : arbStr32;
        case "entries":
            return arbEntries;
        case "enum8":
            // cualquier valor ≠ f.on codifica 0 — ejercita la guarda.
            return fc.option(
                fc.constantFrom(f.on, "discrete", "inventado"),
                { nil: undefined },
            );
        case "bool8":
            return fc.boolean();
        case "json": {
            const arrVal: fc.Arbitrary<unknown> =
                f.n === "items"
                    ? fc.array(arbItem, { maxLength: 5 })
                    : arbJsonArr;
            switch (f.shape) {
                case "obj":
                    return arbJsonObj;
                case "objOrEmpty":
                    return fc.option(arbJsonObj, { nil: undefined });
                case "arr":
                    return arrVal;
                case "arrOrEmpty":
                    return fc.option(arrVal, { nil: undefined });
                case "arrDefault":
                    return fc.option(arrVal, { nil: undefined });
            }
            return arbJsonObj;
        }
        case "optStr32":
            return fc.option(arbStr32, { nil: undefined });
        // transition/navState: recordShape los genera como props fijas.
        default:
            return fc.constant(undefined);
    }
}

// transition/navState leen props fijas del op (no f.n) — el record los
// genera con su nombre real.
function recordShape(def: WireOpDef): Record<string, fc.Arbitrary<unknown>> {
    const shape: Record<string, fc.Arbitrary<unknown>> = {
        op: fc.constant(def.name),
    };
    for (const f of def.fields) {
        if (f.k === "transition") {
            shape.transition = fc.option(arbTransition(), {
                nil: undefined,
            });
        } else if (f.k === "navState") {
            shape.depth = fc.integer({ min: 0, max: 0xffff });
            shape.v = fc.integer({ min: 0, max: 0xff });
            shape.stack = fc.array(fc.string({ maxLength: 12 }), {
                maxLength: 8,
            });
        } else {
            shape[f.n] = arbField(f);
        }
    }
    return shape;
}

const arbLeafOp: fc.Arbitrary<DisplayOp> = fc.oneof(
    ...WIRE_OPS.map((def) => fc.record(recordShape(def)) as never),
).map((v) => v as DisplayOp);

const arbOp: fc.Arbitrary<DisplayOp> = fc.oneof(
    arbLeafOp,
    fc
        .record({
            op: fc.constant("batch-update"),
            ops: fc.array(arbLeafOp, { minLength: 1, maxLength: 3 }),
        })
        .map((v) => v as DisplayOp),
);

const arbList = fc.record({
    frame: arbI32.map((v) => Math.abs(v)),
    ops: fc.array(arbOp, { maxLength: 12 }),
});

// ── Proyección canónica (las guardas del encoder, replicadas) ───────

function canonField(f: WireField, op: Record<string, unknown>): unknown {
    switch (f.k) {
        case "num": {
            const v = Number(op[f.n]);
            return f.t === "f32" ? Math.fround(v) : v;
        }
        case "str":
            return String(op[f.n]);
        case "entries":
            return Object.entries(
                (op[f.n] ?? {}) as Record<string, unknown>,
            ).map(([k, v]) =>
                v == null
                    ? [k, 2, undefined]
                    : f.sem && typeof v === "boolean"
                        ? [k, 3, v ? 1 : 0]
                        : typeof v === "number"
                            ? [k, 0, v]
                            : [k, 1, String(v)],
            );
        case "enum8":
            return op[f.n] === f.on ? 1 : 0;
        case "bool8":
            return op[f.n] ? 1 : 0;
        case "json":
            switch (f.shape) {
                case "objOrEmpty":
                case "arrOrEmpty":
                    return op[f.n] ? JSON.stringify(op[f.n]) : "";
                case "arrDefault":
                    return JSON.stringify(op[f.n] ?? []);
                default:
                    return JSON.stringify(op[f.n]);
            }
        case "optStr32":
            return op[f.n] === undefined ? null : op[f.n];
        case "transition": {
            const t = op.transition as { kind?: string } | undefined;
            const code = !t || t.kind === "system" ? 0 : t.kind === "none" ? 1 : 2;
            // ABI v11 (ADR-0165): custom serializa el spec como str32
            // JSON — JSON.stringify descarta props undefined.
            return code === 2 ? [code, JSON.stringify(t)] : code;
        }
        case "navState":
            return {
                depth: op.depth,
                v: op.v,
                stack: (op.stack as string[]).map(String),
            };
    }
}

// batch-update se expande — la comparación es por hojas.
function leafOps(ops: DisplayOp[]): DisplayOp[] {
    const out: DisplayOp[] = [];
    for (const op of ops) {
        if (op.op === "batch-update") out.push(...leafOps(op.ops));
        else out.push(op);
    }
    return out;
}

function canonFrame(list: { ops: DisplayOp[] }): [number, unknown[]][] {
    const out: [number, unknown[]][] = [];
    for (const op of leafOps(list.ops)) {
        const def = WIRE_OPS.find((d) => d.name === op.op);
        if (!def) throw new Error(`op sin def: ${op.op}`);
        const rec = op as unknown as Record<string, unknown>;
        out.push([def.code, def.fields.map((f) => canonField(f, rec))]);
    }
    return out;
}

// ── Decoder espejo (lee la misma tabla) ────────────────────────────

const UTF8 = new TextDecoder();

function decodeFrame(buf: ArrayBuffer): [number, unknown[]][] {
    const dv = new DataView(buf);
    const out: [number, unknown[]][] = [];
    let off = 12; // magic(2)+abi+flags+frame(4)+opCount(4)
    const str = (n: number) => {
        const s = UTF8.decode(new Uint8Array(buf, off, n));
        off += n;
        return s;
    };
    const rd = {
        u8: () => dv.getUint8(off++),
        u16: () => { const v = dv.getUint16(off, false); off += 2; return v; },
        i32: () => { const v = dv.getInt32(off, false); off += 4; return v; },
        f32: () => { const v = dv.getFloat32(off, false); off += 4; return v; },
        f64: () => { const v = dv.getFloat64(off, false); off += 8; return v; },
        str16: () => str(rd.u16()),
        str32: () => str(rd.i32()),
    };
    const byCode = new Map(WIRE_OPS.map((d) => [d.code, d]));
    const opCount = dv.getInt32(8, false);
    for (let i = 0; i < opCount; i++) {
        const code = rd.u8();
        const def = byCode.get(code);
        if (!def) throw new Error(`opcode desconocido: ${code} @${off}`);
        out.push([
            code,
            def.fields.map((f) => {
                switch (f.k) {
                    case "num":
                        return rd[f.t]();
                    case "str":
                        return rd[f.t]();
                    case "entries": {
                        const n = rd.i32();
                        const es: unknown[][] = [];
                        for (let e = 0; e < n; e++) {
                            const k = rd.str16();
                            const tag = rd.u8();
                            es.push([
                                k,
                                tag,
                                tag === 0
                                    ? rd.f64()
                                    : tag === 1
                                        ? rd.str16()
                                        : tag === 3
                                            ? rd.u8()
                                            : undefined,
                            ]);
                        }
                        return es;
                    }
                    case "enum8":
                    case "bool8":
                        return rd.u8();
                    case "json":
                        return rd.str32();
                    case "optStr32":
                        return rd.u8() ? rd.str32() : null;
                    case "transition": {
                        const c = rd.u8();
                        // ABI v11: custom(2) lleva str32 JSON del spec.
                        return c === 2 ? [c, rd.str32()] : c;
                    }
                    case "navState": {
                        const depth = rd.u16();
                        const v = rd.u8();
                        const n = rd.u8();
                        const stack: string[] = [];
                        for (let s = 0; s < n; s++) stack.push(rd.str16());
                        return { depth, v, stack };
                    }
                }
            }),
        ]);
    }
    if (off !== buf.byteLength) {
        throw new Error(`bytes de más: ${buf.byteLength - off} tras ${off}`);
    }
    return out;
}

// ── Propiedades ────────────────────────────────────────────────────

describe("wire property tests (fast-check — tooling §5)", () => {
    it("P1 determinismo: encode ≡ encode byte-exact", () => {
        fc.assert(
            fc.property(arbList, (list) => {
                const a = new Uint8Array(encodeDisplayList(list));
                const b = new Uint8Array(encodeDisplayList(list));
                expect(Array.from(a)).toEqual(Array.from(b));
            }),
            { numRuns: 150 },
        );
    });

    it("P2 header.opCount == hojas expandidas y stream exacto", () => {
        fc.assert(
            fc.property(arbList, (list) => {
                const buf = encodeDisplayList(list);
                const n = new DataView(buf).getInt32(8, false);
                expect(n).toBe(leafOps(list.ops).length);
            }),
            { numRuns: 150 },
        );
    });

    it("P3 roundtrip: decode(encode(ops)) ≡ proyección canónica", () => {
        fc.assert(
            fc.property(arbList, (list) => {
                const decoded = decodeFrame(encodeDisplayList(list));
                expect(decoded).toEqual(canonFrame(list));
            }),
            { numRuns: 250 },
        );
    });

    it("P4 str16 >0xffff B y navState >0xff lanzan (fail-fast)", () => {
        const big = "x".repeat(0x10000);
        expect(() =>
            encodeDisplayList({
                frame: 1,
                ops: [{ op: "create-node", id: 1, type: big }],
            }),
        ).toThrow(/str16 overflow/);
        expect(() =>
            encodeDisplayList({
                frame: 1,
                ops: [
                    {
                        op: "nav-push",
                        shellId: "s",
                        entryId: "e",
                        depth: 1,
                        v: 1,
                        stack: Array.from({ length: 256 }, (_, i) => `${i}`),
                    },
                ],
            }),
        ).toThrow(/navState stack overflow/);
        // límite exacto: 0xffff B y 255 entradas sí codifican.
        const maxStr = "x".repeat(0xffff);
        expect(() =>
            encodeDisplayList({
                frame: 1,
                ops: [
                    { op: "create-node", id: 1, type: maxStr },
                    {
                        op: "nav-push",
                        shellId: "s",
                        entryId: "e",
                        depth: 1,
                        v: 1,
                        stack: Array.from({ length: 255 }, () => "i"),
                    },
                ],
            }),
        ).not.toThrow();
    });
});
