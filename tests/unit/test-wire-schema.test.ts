// tests/unit/test-wire-schema.test.ts — guard-rail del vocabulario
// wire (ADR-0145): la misma regla que corre en cli/gen-wire-codec.mjs,
// como test unitario — un op nuevo sin `adr` resoluble o con
// scope "component" fuera del set cerrado rompe la suite.

import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { WIRE_OPS } from "../../src/transport/wireSchema";

/** Set cerrado de ops por-componente — ampliarlo exige ADR que
 *  justifique por qué el canal genérico no cubre la necesidad. */
const COMPONENT_OPS = new Set([
    "set-list-template", "set-list-items", "list-splice",
    "list-update", "list-move", "reset-node",
]);

const adrFiles = readdirSync(join(__dirname, "../../docs/adr"));
const adrExists = (adr: string | undefined): boolean => {
    const m = /^ADR-(\d{4})$/.exec(adr ?? "");
    if (!m) return false;
    // Registro formal desde 0013; 0002–0012 son entradas de índice.
    if (parseInt(m[1], 10) <= 12) return true;
    return adrFiles.some((f) => f.startsWith(m[1] + "-"));
};

describe("wireSchema — admisión de ops (ADR-0145)", () => {
    it("códigos y nombres únicos", () => {
        const codes = new Set<number>();
        const names = new Set<string>();
        for (const op of WIRE_OPS) {
            expect(codes.has(op.code), `código duplicado ${op.code}`).toBe(false);
            expect(names.has(op.name), `nombre duplicado ${op.name}`).toBe(false);
            codes.add(op.code);
            names.add(op.name);
        }
    });

    it("toda op declara un adr que resuelve a docs/adr/NNNN-*.md", () => {
        for (const op of WIRE_OPS) {
            expect(
                adrExists(op.adr),
                `${op.name}: adr '${op.adr}' sin archivo en docs/adr/`,
            ).toBe(true);
        }
    });

    it("scope 'component' exige justification y pertenece al set cerrado", () => {
        for (const op of WIRE_OPS) {
            if (op.scope !== "component") continue;
            expect(
                op.justification,
                `${op.name}: scope 'component' sin justification`,
            ).toBeTruthy();
            expect(
                COMPONENT_OPS.has(op.name),
                `${op.name}: op por-componente fuera del set cerrado — ` +
                    `requiere ADR justificando el canal genérico rechazado`,
            ).toBe(true);
        }
    });
});
