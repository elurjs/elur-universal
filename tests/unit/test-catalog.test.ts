// ADR-0178 — los catálogos normativos que generan las tablas del
// documento están atados al código real: si uno se desfasa, la suite
// falla antes de que el documento publique una tabla falsa.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { STYLE_KEY_GROUPS, ELEMENT_CATALOG } from "../../src/ir/catalog";
import { STRICT_FLEXBOX_KEYS } from "../../src/ir/schema";
import { CLI_COMMANDS } from "../../cli/commands.mjs";

const ROOT = join(__dirname, "../..");

describe("catálogos normativos (ADR-0178)", () => {
    it("los grupos de StyleKey cubren STRICT_FLEXBOX_KEYS sin huecos ni duplicados", () => {
        const all = STYLE_KEY_GROUPS.flatMap((g) => [...g.keys]);
        expect(new Set(all).size).toBe(all.length);
        expect(new Set(all)).toEqual(new Set(STRICT_FLEXBOX_KEYS));
    });

    it("cada elemento declara las tres materializaciones", () => {
        for (const [t, m] of Object.entries(ELEMENT_CATALOG)) {
            expect(m.web, t).toBeTruthy();
            expect(m.android, t).toBeTruthy();
            expect(m.linux, t).toBeTruthy();
        }
    });

    it("el catálogo del CLI y el dispatch de cli/elur.mjs coinciden", () => {
        const src = readFileSync(join(ROOT, "cli/elur.mjs"), "utf8");
        const dispatched = new Set(
            [...src.matchAll(/cmd === "([a-z:-]+)"/g)].map((m) => m[1]));
        dispatched.add("build"); // rama por defecto: `if (cmd !== "build")`
        const declared = new Set(CLI_COMMANDS.flatMap((c) => c.sub ?? []));
        expect([...dispatched].filter((s) => !declared.has(s)), "subcomandos sin fila").toEqual([]);
        expect([...declared].filter((s) => !dispatched.has(s)), "filas sin subcomando").toEqual([]);
    });

    it("cada script del catálogo existe en cli/", () => {
        const missing = CLI_COMMANDS.flatMap((c) => c.scripts ?? [])
            .filter((s) => !existsSync(join(ROOT, "cli", s)));
        expect(missing).toEqual([]);
    });
});
