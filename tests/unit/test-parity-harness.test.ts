// tests/unit/test-parity-harness.test.ts — V16: tests negativos del
// propio harness. Corre run-parity sobre tests/parity-negative/ y
// exige que la lane falle — un runner que acepta estos fixtures no
// puede certificar la suite real.
//
// Requiere qjs (QJS_BIN o ../quickjs-ng/build/qjs). Sin engine el test
// se salta — en CI corren en la lane `parity` que sí lo tiene.

import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(__dirname, "../..");
const QJS = process.env.QJS_BIN
    ?? [join(root, "../quickjs-ng/build/qjs"), join(root, "quickjs/build/qjs")]
        .find(existsSync);

const itQjs = QJS ? it : it.skip;

describe("V16 — harness de paridad fail-closed", () => {
    itQjs("fixtures negativos hacen fallar la lane (exit != 0)", () => {
        const r = spawnSync("bun", [
            "cli/run-parity.mjs", "--engine", "qjs", "--no-gen",
            "--fixture-dir", "tests/parity-negative",
        ], { cwd: root, encoding: "utf8" });
        expect(r.status).not.toBe(0);
        // Cada fixture debe fallar por su razón específica.
        expect(r.stderr + r.stdout).toContain("sin marcador PARITY-END");
        expect(r.stderr + r.stdout).toContain("cero asserts");
    });

    itQjs("la suite real sigue verde bajo el contrato estricto", () => {
        const r = spawnSync("bun", [
            "cli/run-parity.mjs", "--engine", "qjs", "--no-gen",
        ], { cwd: root, encoding: "utf8", timeout: 120_000 });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("0 FAIL");
    }, 120_000);
});
