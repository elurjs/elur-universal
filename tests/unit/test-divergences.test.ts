// tests/unit/test-divergences.test.ts — presupuesto de divergencias
// (ADR-0146): las mismas reglas que cli/check-divergences.mjs, como
// test unitario — una divergencia nueva sin ficha {class, adr} o por
// encima del presupuesto rompe la suite.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
    PROPS_CAPABILITY, EVENTS_CAPABILITY, CAPABILITY_PLATFORMS, isDivergentCapability,
} from "../../src/ir/schema";

const ROOT = join(__dirname, "../..");
const CLASSES = new Set(["normativa", "aproximacion", "bug-aceptado"]);
const adrFiles = readdirSync(join(ROOT, "docs/adr"));
const adrOk = (adr: string | undefined): boolean => {
    if (typeof adr === "string" && adr.startsWith("doc:")) return adr.length > 4;
    const m = /^ADR-(\d{4})$/.exec(adr ?? "");
    if (!m) return false;
    if (parseInt(m[1], 10) <= 12) return true;
    return adrFiles.some((f) => f.startsWith(m[1] + "-"));
};

type DivClass = "normativa" | "aproximacion" | "bug-aceptado";
interface DivCard { class: DivClass; adr: string; note?: string }
interface Manifest {
    budget: Record<string, number | null>;
    structural: Array<{ id: string } & DivCard>;
}

const manifest = JSON.parse(
    readFileSync(join(ROOT, "tests/divergences/manifest.json"), "utf8"),
) as Manifest;
const geo = JSON.parse(readFileSync(
    join(ROOT, "tests/layout/corpus/web-divergences.json"), "utf8"),
) as Record<string, DivCard>;
delete (geo as Record<string, unknown>)._doc;

const isDivergent = isDivergentCapability;

describe("presupuesto de divergencias (ADR-0146)", () => {
    it("fichas geométricas válidas y casos existentes en el corpus", () => {
        const corpusDir = join(ROOT, "tests/layout/corpus");
        const corpusCases = new Map<string, Set<string>>();
        for (const f of readdirSync(corpusDir)) {
            if (!f.endsWith(".json") || f === "web-divergences.json") continue;
            const doc = JSON.parse(readFileSync(join(corpusDir, f), "utf8"));
            corpusCases.set(f, new Set(
                (doc.cases ?? []).map((c: { name: string }) => c.name)));
        }
        for (const [key, card] of Object.entries(geo)) {
            const [file, name] = key.split("::");
            expect(corpusCases.get(file)?.has(name), `${key} stale`).toBe(true);
            expect(CLASSES.has(card.class), `${key}: class inválida`).toBe(true);
            expect(adrOk(card.adr), `${key}: adr '${card.adr}'`).toBe(true);
            expect(card.note, `${key}: sin note`).toBeTruthy();
        }
    });

    it("toda entrada declara nivel en cada backend de la matriz (ADR-0178)", () => {
        for (const table of [PROPS_CAPABILITY, EVENTS_CAPABILITY]) {
            for (const [name, e] of Object.entries(table)) {
                for (const p of CAPABILITY_PLATFORMS) {
                    expect(["exact", "approx", "no"], `${name}.${p}`).toContain(e[p]);
                }
                const notExact = CAPABILITY_PLATFORMS.filter((p) => e[p] !== "exact");
                if (notExact.length) expect(e.note, `${name}: no-exact sin note`).toBeTruthy();
            }
        }
    });

    it("capability divergente exige ficha; no-divergente la prohíbe", () => {
        for (const table of [PROPS_CAPABILITY, EVENTS_CAPABILITY]) {
            for (const [name, e] of Object.entries(table)) {
                if (isDivergent(e)) {
                    expect(e.divergence, `${name} sin divergence`).toBeTruthy();
                    expect(CLASSES.has(e.divergence!.class)).toBe(true);
                    expect(adrOk(e.divergence!.adr)).toBe(true);
                } else {
                    expect(e.divergence, `${name} divergence stale`).toBeFalsy();
                }
            }
        }
    });

    it("conteo por clase dentro del presupuesto del manifiesto", () => {
        const count = { normativa: 0, aproximacion: 0, "bug-aceptado": 0 };
        for (const card of Object.values(geo)) count[card.class]++;
        for (const table of [PROPS_CAPABILITY, EVENTS_CAPABILITY]) {
            for (const e of Object.values(table)) {
                if (isDivergent(e) && e.divergence) {
                    count[e.divergence.class]++;
                }
            }
        }
        for (const s of manifest.structural) {
            expect(adrOk(s.adr), `${s.id}: adr '${s.adr}'`).toBe(true);
            expect(CLASSES.has(s.class), `${s.id}: class inválida`).toBe(true);
            expect(s.note, `${s.id}: sin note`).toBeTruthy();
            count[s.class]++;
        }
        for (const cls of Object.keys(count) as (keyof typeof count)[]) {
            const b = manifest.budget[cls];
            if (b === null || b === undefined) continue;
            expect(count[cls],
                `'${cls}': ${count[cls]} > presupuesto ${b}`).toBeLessThanOrEqual(b);
        }
    });
});
