// cli/run-bench.mjs — benchmarks reproducibles del pipeline DOM-free
// (V18/ADR-0052). Corre tests/bench/*.js ≥3 veces por engine real
// (mismo pipeline que producción: qjs con includes modernos, hermes con
// ES5→hermesc→hbc), registra entorno (commit, engine, fecha, host) y
// agrega estadísticos sobre muestras crudas conservadas.
//
// QUÉ MIDE: coste JS del diff keyed, encode binario ABI v6, parse del
// envelope de eventos y matchUrl — el recorrido DOM-free.
// QUÉ NO MIDE (documentado, pendiente de dispositivo): apply a Views,
// Choreographer/presentación, Perfetto/FrameTimeline, energía, startup
// de engine, memoria retenida por pantallas. Nada de convertir
// 1/latencia en "FPS" — son costes JS por op.
//
// Uso: bun cli/run-bench.mjs [--engine qjs|hermes] [--runs N] [--no-gen]
//      [--out docs/bench]   (default: generated/bench-report.*)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);

const engineFlag = args.includes("--engine") ? args[args.indexOf("--engine") + 1] : "all";
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 3;
const skipGen = args.includes("--no-gen");
const outDir = args.includes("--out")
    ? resolve(root, args[args.indexOf("--out") + 1])
    : join(GEN, "bench");

const MODULES = ["elurSignals", "elurRouter", "elurReconciler", "elurUi", "elurTransport", "elurSsr", "elurAnimations", "elurNative"];
const BENCH_DIR = join(root, "tests/bench");
const RESULT_RE = /BENCH-RESULT\s+(\S+)\s+iter=(\d+)\s+total_ms=([\d.]+)\s+us_per_op=([\d.]+)\s+ops=(\d+)/g;
const NOTE_RE = /BENCH-NOTE\s+(\S+)\s+(\S+)=(\S+)/g;

const QJS = process.env.QJS_BIN
    ?? ["../quickjs-ng/build/qjs", "./quickjs/build/qjs", "../PoC/quickjs/build/qjs"]
        .map((p) => resolve(root, p))
        .find(existsSync);
const HERMES = process.env.HERMES_BIN
    ?? [resolve(root, "../hermes/build/bin/hermes")].find(existsSync);
const HERMESC = process.env.HERMESC_BIN
    ?? [resolve(root, "../hermes/build/bin/hermesc"),
    join(root, "node_modules/hermes-compiler/hermesc/linux64-bin/hermesc")]
        .find(existsSync);

function engineVersion(cmd, flag) {
    try {
        const r = spawnSync(cmd, [flag], { encoding: "utf8", timeout: 5000 });
        return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n")[0] || "unknown";
    } catch { return "unknown"; }
}

if (!skipGen) {
    console.log("[bench] generando bundles (gen:all)…");
    execSync("bun run gen:all", { cwd: root, stdio: "inherit" });
}
if (!existsSync(BENCH_DIR)) {
    console.error("[bench] tests/bench/ no existe");
    process.exit(1);
}
const files = readdirSync(BENCH_DIR).filter((f) => f.endsWith(".js")).sort();
if (files.length === 0) {
    console.error("[bench] 0 archivos en tests/bench — nada que medir");
    process.exit(1);
}

