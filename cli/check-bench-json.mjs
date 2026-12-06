#!/usr/bin/env node
// cli/check-bench-json.mjs — Gate de coherencia entre resultados JSON crudos y
// tablas Markdown publicadas en benchmarks/android-pulsefeed-1000/README.md.
// Evita cualquier divergencia entre los JSON de evidencia y el reporte público.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const resDir = resolve(ROOT, "benchmarks/android-pulsefeed-1000/results/2026-12-05-redmi-note-15-v0.4.3");
const readme = readFileSync(resolve(ROOT, "benchmarks/android-pulsefeed-1000/README.md"), "utf8");

const labels = ["elur-release", "elur-debug", "rn-release", "rn-debug", "flutter-release", "flutter-debug"];
const errors = [];

for (const lbl of labels) {
    const j = JSON.parse(readFileSync(resolve(resDir, `${lbl}.json`), "utf8"));
    if (!j.verifiedUiInit || !j.verifiedFilterAlta334) {
        errors.push(`${lbl}.json: verificación funcional incompleta`);
    }
    if (lbl.startsWith("elur") && (!j.hasRecyclerView || j.jsFallbackWarnings !== 0)) {
        errors.push(`${lbl}.json: Elur debe correr sobre RecyclerView con 0 fallbacks JS`);
    }
    if (lbl.startsWith("flutter")) {
        const fs = j.flutterScroll;
        if (!fs || !Array.isArray(fs.bursts) || fs.bursts.length === 0) {
            errors.push(`${lbl}.json: falta flutterScroll.bursts verificable`);
        } else {
            const sum = fs.bursts.reduce((a, b) => a + b.totalFrames, 0);
            if (sum !== fs.totalFrames) {
                errors.push(`${lbl}.json: suma de bursts (${sum}) != totalFrames (${fs.totalFrames})`);
            }
            if (!readme.includes(`${fs.totalFrames} frames`)) {
                errors.push(`${lbl}.json: README.md no coincide con ${fs.totalFrames} frames`);
            }
        }
    }
    const apkStr = `${j.apkMB.toFixed(2)} MB`;
    if (!readme.includes(apkStr)) {
        errors.push(`${lbl}.json: APK ${apkStr} no aparece en README.md`);
    }
}

if (errors.length > 0) {
    for (const e of errors) console.error(`[check-bench-json] FAIL: ${e}`);
    process.exit(1);
}
console.log(`[check-bench-json] OK — ${labels.length} JSONs verificados contra benchmarks/android-pulsefeed-1000/README.md`);
