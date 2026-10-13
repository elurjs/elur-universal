#!/usr/bin/env bun
// cli/run-tck.mjs — corre los carriles TCK y emite el reporte de
// conformidad (ADR-0172).
//
//   Motores locales, sin host:
//     bun cli/run-tck.mjs [--engine qjs|hermes|all] [--bundle <b>|all]
//   Host bajo prueba (cualquier plataforma):
//     bun cli/run-tck.mjs --host "<cmd>" [--bundle <b>|all]
//     <cmd> recibe {dir} (directorio de bundles, absoluto) y {name}
//     (archivo .js del carril). Linux:
//       --host "targets/linux/build/elur-linux --dir {dir} --app {name}"
//     (headless: anteponer `xvfb-run -a`). El host evalúa
//     {dir}/elurSignals.js + el bundle y vuelca console.log a
//     stdout/stderr; el runner lo cierra al ver TCK-END.
//   --report <file.json>  reporte: contrato vigente, runtime declarado
//                         por el host, checks por carril, commit, fecha.
//   --no-gen              usa los bundles existentes (por defecto se
//                         regeneran: un bundle viejo certifica un
//                         contrato que ya no existe).
//   --timeout <s>         por carril en modo host (default 60).
//
// Qué certifica cada carril:
//   elurTck         sesión JS + motor (pasa SIN host). En un host suma
//                   el carril de host: identidad declarada (engine,
//                   platform, bridgeAbi), frame real, timers y ack.
//   elurTckModules  registry de módulos del host: negotiate, errores
//                   canónicos, permisos, eventos y su gate, cancel,
//                   handles, epoch, fidelidad de strings y cero payloads
//                   JSON inválidos. Sin host conforme no pasa del
//                   negotiate.
// Gate de versiones: la línea `[elur] runtime: ir=… dlAbi=… nav=…
// bridgeAbi=…` de cada sesión debe coincidir con las constantes de src/.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);

const HOST = opt("--host");
const engineFlag = opt("--engine", "all");
const REPORT = opt("--report");
const TIMEOUT_S = Number(opt("--timeout", "60"));
const NO_GEN = args.includes("--no-gen");

const { IR_VERSION } = await import("../src/ir/schema.ts");
const { DL_ABI_VERSION } = await import("../src/transport/format.ts");
const { NAV_STATE_VERSION } = await import("../src/router/types.ts");
const { BRIDGE_ABI_VERSION } = await import("../src/backends/native/index.ts");
const { NATIVE_ABI_VERSION } = await import("../src/native/manifest.ts");
const { SEMANTICS_VERSION } = await import("../src/ir/semantics.ts");
const { EVENT_CONTRACT_VERSION } = await import("../src/events.ts");
const CONTRACT = {
    ir: IR_VERSION, dlAbi: DL_ABI_VERSION, nav: NAV_STATE_VERSION,
    bridgeAbi: BRIDGE_ABI_VERSION, nativeAbi: NATIVE_ABI_VERSION,
    semantics: SEMANTICS_VERSION, eventContract: EVENT_CONTRACT_VERSION,
};

/** Carriles: bundle → entry + qué certifica. */
const LANES = {
    elurTck: {
        entry: "tests/tck/entry.ts",
        certifies: "sesión JS + motor; en host además identidad, frame, timers y ack",
    },
    elurTckModules: {
        entry: "tests/tck/modules.ts",
        certifies: "registry de módulos del host",
    },
};
const bundleArg = opt("--bundle", HOST ? "all" : "elurTck");
const bundles = bundleArg === "all" ? Object.keys(LANES) : [bundleArg];
for (const b of bundles) {
    if (!LANES[b]) {
        console.error(`[tck] carril desconocido: ${b} (${Object.keys(LANES).join(", ")}, all)`);
        process.exit(2);
    }
}

const run = (cmd, a) => {
    const r = spawnSync(cmd, a, { cwd: root, encoding: "utf8" });
    if (r.status !== 0) {
        console.error(`[tck] falló: ${cmd} ${a.join(" ")}\n${r.stderr ?? ""}`);
        process.exit(1);
    }
};
const wantHermes = !HOST && (engineFlag === "all" || engineFlag === "hermes");
if (!NO_GEN) {
    if (!existsSync(join(GEN, "elurSignals.js"))) run("bun", ["cli/gen-signals.mjs"]);
    for (const b of bundles) {
        run("bun", ["cli/gen-bundle.mjs", LANES[b].entry, `generated/${b}.js`]);
        if (wantHermes) run("bun", ["cli/gen-es5.mjs", `generated/${b}.js`, `generated/${b}.es5.js`]);
    }
    if (wantHermes && !existsSync(join(GEN, "elurSignals.es5.js"))) {
        run("bun", ["cli/gen-es5.mjs", "generated/elurSignals.js", "generated/elurSignals.es5.js"]);
    }
}

/** Parse del oracle: checks, TCK-END, runtime declarado, hello. */
function parseOutput(out) {
    const checks = [];
    for (const line of out.split("\n")) {
        const m = line.match(/\[tck\] (.+?) (PASS|FAIL)(?: — (.*))?$/);
        if (m && !m[1].startsWith("TCK-END")) {
            checks.push({ name: m[1], ok: m[2] === "PASS", detail: m[3] });
        }
    }
    const end = out.match(/TCK-END passed=(\d+) failed=(\d+)/);
    const rt = out.match(
        /\[elur\] runtime: ir=(\d+) dlAbi=(\d+) nav=(\d+) bridgeAbi=(\d+) engine=(\S+)(?: caps=(\S+))?(?: hostBridgeAbi=(\S+))?/);
    const hello = out.match(/\[tck\] hello platform=(\S+)/);
    const runtime = rt ? {
        ir: +rt[1], dlAbi: +rt[2], nav: +rt[3], bridgeAbi: +rt[4],
        engine: rt[5], caps: rt[6] ? rt[6].split(",") : [],
        hostBridgeAbi: rt[7] && rt[7] !== "none" ? +rt[7] : null,
    } : null;
    const mismatch = !runtime ? ["sin línea `[elur] runtime`"]
        : ["ir", "dlAbi", "nav", "bridgeAbi"]
            .filter((k) => runtime[k] !== CONTRACT[k])
            .map((k) => `${k}=${runtime[k]} ≠ vigente ${CONTRACT[k]}`);
    return {
        checks,
        passed: end ? +end[1] : 0,
        failed: end ? +end[2] : checks.filter((c) => !c.ok).length,
        ended: !!end,
        runtime,
        platform: hello ? hello[1] : null,
        mismatch,
    };
}

