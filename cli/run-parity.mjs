// cli/run-parity.mjs
// Corre tests/parity/ y tests/stress/ en motores reales (matriz P1-CI):
//   quickjs → QuickJS-ng (qjs) con includes JS via -I
//   hermes  → Hermes V1 CLI: concatena includes + test → hermesc → .hbc
//             → hermes (mismo pipeline de producción: ES5 → bytecode)
//
// CONTRATO fail-closed (V16/ADR-0046): un archivo pasa si y solo si
//   1. exit code 0, y
//   2. imprime `PARITY-END <nombre> passed=<p> failed=<f>` como último
//      acto de su cadena async — un throw dentro de `.then()` bajo
//      Hermes sale 0 silencioso: sin marcador el archivo es FAIL, y
//   3. failed == 0 y passed > 0 (un archivo sin asserts no es un test), y
//   4. la salida no contiene rastros de crash (Uncaught/InternalError).
// `--fixture-dir <dir>` corre un directorio alterno (tests negativos del
// propio harness — deben hacer fallar la lane).
//
// Binarios:
//   QJS_BIN    env → ../quickjs-ng/build/qjs → ./quickjs/build/qjs
//   HERMES_BIN env → ../hermes/build/bin/hermes  (compilar el clone)
//   HERMESC_BIN env → ../hermes/build/bin/hermesc (o hermes-compiler npm)
//
// Uso: bun cli/run-parity.mjs            (gen + ambas lanes)
//      bun cli/run-parity.mjs --engine qjs|hermes
//      bun cli/run-parity.mjs --no-gen   (salta gen, usa generated/ existente)
//      bun cli/run-parity.mjs --fixture-dir tests/parity-negative

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { resolveHermesPair } from "./hermes-pair.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);

const engineFlag = args.includes("--engine") ? args[args.indexOf("--engine") + 1] : "all";
const skipGen = args.includes("--no-gen");
const fixtureDir = args.includes("--fixture-dir")
    ? resolve(root, args[args.indexOf("--fixture-dir") + 1])
    : null;

const MODULES = ["elurSignals", "elurRouter", "elurReconciler", "elurUi", "elurSdui", "elurTransport", "elurSsr", "elurAnimations", "elurNative", "elurBackendNative", "elurMount", "elurI18n", "elurKv", "elurLocation", "elurTesting", "elurAppSurface"];

const QJS = process.env.QJS_BIN
    ?? ["../quickjs-ng/build/qjs", "./quickjs/build/qjs", "../PoC/quickjs/build/qjs"]
        .map((p) => resolve(root, p))
        .find(existsSync);

// U18/ADR-0072: el par hermesc+hermes debe ser consistente — el bytecode
// del compilador npm rompe bajo el runtime del clon (probado en auditoría).
// resolveHermesPair solo admite pares declarados y registra sus hashes.
const HERMES_PAIR = resolveHermesPair(root);
const HERMES = HERMES_PAIR?.hermes;
const HERMESC = HERMES_PAIR?.hermesc;

if (!skipGen) {
    console.log("[parity] generando bundles (gen:all)…");
    execSync("bun run gen:all", { cwd: root, stdio: "inherit" });
}

const lanes = [];
if ((engineFlag === "all" || engineFlag === "qjs")) {
    if (!QJS) {
        console.error("[parity] qjs no encontrado. Setear QJS_BIN o compilar ../quickjs-ng");
        process.exit(1);
    }
    lanes.push({
        name: "quickjs",
        // includes modernos — qjs parsea ES2020+
        run: (testPath) =>
            spawnSync(QJS, ["--std",
                ...MODULES.map((m) => join(GEN, `${m}.js`)).filter(existsSync)
                    .flatMap((p) => ["-I", p]),
                testPath], { encoding: "utf8" }),
    });
}

