// cli/run-parity.mjs
// Corre tests/parity/ y tests/stress/ en motores reales (matriz P1-CI):
//   quickjs → QuickJS-ng (qjs) con includes JS via -I
//   hermes  → Hermes V1 CLI: concatena includes + test → hermesc → .hbc
//             → hermes (mismo pipeline de producción: ES5 → bytecode)
//
// Binarios:
//   QJS_BIN    env → ../quickjs-ng/build/qjs → ./quickjs/build/qjs
//   HERMES_BIN env → ../hermes/build/bin/hermes  (compilar el clone)
//   HERMESC_BIN env → ../hermes/build/bin/hermesc (o hermes-compiler npm)
//
// Uso: bun cli/run-parity.mjs            (gen + ambas lanes)
//      bun cli/run-parity.mjs --engine qjs|hermes
//      bun cli/run-parity.mjs --no-gen   (salta gen, usa generated/ existente)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);

const engineFlag = args.includes("--engine") ? args[args.indexOf("--engine") + 1] : "all";
const skipGen = args.includes("--no-gen");

const MODULES = ["elurSignals", "elurRouter", "elurReconciler", "elurUi", "elurTransport", "elurSsr", "elurAnimations"];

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
            execFileSync(QJS, ["--std",
                ...MODULES.map((m) => join(GEN, `${m}.js`)).filter(existsSync)
                    .flatMap((p) => ["-I", p]),
                testPath], { encoding: "utf8", stdio: ["pipe", "inherit", "inherit"] }),
    });
}

if ((engineFlag === "all" || engineFlag === "hermes")) {
    if (!HERMES || !HERMESC) {
        console.error("[parity] hermes/hermesc no encontrados. Setear HERMES_BIN/HERMESC_BIN o compilar ../hermes");
        if (engineFlag === "hermes") process.exit(1);
    } else {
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
                execFileSync(HERMES, [hbc],
                    { encoding: "utf8", stdio: ["pipe", "inherit", "inherit"] });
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

let totalPassed = 0, totalFailed = 0, totalFiles = 0;

for (const lane of lanes) {
    let passed = 0, failed = 0, files = 0;
    for (const dir of ["tests/parity", "tests/stress"]) {
        const abs = join(root, dir);
        if (!existsSync(abs)) continue;
        for (const f of readdirSync(abs).filter((f) => f.endsWith(".js")).sort()) {
            files++;
            try {
                lane.run(join(abs, f));
                passed++;
            } catch {
                failed++;
                console.error(`[parity:${lane.name}] FAIL ${dir}/${f}`);
            }
        }
    }
    console.log(`[parity:${lane.name}] ${files} archivos: ${passed} OK, ${failed} FAIL`);
    lane.cleanup?.();
    totalPassed += passed; totalFailed += failed; totalFiles += files;
}

console.log(`\n[parity] total: ${totalFiles} runs, ${totalPassed} OK, ${totalFailed} FAIL`);
if (totalFailed > 0) process.exit(1);