const lanes = [];
if (engineFlag === "all" || engineFlag === "qjs") {
    if (!QJS) { console.error("[bench] qjs no encontrado"); process.exit(1); }
    lanes.push({
        name: "quickjs", bin: QJS,
        run: (t) => spawnSync(QJS, ["--std",
            ...MODULES.map((m) => join(GEN, `${m}.js`)).filter(existsSync)
                .flatMap((p) => ["-I", p]), t], { encoding: "utf8" }),
    });
}
if (engineFlag === "all" || engineFlag === "hermes") {
    if (HERMES && HERMESC) {
        const tmp = join(tmpdir(), "elur-bench-hermes");
        mkdirSync(tmp, { recursive: true });
        const includes = MODULES.map((m) => join(GEN, `${m}.es5.js`)).filter(existsSync);
        lanes.push({
            name: "hermes", bin: HERMES,
            run: (t) => {
                const combined = join(tmp, `${basename(t)}.combined.js`);
                const hbc = combined.replace(/\.js$/, ".hbc");
                writeFileSync(combined,
                    includes.map((p) => readFileSync(p, "utf8")).join("\n") +
                    "\n" + readFileSync(t, "utf8"));
                execFileSync(HERMESC, ["-emit-binary", "-O", "-out", hbc, combined],
                    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
                return spawnSync(HERMES, [hbc], { encoding: "utf8" });
            },
            cleanup: () => rmSync(tmp, { recursive: true, force: true }),
        });
    } else if (engineFlag === "hermes") {
        console.error("[bench] hermes/hermesc no encontrados"); process.exit(1);
    }
}
if (lanes.length === 0) { console.error("[bench] ningún engine"); process.exit(1); }

const commit = (() => {
    try { return execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim(); }
    catch { return "unknown"; }
})();

const env = {
    date: new Date().toISOString(),
    commit,
    host: `${process.platform}/${process.arch}`,
    bun: process.version,
    engines: {},
};
for (const l of lanes) {
    env.engines[l.name] = {
        bin: l.bin,
        version: l.name === "quickjs"
            ? engineVersion(l.bin, "-h").match(/version[:\s]*(\S+)/i)?.[1] ?? "unknown"
            : engineVersion(l.bin, "--version"),
        bytecode: l.name === "hermes" ? "hbc-99 (es5 + hermesc -O)" : "source",
    };
}

console.log(`[bench] engines: ${lanes.map((l) => l.name).join(", ")} · runs=${runs}`);
console.log(`[bench] commit=${commit} · ${env.host}`);

// samples[bench][engine] = [{run, total_ms, us_per_op, ops}]
const samples = {};
const notes = {};
let failed = 0;

for (const lane of lanes) {
    for (const f of files) {
        const path = join(BENCH_DIR, f);
        for (let r = 0; r < runs; r++) {
            const res = lane.run(path);
            const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
            if (res.status !== 0 || !/BENCH-END/.test(out) || /Uncaught|InternalError/.test(out)) {
                console.error(`[bench:${lane.name}] FAIL ${f} run ${r + 1} — exit=${res.status}`);
                failed++;
                continue;
            }
            let m;
            NOTE_RE.lastIndex = 0;
            while ((m = NOTE_RE.exec(out)) !== null) {
                (notes[m[1]] ??= {})[m[2]] = m[3];
            }
            RESULT_RE.lastIndex = 0;
            while ((m = RESULT_RE.exec(out)) !== null) {
                const [, name, iter, totalMs, usPerOp, ops] = m;
                (samples[name] ??= {})[lane.name] ??= [];
                samples[name][lane.name].push({
                    run: r + 1, iter: Number(iter),
                    total_ms: Number(totalMs), us_per_op: Number(usPerOp), ops: Number(ops),
                });
            }
        }
    }
    lane.cleanup?.();
}

function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const report = { env, runs, benchmarks: {} };
const rows = [];
for (const [name, byEngine] of Object.entries(samples).sort()) {
    report.benchmarks[name] = {};
    if (notes[name]) report.benchmarks[name].notes = notes[name];
    const cells = lanes.map((lane) => {
        const xs = byEngine[lane.name] ?? [];
        if (xs.length === 0) return "—";
        const us = xs.map((x) => x.us_per_op);
        report.benchmarks[name][lane.name] = {
            samples: xs,
            median_us_per_op: +median(us).toFixed(3),
            min_us_per_op: +Math.min(...us).toFixed(3),
            max_us_per_op: +Math.max(...us).toFixed(3),
        };
        return `${median(us).toFixed(3)} µs/op (min ${Math.min(...us).toFixed(3)} · max ${Math.max(...us).toFixed(3)})`;
    });
    const label = notes[name]?.ops_per_update
        ? `${name} (${notes[name].ops_per_update} ops/update)` : name;
    rows.push(`| ${label} | ${cells.join(" | ")} |`);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "bench-report.json"), JSON.stringify(report, null, 2));

const md = [
    "# Benchmarks DOM-free — Elur Universal",
    "",
    `- commit: \`${commit}\` · fecha: ${env.date} · host: ${env.host} · bun: ${env.bun}`,
    `- engines: ${Object.entries(env.engines).map(([k, v]) => `${k} (${v.version}, ${v.bytecode})`).join(" · ")}`,
    `- runs por benchmark: ${runs} (muestras crudas en bench-report.json)`,
    "",
    "Mide coste **JS** por op del pipeline DOM-free (diff keyed, encode ABI v6,",
    "envelope, matchUrl). NO mide apply/presentación/energía — eso requiere",
    "dispositivo + Perfetto/FrameTimeline (pendiente V18-device).",
    "",
    `| benchmark | ${lanes.map((l) => l.name).join(" | ")} |`,
    `|---|${lanes.map(() => "---|").join("")}`,
    ...rows,
    "",
].join("\n");
writeFileSync(join(outDir, "bench-report.md"), md);

console.log("\n" + md);
console.log(`[bench] reporte → ${outDir}/bench-report.{json,md}`);
if (failed > 0) { console.error(`[bench] ${failed} runs fallidos`); process.exit(1); }
