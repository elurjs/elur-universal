// cli/measure-engines.mjs — comparación QuickJS-ng source vs bytecode
// (qjsc) vs Hermes bytecode (hbc) sobre los mismos bundles (deuda §11:
// el ledger comparaba HBC contra *source* de QuickJS — qjsc también
// precompila; esta medida cierra la asimetría).
//
// Modos:
//   qjs-src   — qjs evalúa el bundle ES2020+ (camino de producción hoy)
//   qjs-es5   — qjs evalúa el bundle ES5 (para medir el impuesto ES5
//               incluso en QuickJS)
//   qjs-bc    — qjsc -c compila a ejecutable standalone (bytecode
//               embedido: JS_ReadObject + eval — el camino que un host
//               embebido usaría con .qjsc en assets)
//   hermes    — hermesc -emit-binary -O sobre el ES5 → hermes .hbc
//               (par consistente ../hermes/build/bin, ADR-0072)
//
// Workloads:
//   init   — MODULES concatenados (lo que el framework evalúa al boot)
//   stress — MODULES + tests/parity/native-list.js (la lane más pesada:
//            2148 asserts de reconciler+lista nativa)
//
// Init reporta mediana de N reps de wall-clock menos el baseline de un
// payload vacío por modo (≈ load+eval del bundle, sin arranque de
// proceso). Stress reporta mediana total. RSS: pico vía GNU time -v en
// el stress. Tamaños: bytes de cada artefacto del payload de la app.
//
// Uso: bun cli/measure-engines.mjs [--reps N] [--json]
//   QJS_BIN / QJSC_BIN / HERMES_BIN / HERMESC_BIN env overrides.

import { execFileSync, spawnSync } from "node:child_process";
import {
    existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHermesPair } from "./hermes-pair.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(__dirname, "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);
const jsonOut = args.includes("--json");
const REPS = args.includes("--reps") ? Number(args[args.indexOf("--reps") + 1]) : 15;
const STRESS_REPS = Math.max(3, Math.floor(REPS / 3));

const MODULES = ["elurSignals", "elurRouter", "elurReconciler", "elurUi",
    "elurTransport", "elurSsr", "elurAnimations", "elurNative",
    "elurBackendAndroid", "elurMount", "elurI18n", "elurKv", "elurLocation"];

const QJS = process.env.QJS_BIN ?? resolve(root, "../quickjs-ng/build/qjs");
const QJSC = process.env.QJSC_BIN ?? resolve(root, "../quickjs-ng/build/qjsc");
const PAIR = resolveHermesPair(root);

if (!existsSync(QJS) || !existsSync(QJSC)) {
    console.error("[measure-engines] qjs/qjsc no encontrados — compilar ../quickjs-ng o setear QJS_BIN/QJSC_BIN");
    process.exit(1);
}
if (!PAIR) {
    console.error("[measure-engines] sin par Hermes consistente (ADR-0072)");
    process.exit(1);
}
const { hermesc: HERMESC, hermes: HERMES } = PAIR;

const tmp = join(tmpdir(), "elur-measure-engines");
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const concat = (files, out) =>
    writeFileSync(out, files.map((p) => readFileSync(p, "utf8")).join("\n"));

// --- artefactos ---
const modern = MODULES.map((m) => join(GEN, `${m}.js`)).filter(existsSync);
const es5 = MODULES.map((m) => join(GEN, `${m}.es5.js`)).filter(existsSync);
const combinedModern = join(tmp, "init.modern.js");
const combinedEs5 = join(tmp, "init.es5.js");
concat(modern, combinedModern);
concat(es5, combinedEs5);

const stress = join(root, "tests/parity/native-list.js");
const stressModern = join(tmp, "stress.modern.js");
const stressEs5 = join(tmp, "stress.es5.js");
concat([...modern, stress], stressModern);
concat([...es5, stress], stressEs5);

const empty = join(tmp, "empty.js");
writeFileSync(empty, "0;\n");

function qjscExe(src, out) {
    execFileSync(QJS, ["-c", src, "-o", out], { stdio: "pipe" });
    return out;
}
function qjscBc(src, out) {
    execFileSync(QJSC, ["-b", "-s", "-o", out, src], { stdio: "pipe" });
    return out;
}
function hbc(src, out) {
    execFileSync(HERMESC, ["-emit-binary", "-O", "-out", out, src], { stdio: "pipe" });
    return out;
}

