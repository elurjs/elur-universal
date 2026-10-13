#!/usr/bin/env node
// check-divergences.mjs — presupuesto de divergencias semánticas
// web↔nativo (ADR-0146). Cuenta las tres fuentes de verdad y falla si:
//   - una ficha no tiene class/adr válido (adr → docs/adr/NNNN-*.md
//     existente, NNNN≤12 = índice, o "doc:<ref>"),
//   - una entrada geométrica referencia un caso de corpus inexistente
//     (stale),
//   - el conteo por clase supera el presupuesto del manifiesto.
// `--report` imprime el desglose sin aplicar el presupuesto (revisión
// periódica — corre en android-parity.yml nightly).
// Uso: bun cli/check-divergences.mjs [--report]

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
    PROPS_CAPABILITY, EVENTS_CAPABILITY, CAPABILITY_PLATFORMS, isDivergentCapability,
} from "../src/ir/schema.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPORT = process.argv.includes("--report");
const CLASSES = new Set(["normativa", "aproximacion", "bug-aceptado"]);

const adrFiles = new Set(readdirSync(join(ROOT, "docs/adr")));
const adrOk = (adr) => {
    if (typeof adr === "string" && adr.startsWith("doc:")) return adr.length > 4;
    const m = /^ADR-(\d{4})$/.exec(adr ?? "");
    if (!m) return false;
    if (parseInt(m[1], 10) <= 12) return true;
    return [...adrFiles].some((f) => f.startsWith(m[1] + "-"));
};

const manifest = JSON.parse(
    readFileSync(join(ROOT, "tests/divergences/manifest.json"), "utf8"),
);
const geo = JSON.parse(
    readFileSync(
        join(ROOT, "tests/layout/corpus/web-divergences.json"), "utf8"),
);
delete geo._doc;

const errors = [];
const entries = [];

// Fuente 1 — divergencias geométricas certificadas por el oráculo web.
const corpusDir = join(ROOT, "tests/layout/corpus");
const corpusCases = new Map();
for (const f of readdirSync(corpusDir)) {
    if (!f.endsWith(".json") || f === "web-divergences.json") continue;
    const doc = JSON.parse(readFileSync(join(corpusDir, f), "utf8"));
    corpusCases.set(f, new Set((doc.cases ?? []).map((c) => c.name)));
}
for (const [key, card] of Object.entries(geo)) {
    const [file, name] = key.split("::");
    if (!corpusCases.get(file)?.has(name)) {
        errors.push(`[geo] ${key}: caso inexistente en el corpus (stale)`);
        continue;
    }
    entries.push({ id: key, src: "geométrica", ...card });
}

// Fuente 2 — capacidades divergentes en schema.ts (auto-derivado).
// La definición vive en schema.ts (isDivergentCapability, ADR-0178) —
// una sola para gate, doc-data y tests, con todas las columnas.
const isDivergent = isDivergentCapability;
const levels = (e) => CAPABILITY_PLATFORMS.map((p) => e[p]).join("/");
for (const [table, cap] of [
    ["prop", PROPS_CAPABILITY],
    ["event", EVENTS_CAPABILITY],
]) {
    for (const [name, e] of Object.entries(cap)) {
        const id = `${table}:${name}`;
        if (isDivergent(e)) {
            if (!e.divergence) {
                errors.push(`[capability] ${id} (${levels(e)}) ` +
                    `sin ficha divergence {class, adr}`);
                continue;
            }
            entries.push({
                id, src: "capability",
                class: e.divergence.class, adr: e.divergence.adr,
                note: e.note,
            });
        } else if (e.divergence) {
            errors.push(`[capability] ${id}: ficha divergence en entrada ` +
                `no divergente (${levels(e)}) — retirarla`);
        }
    }
}

// Fuente 3 — divergencias estructurales del manifiesto.
for (const s of manifest.structural ?? []) {
    entries.push({ id: s.id, src: "structural", ...s });
}

// Validación de fichas + conteo por clase.
const count = { normativa: 0, aproximacion: 0, "bug-aceptado": 0 };
for (const e of entries) {
    if (!CLASSES.has(e.class)) {
        errors.push(`${e.id}: class '${e.class}' inválida`);
        continue;
    }
    if (!adrOk(e.adr)) {
        errors.push(`${e.id}: adr '${e.adr}' no resuelve ` +
            `(docs/adr/NNNN-*.md o "doc:<ref>")`);
    }
    if (!e.note) errors.push(`${e.id}: sin note`);
    count[e.class]++;
}

console.log("[divergences] fuentes: " +
    `${Object.keys(geo).length} geométricas + ` +
    `${entries.filter((e) => e.src === "capability").length} capability + ` +
    `${(manifest.structural ?? []).length} structural`);
for (const cls of ["normativa", "aproximacion", "bug-aceptado"]) {
    const b = manifest.budget?.[cls];
    console.log(`  ${cls}: ${count[cls]} (budget: ${b ?? "∞"})`);
    if (b !== null && b !== undefined && count[cls] > b) {
        errors.push(`clase '${cls}': ${count[cls]} > presupuesto ${b} ` +
            `— nueva divergencia exige ADR o subir el budget en ` +
            `tests/divergences/manifest.json (con ADR)`);
    }
}
if (REPORT) {
    for (const e of entries.sort((a, b) => a.id.localeCompare(b.id))) {
        console.log(`    ${e.src.padEnd(10)} ${e.class.padEnd(12)} ` +
            `${(e.adr ?? "—").padEnd(10)} ${e.id}`);
    }
}

if (errors.length > 0) {
    for (const err of errors) console.error(`  ✗ ${err}`);
    process.exit(1);
}
console.log("[divergences] OK");
