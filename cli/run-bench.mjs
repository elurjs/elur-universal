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
// U14 — correctness antes que timing + protocolo corregido:
//   · los benches verifican el orden/resultado — un BENCH-FAIL cuenta
//     como run fallido y no produce muestra (no se mide velocidad de
//     una implementación incorrecta).
//   · réplicas ALTERNADAS por benchmark (ronda r recorre todos los
//     archivos, no r corridas seguidas del mismo) — la deriva térmica
//     o de GC no se carga entera a un solo bench.
//   · warmup emitido como <name>-warmup: conservado en raw JSON, fuera
//     de los agregados — antes se sumaba a la medición de su nombre.
//   · us_per_item (coste por ítem del workload) y us_per_op (coste por
//     DisplayOp emitida) son métricas distintas — no se confunden.
//
// Uso: bun cli/run-bench.mjs [--engine qjs|hermes] [--runs N] [--no-gen]
//      [--out docs/benchmarks]   (default: generated/bench-report.*)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { resolveHermesPair } from "./hermes-pair.mjs";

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
const RESULT_RE = /BENCH-RESULT\s+(\S+)\s+iter=(\d+)\s+total_ms=([\d.]+)\s+us_per_item=([\d.]+)\s+us_per_op=([\d.]+)\s+ops=(\d+)\s+items=(\d+)/g;
const NOTE_RE = /BENCH-NOTE\s+(\S+)\s+(\S+)=(\S+)/g;
const FAIL_RE = /BENCH-FAIL\s+(\S+)\s+(.*)/g;

const QJS = process.env.QJS_BIN
    ?? ["../quickjs-ng/build/qjs", "./quickjs/build/qjs", "../PoC/quickjs/build/qjs"]
        .map((p) => resolve(root, p))
        .find(existsSync);
// U18/ADR-0072: par declarado consistente — nunca npm-hermesc con otro runtime.
const HERMES_PAIR = resolveHermesPair(root);
const HERMES = HERMES_PAIR?.hermes;
const HERMESC = HERMES_PAIR?.hermesc;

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

// process.version reporta la capa Node-compat, no la versión de Bun.
const bunVersion = globalThis.Bun?.version ?? `node ${process.version}`;

// Fingerprint del set de módulos generados — dos reportes con hash
// distinto no son comparables aunque el commit coincida.
const modulesHash = createHash("sha256");
for (const m of MODULES) {
    for (const p of [join(GEN, `${m}.js`), join(GEN, `${m}.es5.js`), join(GEN, `${m}.es5.hbc`)]) {
        if (existsSync(p)) modulesHash.update(readFileSync(p));
    }
}

const env = {
    date: new Date().toISOString(),
    commit,
    host: `${process.platform}/${process.arch}`,
    bun: bunVersion,
    modulesSha256: modulesHash.digest("hex"),
    engines: {},
};
for (const l of lanes) {
    env.engines[l.name] = {
        bin: l.bin,
        version: l.name === "quickjs"
            ? engineVersion(l.bin, "-h").match(/version[:\s]*(\S+)/i)?.[1] ?? "unknown"
            : engineVersion(l.bin, "--version"),
        bytecode: l.name === "hermes" ? "hbc-99 (es5 + hermesc -O)" : "source",
        // U18: el par declarado queda en el reporte — dos runs con pares
        // distintos no son comparables aunque el commit coincida.
        ...(l.name === "hermes" ? { pair: HERMES_PAIR.note, compiler: HERMESC } : {}),
    };
}

console.log(`[bench] engines: ${lanes.map((l) => l.name).join(", ")} · runs=${runs}`);
console.log(`[bench] commit=${commit} · ${env.host}`);

// samples[bench][engine] = [{run, iter, total_ms, us_per_item, us_per_op, ops, items}]
// warmups[bench][engine] = idem — los runs *-warmup se conservan en raw
// pero jamás entran a median/min/max de la sección benchmarks.
const samples = {};
const warmups = {};
const notes = {};
const correctnessFails = [];
let failed = 0;

