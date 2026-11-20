#!/usr/bin/env bun
// cli/build-spec.mjs — build reproducible del documento maestro (ADR-0178):
// ../v6-src/part1..5.md (fuente interna, fuera del repo) →
// <out>/Elur-Universal-Documento-Arquitectura-vX.Y.{md,docx,pdf}.
// La versión sale del H1 de part1.md. Exige el gate doc↔código verde antes
// de construir — un PDF con bloques docgen desincronizados no se emite.
//
// Uso: bun cli/build-spec.mjs [--out <dir>] [--no-pdf] [--skip-check]
// Requiere python3 + python-docx; mermaid vía npx; PDF vía soffice.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const specDir = join(root, "../v6-src");
const outDir = resolve(root, opt("--out", "dist/spec"));
const PARTS = ["part1.md", "part2.md", "part3.md", "part4.md", "part5.md"];

function run(cmd, argv, extra = {}) {
    const r = spawnSync(cmd, argv, { stdio: "inherit", cwd: root, ...extra });
    if (r.status !== 0) {
        console.error(`[build-spec] falló: ${cmd} ${argv.join(" ")}`);
        process.exit(r.status ?? 1);
    }
}

if (!args.includes("--skip-check")) run("bun", ["cli/check-doc-sync.mjs", "--check"]);

const src = PARTS.map((p) => readFileSync(join(specDir, p), "utf8")).join("");
const m = src.split("\n", 1)[0].match(/\bv(\d+\.\d+)\s*$/);
if (!m) {
    console.error("[build-spec] el H1 de part1.md debe terminar en 'vX.Y'");
    process.exit(1);
}
const base = join(outDir, `Elur-Universal-Documento-Arquitectura-v${m[1]}`);
mkdirSync(outDir, { recursive: true });
writeFileSync(`${base}.md`, src);
run("python3", [join(specDir, "md2docx.py"), `${base}.md`, `${base}.docx`]);
if (!args.includes("--no-pdf")) {
    run("soffice", ["--headless", "--convert-to", "pdf", "--outdir", outDir, `${base}.docx`]);
}
console.log(`[build-spec] v${m[1]} → ${base}.{md,docx${args.includes("--no-pdf") ? "" : ",pdf"}}`);
