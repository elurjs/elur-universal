// tests/unit/test-semantics.test.ts — U19: gate del corpus de semántica.
// Corre cli/run-semantics.mjs y exige SEM-END PASS: el artefacto ES5 de
// producción produce salida idéntica en QuickJS y Hermes (45 probes), y
// las divergencias nativas de hermes-source quedan reportadas como tabla
// informativa (justificación del lowering de block-scoping).
//
// Requiere qjs (QJS_BIN o ../quickjs-ng/build/qjs); la lane hermes se
// salta si no hay par declarado — el gate corre sobre lo disponible.

import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(__dirname, "../..");
const QJS = process.env.QJS_BIN
    ?? [join(root, "../quickjs-ng/build/qjs"), join(root, "quickjs/build/qjs")]
        .find(existsSync);

const itQjs = QJS ? it : it.skip;

describe("U19 — corpus de semántica cross-engine", () => {
    itQjs("artefacto ES5 idéntico en los motores disponibles", () => {
        const r = spawnSync("bun", ["cli/run-semantics.mjs"], {
            cwd: root, encoding: "utf8", timeout: 120_000,
        });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("SEM-END PASS");
    }, 120_000);
});
