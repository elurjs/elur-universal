// tests/unit/test-wire-corpus.test.ts — el corpus común del wire
// (tests/wire/corpus.json, ADR-0069) ancla los tres consumidores:
// re-encode aquí produce el hex almacenado (drift encoder↔corpus =
// fallo), y el header declara opCount de hojas expandidas.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
    encodeDisplayList,
    DL_ABI_VERSION,
    type DisplayOp,
} from "../../src/transport/format";

interface CorpusCase {
    name: string;
    frame: number;
    ops: DisplayOp[];
    expected: unknown[];
    hex: string;
}

const corpus = JSON.parse(
    readFileSync(join(__dirname, "../wire/corpus.json"), "utf8"),
) as { abi: number; cases: CorpusCase[] };

function toHex(buf: ArrayBuffer): string {
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

function headerOpCount(buf: ArrayBuffer): number {
    return new DataView(buf).getInt32(8, false);
}

describe("wire corpus (U15, ADR-0069)", () => {
    it("abi del corpus == DL_ABI_VERSION", () => {
        expect(corpus.abi).toBe(DL_ABI_VERSION);
    });

    it("re-encode de cada caso reproduce el hex almacenado", () => {
        for (const c of corpus.cases) {
            const buf = encodeDisplayList({ frame: c.frame, ops: c.ops });
            expect(toHex(buf), `caso ${c.name} — regenerar: bun cli/gen-wire-corpus.mjs`)
                .toBe(c.hex);
        }
    });

    it("opCount del header == hojas expandidas (batch recursivo)", () => {
        for (const c of corpus.cases) {
            const buf = encodeDisplayList({ frame: c.frame, ops: c.ops });
            expect(headerOpCount(buf), `caso ${c.name}`).toBe(c.expected.length);
        }
    });

    it("batch-update anidado cuenta hojas, no contenedores", () => {
        const buf = encodeDisplayList({
            frame: 1,
            ops: [
                {
                    op: "batch-update",
                    ops: [
                        { op: "create-node", id: 1, type: "row" },
                        {
                            op: "batch-update",
                            ops: [
                                { op: "delete-node", id: 2 },
                                { op: "delete-node", id: 3 },
                            ],
                        },
                    ],
                },
            ],
        });
        // 1 + 2 hojas — el batch anidado NO cuenta como una op.
        expect(headerOpCount(buf)).toBe(3);
    });
});