if ((engineFlag === "all" || engineFlag === "hermes")) {
    if (!HERMES || !HERMESC) {
        console.error("[parity] sin par Hermes declarado (U18): clone ../hermes/build/bin/{hermesc,hermes} o HERMESC_BIN+HERMES_BIN ambos — no se mezcla npm-compiler con otro runtime");
        if (engineFlag === "hermes") process.exit(1);
    } else {
        console.log(`[parity:hermes] par: ${HERMES_PAIR.note}`);
        const tmp = join(tmpdir(), "elur-parity-hermes");
        mkdirSync(tmp, { recursive: true });
        // ES5 sources → concatenar includes + test → hermesc -emit-binary → hermes
        const includes = MODULES.map((m) => join(GEN, `${m}.es5.js`)).filter(existsSync);
        lanes.push({
            name: "hermes",
            run: (testPath) => {
                const combined = join(tmp, `${basename(testPath)}.combined.js`);
                const hbc = combined.replace(/\.js$/, ".hbc");
                writeFileSync(combined,
                    includes.map((p) => readFileSync(p, "utf8")).join("\n") +
                    "\n" + readFileSync(testPath, "utf8"));
                execFileSync(HERMESC, ["-emit-binary", "-O", "-out", hbc, combined],
                    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
                return spawnSync(HERMES, [hbc], { encoding: "utf8" });
            },
            cleanup: () => rmSync(tmp, { recursive: true, force: true }),
        });
    }
}

if (lanes.length === 0) {
    console.error("[parity] ningún engine disponible");
    process.exit(1);
}
console.log(`[parity] lanes: ${lanes.map((l) => l.name).join(", ")}`);

// Marcador de fin obligatorio — lo imprime el test como último acto de
// su cadena. Sin él el archivo no puede demostrar que completó.
const END_RE = /PARITY-END\s+\S+\s+passed=(\d+)\s+failed=(\d+)/;
// Rastros de crash que un engine puede imprimir sin exit!=0 (Hermes
// imprime "Uncaught …" por una rechazada async y sale 0).
const CRASH_RE = /Uncaught|InternalError|AssertionError/;

let totalPassed = 0, totalFailed = 0, totalFiles = 0;

for (const lane of lanes) {
    let passed = 0, failed = 0, files = 0;
    const dirs = fixtureDir ? [fixtureDir]
        : ["tests/parity", "tests/stress"].map((d) => join(root, d));
    for (const abs of dirs) {
        if (!existsSync(abs)) continue;
        for (const f of readdirSync(abs).filter((f) => f.endsWith(".js")).sort()) {
            files++;
            let why = null;
            try {
                const r = lane.run(join(abs, f));
                const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
                process.stdout.write(r.stdout ?? "");
                process.stderr.write(r.stderr ?? "");
                const m = out.match(END_RE);
                if (r.status !== 0) why = `exit=${r.status}`;
                else if (CRASH_RE.test(out)) why = "crash en salida";
                else if (!m) why = "sin marcador PARITY-END";
                else if (Number(m[2]) !== 0) why = `failed=${m[2]}`;
                else if (Number(m[1]) < 1) why = "passed=0 (cero asserts)";
            } catch (e) {
                why = `spawn: ${e.message?.split("\n")[0]}`;
            }
            if (why === null) passed++;
            else {
                failed++;
                console.error(`[parity:${lane.name}] FAIL ${basename(abs)}/${f} — ${why}`);
            }
        }
    }
    // Un lane sin archivos NO es verde — cero tests = fallo (V16).
    if (files === 0) {
        console.error(`[parity:${lane.name}] FAIL — 0 archivos de test`);
        failed++;
    }
    console.log(`[parity:${lane.name}] ${files} archivos: ${passed} OK, ${failed} FAIL`);
    lane.cleanup?.();
    totalPassed += passed; totalFailed += failed; totalFiles += files;
}

console.log(`\n[parity] total: ${totalFiles} runs, ${totalPassed} OK, ${totalFailed} FAIL`);
if (totalFailed > 0 || totalFiles === 0) process.exit(1);
