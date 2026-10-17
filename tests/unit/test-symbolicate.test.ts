// ADR-0192 — simbolización offline de stacks de producción.
// lib-vlq: codec VLQ + lookup sobre maps reales emitidos por
// gen-es5/gen-hbc. symbolicate: reescritura de frames file:L:C con
// cadena de saltos hasta punto fijo.

import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// @ts-expect-error — módulos CLI sin tipos (mjs)
import { decodeMappings, lookup, loadMap } from "../../cli/lib-vlq.mjs";
// @ts-expect-error — módulos CLI sin tipos (mjs)
import { symbolicateText, makeResolver } from "../../cli/symbolicate.mjs";

// Map v3 mínimo escrito a mano: una línea generada con un segmento
// (genLine 1, col 0 → app.js:1:0). "AAAA" = genCol0, src0, srcLine0, srcCol0.
const MAP_MIN = {
    version: 3,
    sources: ["app.js"],
    names: [],
    mappings: "AAAA",
};

describe("lib-vlq — decode + lookup", () => {
    it("decodifica un map mínimo y resuelve (1,0)", () => {
        const lines = decodeMappings(MAP_MIN.mappings);
        expect(lines).toHaveLength(1);
        expect(lines[0][0]).toMatchObject({ col: 0, src: 0, srcLine: 0, srcCol: 0 });
        const hit = lookup(MAP_MIN as never, 1, 0);
        expect(hit).toMatchObject({ source: "app.js", line: 1, col: 0 });
    });

    it("lookup elige el último segmento con col ≤ genCol", () => {
        // Dos segmentos en línea 1: col 0 → app.js:1:0; col 10 → app.js:5:2.
        // "AAAA,UAIE" = seg1 [0,0,0,0] + seg2 [+10,+0,+4,+2]
        const map = { version: 3, sources: ["app.js"], names: [], mappings: "AAAA,UAIE" };
        expect(lookup(map as never, 1, 0)).toMatchObject({ line: 1 });
        expect(lookup(map as never, 1, 9)).toMatchObject({ line: 1 });
        expect(lookup(map as never, 1, 10)).toMatchObject({ line: 5 });
        expect(lookup(map as never, 1, 99)).toMatchObject({ line: 5 });
    });

    it("línea sin segmentos o antes del primer segmento → null", () => {
        expect(lookup(MAP_MIN as never, 2, 0)).toBeNull();
        const gap = { version: 3, sources: ["s.js"], names: [], mappings: ";AAAA" };
        expect(lookup(gap as never, 1, 0)).toBeNull();
        expect(lookup(gap as never, 2, 0)).toMatchObject({ line: 1 });
    });
});

describe("symbolicateText", () => {
    it("reescribe frames at/@ con el map del directorio", () => {
        const dir = mkdtempSync(join(tmpdir(), "sym-"));
        writeFileSync(join(dir, "bundle.es5.js.map"), JSON.stringify(MAP_MIN));
        const stack =
            "Error: x\n    at fn (bundle.es5.js:1:0)\n    at bundle.es5.js:1:0\n";
        const out = symbolicateText(stack, dir);
        expect(out).toContain("at fn (app.js:1:0)");
        expect(out).toContain("at app.js:1:0");
    });

    it("deja intactos frames sin map o no-JS", () => {
        const dir = mkdtempSync(join(tmpdir(), "sym-"));
        const stack =
            "Error: x\n    at fn (nativo.cpp:10:2)\n    at g (otro.js:3:1)\n";
        expect(symbolicateText(stack, dir)).toBe(stack);
    });

    it("encadena saltos: hbc.map identidad → es5.js.map real", () => {
        const dir = mkdtempSync(join(tmpdir(), "sym-"));
        // hbc.map identidad (mismo source/pos) → se descarta y cae al es5 map.
        writeFileSync(join(dir, "b.es5.hbc.map"), JSON.stringify({
            version: 3, sources: ["b.es5.js"], names: [], mappings: "AAAA",
        }));
        writeFileSync(join(dir, "b.es5.js.map"), JSON.stringify(MAP_MIN));
        const out = symbolicateText("at f (b.es5.js:1:0)\n", dir);
        expect(out).toBe("at f (app.js:1:0)\n");
    });

    it("el map real de generated/ simboliza un stack del bundle es5", () => {
        // Evidencia sobre artefactos reales del repo: el map de
        // elurApp.es5.js mapea a elurApp.js. La posición concreta la
        // toma el propio map (regenerable) — primer segmento mapeado.
        const mapDir = join(__dirname, "../../generated");
        const path = join(mapDir, "elurApp.es5.js.map");
        if (!existsSync(path)) return; // checkout sin generated/
        const map = loadMap(readFileSync, path);
        const decoded = decodeMappings(map.mappings);
        const gi = decoded.findIndex(
            (segs: { src: number }[]) => segs.some((s) => s.src >= 0));
        const seg = decoded[gi].find((s: { src: number }) => s.src >= 0)!;
        const resolver = makeResolver(mapDir);
        const hit = resolver("elurApp.es5.js", gi + 1, seg.col);
        expect(hit.file).toBe("elurApp.js");
        expect(hit.line).toBeGreaterThanOrEqual(1);
    });
});