// Réplicas alternadas: la ronda r recorre todos los archivos antes de
// pasar a r+1 — la deriva térmica/de GC no se carga entera a un bench.
for (const lane of lanes) {
    for (let r = 0; r < runs; r++) {
        for (const f of files) {
            const path = join(BENCH_DIR, f);
            const res = lane.run(path);
            const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
            let benchFail = false;
            FAIL_RE.lastIndex = 0;
            let fm;
            while ((fm = FAIL_RE.exec(out)) !== null) {
                benchFail = true;
                correctnessFails.push({ engine: lane.name, file: f, run: r + 1, bench: fm[1], detail: fm[2].trim() });
            }
            // Un run con BENCH-FAIL no produce muestras: no se mide la
            // velocidad de una implementación incorrecta.
            if (benchFail) {
                console.error(`[bench:${lane.name}] CORRECTNESS FAIL ${f} run ${r + 1}`);
                failed++;
                continue;
            }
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
                const [, name, iter, totalMs, usPerItem, usPerOp, ops, items] = m;
                const warmup = name.endsWith("-warmup");
                const bucket = warmup ? warmups : samples;
                const key = warmup ? name.slice(0, -7) : name;
                (bucket[key] ??= {})[lane.name] ??= [];
                bucket[key][lane.name].push({
                    run: r + 1, iter: Number(iter),
                    total_ms: Number(totalMs),
                    us_per_item: Number(usPerItem), us_per_op: Number(usPerOp),
                    ops: Number(ops), items: Number(items),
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

const report = { env, runs, benchmarks: {}, warmup: warmups, correctnessFails };
const rows = [];
for (const [name, byEngine] of Object.entries(samples).sort()) {
    report.benchmarks[name] = {};
    if (notes[name]) report.benchmarks[name].notes = notes[name];
    const cells = lanes.map((lane) => {
        const xs = byEngine[lane.name] ?? [];
        if (xs.length === 0) return "—";
        // us_per_op = µs por DisplayOp emitida (0 ops → 0). us_per_item =
        // µs por ítem del workload — lo que midió el informe anterior
        // bajo la etiqueta incorrecta "µs/op".
        const uo = xs.map((x) => x.us_per_op);
        const ui = xs.map((x) => x.us_per_item);
        report.benchmarks[name][lane.name] = {
            samples: xs,
            median_us_per_op: +median(uo).toFixed(3),
            min_us_per_op: +Math.min(...uo).toFixed(3),
            max_us_per_op: +Math.max(...uo).toFixed(3),
            median_us_per_item: +median(ui).toFixed(3),
            min_us_per_item: +Math.min(...ui).toFixed(3),
            max_us_per_item: +Math.max(...ui).toFixed(3),
            ops_per_run_median: +median(xs.map((x) => x.ops)).toFixed(0),
        };
        return `${median(uo).toFixed(3)} µs/op · ${median(ui).toFixed(3)} µs/item`;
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
    `- modules sha256: \`${env.modulesSha256.slice(0, 16)}…\` · runs por benchmark: ${runs} (réplicas alternadas, muestras crudas en bench-report.json)`,
    "",
    "Mide coste **JS** del pipeline DOM-free (diff keyed, encode ABI v6,",
    "envelope, matchUrl). `µs/op` = por DisplayOp emitida; `µs/item` = por",
    "ítem del workload (la métrica que el informe 2026-09-21 etiquetó mal).",
    "Warmup (`*-warmup`) queda en raw JSON fuera de los agregados.",
    "Cada bench verifica correctness antes de medir — un fallo produce",
    "BENCH-FAIL y la corrida se descarta.",
    "NO mide apply/presentación/energía — eso requiere",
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
if (correctnessFails.length > 0) {
    for (const cf of correctnessFails) {
        console.error(`[bench] CORRECTNESS FAIL ${cf.engine}/${cf.bench} run ${cf.run}: ${cf.detail}`);
    }
    process.exit(1);
}
if (failed > 0) { console.error(`[bench] ${failed} runs fallidos`); process.exit(1); }