const timeRun = (cmd, argv) => {
    const t0 = performance.now();
    const r = spawnSync(cmd, argv, { encoding: "utf8" });
    const ms = performance.now() - t0;
    return { ms, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
};

function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

function peakRssKb(cmd, argv) {
    const r = spawnSync("/usr/bin/time", ["-v", cmd, ...argv], { encoding: "utf8" });
    const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(r.stderr ?? "");
    return m ? Number(m[1]) : null;
}

const exeInit = qjscExe(combinedModern, join(tmp, "init.qjs"));
const exeStress = qjscExe(stressModern, join(tmp, "stress.qjs"));
const exeEmpty = qjscExe(empty, join(tmp, "empty.qjs"));
const hbcInit = hbc(combinedEs5, join(tmp, "init.hbc"));
const hbcStress = hbc(stressEs5, join(tmp, "stress.hbc"));
const hbcEmpty = hbc(empty, join(tmp, "empty.hbc"));

const modes = {
    "qjs-src": { init: [QJS, ["--std", combinedModern]], stress: [QJS, ["--std", stressModern]], empty: [QJS, ["--std", empty]] },
    "qjs-es5": { init: [QJS, ["--std", combinedEs5]], stress: null, empty: [QJS, ["--std", empty]] },
    "qjs-bc": { init: [exeInit, []], stress: [exeStress, []], empty: [exeEmpty, []] },
    "hermes-hbc": { init: [HERMES, [hbcInit]], stress: [HERMES, [hbcStress]], empty: [HERMES, [hbcEmpty]] },
};

const result = { env: {}, init: {}, stress: {}, rssKb: {}, sizes: {} };
result.env = {
    date: new Date().toISOString().slice(0, 10),
    qjs: execFileSync(QJS, ["-v"], { encoding: "utf8" }).match(/[\d.]+/)?.[0],
    hermes: PAIR.note,
    host: `${process.platform}-${process.arch}`,
    reps: REPS,
    stressReps: STRESS_REPS,
};

for (const [name, m] of Object.entries(modes)) {
    const rep = (argv) => {
        const xs = [];
        for (let i = 0; i < REPS; i++) xs.push(timeRun(argv[0], argv[1]).ms);
        return xs;
    };
    const base = median(rep(m.empty));
    const initXs = rep(m.init);
    result.init[name] = {
        totalMs: Math.round(median(initXs) * 100) / 100,
        minMs: Math.round(Math.min(...initXs) * 100) / 100,
        payloadMs: Math.round((median(initXs) - base) * 100) / 100,
        baselineMs: Math.round(base * 100) / 100,
    };
    if (m.stress) {
        const xs = [];
        let okOut = null;
        for (let i = 0; i < STRESS_REPS; i++) {
            const r = timeRun(m.stress[0], m.stress[1]);
            xs.push(r.ms);
            if (okOut === null) okOut = r.out;
        }
        const mEnd = /PARITY-END\s+\S+\s+passed=(\d+)\s+failed=(\d+)/.exec(okOut ?? "");
        result.stress[name] = {
            totalMs: Math.round(median(xs) * 100) / 100,
            minMs: Math.round(Math.min(...xs) * 100) / 100,
            parityEnd: mEnd ? `passed=${mEnd[1]} failed=${mEnd[2]}` : "SIN MARCADOR",
        };
        result.rssKb[name] = peakRssKb(m.stress[0], m.stress[1]);
    }
}

// tamaños del payload de app (elurApp) + includes del framework
for (const [label, src] of [["elurApp.js", join(GEN, "elurApp.js")], ["elurApp.es5.js", join(GEN, "elurApp.es5.js")]]) {
    if (existsSync(src)) result.sizes[label] = statSync(src).size;
}
result.sizes["elurApp.qjsc"] = statSync(qjscBc(join(GEN, "elurApp.js"), join(tmp, "elurApp.qjsc"))).size;
result.sizes["elurApp.es5.hbc"] = statSync(join(GEN, "elurApp.es5.hbc")).size;
result.sizes["modules.modern.js"] = statSync(combinedModern).size;
result.sizes["modules.es5.js"] = statSync(combinedEs5).size;
result.sizes["modules.qjsc"] = statSync(qjscBc(combinedModern, join(tmp, "modules.qjsc"))).size;
result.sizes["modules.hbc"] = statSync(hbcInit).size;
result.sizes["stress.qjsc"] = statSync(qjscBc(stressModern, join(tmp, "stress.qjsc"))).size;
result.sizes["stress.hbc"] = statSync(hbcStress).size;

rmSync(tmp, { recursive: true, force: true });

if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
}
console.log(`[measure-engines] ${result.env.date} · qjs ${result.env.qjs} · ${result.env.hermes} · ${result.env.host}`);
console.log(`init (mediana ${REPS} reps, payload = total − baseline vacío):`);
for (const [n, v] of Object.entries(result.init)) {
    console.log(`  ${n.padEnd(10)} total ${String(v.totalMs).padStart(8)} ms   payload ${String(v.payloadMs).padStart(8)} ms   (baseline ${v.baselineMs})`);
}
console.log(`stress native-list (mediana ${STRESS_REPS} reps):`);
for (const [n, v] of Object.entries(result.stress)) {
    console.log(`  ${n.padEnd(10)} total ${String(v.totalMs).padStart(9)} ms   min ${String(v.minMs).padStart(9)} ms   ${v.parityEnd}`);
}
console.log("RSS pico (stress, KB):");
for (const [n, v] of Object.entries(result.rssKb)) console.log(`  ${n.padEnd(10)} ${v}`);
console.log("tamaños (bytes):");
for (const [n, v] of Object.entries(result.sizes)) console.log(`  ${n.padEnd(18)} ${v}`);