/** Lanza el host, lo cierra al ver TCK-END (o al timeout). */
function runOnHost(b) {
    const cmd = HOST.replaceAll("{dir}", GEN).replaceAll("{name}", `${b}.js`);
    return new Promise((done) => {
        const p = spawn("sh", ["-c", cmd], { cwd: root, detached: true });
        let out = "";
        let finished = false;
        const stop = () => {
            if (finished) return;
            finished = true;
            try { process.kill(-p.pid, "SIGTERM"); } catch { /* ya salió */ }
        };
        const t = setTimeout(stop, TIMEOUT_S * 1000);
        const onData = (d) => {
            out += d;
            if (out.includes("TCK-END")) setTimeout(stop, 300);
        };
        p.stdout.on("data", onData);
        p.stderr.on("data", onData);
        p.on("exit", () => { clearTimeout(t); finished = true; done(out); });
    });
}

const QJS = process.env.QJS_BIN
    ?? [join(root, "../quickjs-ng/build/qjs"), join(root, "./quickjs/build/qjs"),
    join(root, "../PoC/quickjs/build/qjs")].find(existsSync);
const HERMES = process.env.HERMES_BIN
    ?? [join(root, "../hermes/build/bin/hermes")].find(existsSync);
const HERMESC = process.env.HERMESC_BIN
    ?? [join(root, "../hermes/build/bin/hermesc"),
    join(root, "node_modules/hermes-compiler/hermesc/linux64-bin/hermesc")].find(existsSync);

/** El host real evalúa elurSignals antes del bundle; el carril CLI lo
 *  concatena (el bundle puede importar style/theme → signals globales). */
const withSignals = (target, es5) => {
    const sig = join(GEN, es5 ? "elurSignals.es5.js" : "elurSignals.js");
    const tmp = join(tmpdir(), `elur-tck-pre-${Date.now()}-${es5 ? "es5" : "es"}.js`);
    writeFileSync(tmp,
        (existsSync(sig) ? readFileSync(sig, "utf8") : "") + "\n" + readFileSync(target, "utf8"));
    return tmp;
};

const lanes = [];
for (const b of bundles) {
    if (HOST) {
        lanes.push({ name: `host:${b}`, bundle: b, run: () => runOnHost(b) });
        continue;
    }
    if (engineFlag === "all" || engineFlag === "qjs") {
        if (!QJS) { console.error("[tck] qjs no encontrado (QJS_BIN)"); process.exit(1); }
        lanes.push({
            name: `quickjs:${b}`, bundle: b,
            run: async () => {
                const r = spawnSync(QJS, ["--std", withSignals(join(GEN, `${b}.js`), false)], { encoding: "utf8" });
                return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
            },
        });
    }
    if (engineFlag === "all" || engineFlag === "hermes") {
        if (!HERMES || !HERMESC) {
            console.error("[tck] hermes/hermesc no encontrados (HERMES_BIN/HERMESC_BIN)");
            if (engineFlag === "hermes") process.exit(1);
            continue;
        }
        lanes.push({
            name: `hermes:${b}`, bundle: b,
            run: async () => {
                const dir = join(tmpdir(), "elur-tck-hermes");
                mkdirSync(dir, { recursive: true });
                const hbc = join(dir, `${b}.hbc`);
                execFileSync(HERMESC, ["-emit-binary", "-O", "-out", hbc,
                    withSignals(join(GEN, `${b}.es5.js`), true)], { encoding: "utf8" });
                const r = spawnSync(HERMES, [hbc], { encoding: "utf8" });
                rmSync(dir, { recursive: true, force: true });
                return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
            },
        });
    }
}

const results = [];
for (const lane of lanes) {
    const out = await lane.run();
    const r = parseOutput(out);
    const ok = r.ended && r.failed === 0 && r.mismatch.length === 0;
    results.push({ lane: lane.name, bundle: lane.bundle, certifies: LANES[lane.bundle].certifies, ok, ...r });
    console.log(`[tck:${lane.name}] ${ok ? "OK" : "FAIL"}` +
        (r.ended ? ` passed=${r.passed} failed=${r.failed}` : " — sin TCK-END") +
        ` · certifica: ${LANES[lane.bundle].certifies}`);
    for (const m of r.mismatch) console.log(`  ✗ contrato: ${m}`);
    for (const c of r.checks) if (!c.ok) console.log(`  ✗ ${c.name}${c.detail ? " — " + c.detail : ""}`);
}

if (REPORT) {
    const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
    const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim() !== "";
    const report = {
        tck: "elur-tck",
        date: new Date().toISOString(),
        commit, dirty,
        contract: CONTRACT,
        host: HOST ? { cmd: HOST } : { engines: engineFlag },
        ok: results.every((r) => r.ok),
        lanes: results,
    };
    writeFileSync(resolve(REPORT), JSON.stringify(report, null, 2) + "\n");
    console.log(`[tck] reporte → ${resolve(REPORT)}`);
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
