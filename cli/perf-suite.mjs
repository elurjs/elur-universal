#!/usr/bin/env bun
// cli/perf-suite.mjs — Suite oficial de performance de Elur Universal (P1–P4, P8).
// Documentación y metodología: docs/PERFORMANCE-SUITE.md.
//
// Uso:
//   bun cli/perf-suite.mjs [--out docs/benchmarks/raw/<tag>] [--runs 5] [--skip-host]

import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cpus, freemem, hostname, platform, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
    A2UI_BASIC_CATALOG_V1,
    a11yRules,
    a2uiSigPayload,
    compileSduiSchema,
    createA2uiRenderer,
    createWasmOracle,
    irToOracleInput,
    layoutRules,
    parseOracleRects,
    renderWireframeSvg,
    SDUI_VERSION,
    sigPayload,
    verifyEnvelopeSignature,
} from "../src/sdui/index.ts";
import { createSduiGateway, toNodeHandler } from "../packages/sdui-server/src/index.ts";
import { createServer } from "node:http";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const args = process.argv.slice(2);
const flag = (n, def) => {
    const i = args.indexOf("--" + n);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const RUNS = Math.max(3, Number(flag("runs", "5")));
const SKIP_HOST = args.includes("--skip-host");
const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const dateStr = new Date().toISOString().slice(0, 10);
const outDir = resolve(ROOT, flag("out", `docs/benchmarks/raw/${dateStr}-perf-v${rootPkg.version}`));
mkdirSync(outDir, { recursive: true });

function stats(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const n = sorted.length;
    const pct = (p) => {
        if (n === 0) return 0;
        const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
        return round3(sorted[idx]);
    };
    const mean = n ? sorted.reduce((a, b) => a + b, 0) / n : 0;
    return {
        n,
        min: round3(sorted[0] ?? 0),
        p50: pct(50),
        p95: pct(95),
        p99: pct(99),
        max: round3(sorted[n - 1] ?? 0),
        mean: round3(mean),
    };
}

function round3(x) {
    return Math.round(x * 1000) / 1000;
}

function gitSha() {
    const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : "unknown";
}

function fileSizeKB(rel) {
    const p = join(ROOT, rel);
    return existsSync(p) ? round3(statSync(p).size / 1024) : null;
}

const envMeta = {
    version: rootPkg.version,
    commit: gitSha(),
    date: new Date().toISOString(),
    os: `${platform()} ${release()}`,
    host: hostname(),
    cpu: cpus()[0]?.model ?? "unknown",
    cores: cpus().length,
    ramGB: round3(totalmem() / (1024 ** 3)),
    freeRamGB: round3(freemem() / (1024 ** 3)),
    bun: typeof Bun !== "undefined" ? Bun.version : "node",
    runs: RUNS,
};

console.log(`[perf-suite] Elur Universal v${envMeta.version} (${envMeta.commit}) — ${envMeta.cpu} (${envMeta.cores} threads, ${envMeta.ramGB} GB RAM)`);

// ═══════════════════════════════════════════════════════════════════════════
// P1 — Runtime JS DOM-free (QuickJS-ng / Hermes) vía cli/run-bench.mjs
// ═══════════════════════════════════════════════════════════════════════════
console.log("[perf-suite] P1: Runtime JS DOM-free (run-bench.mjs)...");
const p1Out = join(outDir, "p1-js-runtime");
mkdirSync(p1Out, { recursive: true });
const p1Res = spawnSync("bun", [
    join(ROOT, "cli/run-bench.mjs"),
    "--runs", String(RUNS),
    "--no-gen",
    "--out", p1Out,
], { cwd: ROOT, encoding: "utf8" });

let p1 = { ok: false, error: p1Res.stderr || p1Res.stdout };
const p1JsonPath = join(p1Out, "bench-report.json");
if (p1Res.status === 0 && existsSync(p1JsonPath)) {
    const raw = JSON.parse(readFileSync(p1JsonPath, "utf8"));
    p1 = { ok: true, engines: raw.engines, summary: raw.summary ?? raw.aggregates ?? raw };
} else {
    console.warn("[perf-suite] P1 aviso:", (p1Res.stderr || p1Res.stdout).slice(0, 300));
}

// ═══════════════════════════════════════════════════════════════════════════
// P2 — Motor de Layout Taffy 0.14 (Native CLI vs WASM 426 KB)
// ═══════════════════════════════════════════════════════════════════════════
console.log("[perf-suite] P2: Motor de Layout Taffy 0.14 (Native CLI vs WASM)...");
const oracleBin = [
    join(ROOT, "native/layout-taffy/target/release/layout_oracle"),
    join(ROOT, "native/layout-oracle/prebuilt/linux-x64/layout_oracle"),
].find(existsSync);
const wasmPath = join(ROOT, "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm");
const wasmOracle = await createWasmOracle(readFileSync(wasmPath));

function buildGridStressProgram(count) {
    const lines = ["node root - display=grid,gridTemplateColumns=repeat(10, 1fr),gap=4,alignContent=start"];
    for (let i = 0; i < count; i++) {
        lines.push(`node c${i} root height=24`);
    }
    lines.push("layout root 1036 5000", "");
    return lines.join("\n");
}

function buildFlexStressProgram(count) {
    const lines = ["node root - flexDirection=column,padding=8,gap=4"];
    const rows = Math.floor(count / 10);
    for (let r = 0; r < rows; r++) {
        lines.push(`node r${r} root flexDirection=row,gap=4,height=32`);
        for (let c = 0; c < 9; c++) {
            lines.push(`node i${r}_${c} r${r} flexGrow=1,height=28`);
        }
    }
    lines.push("layout root 1000 5000", "");
    return lines.join("\n");
}

function loadCorpusPrograms() {
    const corpusDir = join(ROOT, "tests/layout/corpus");
    const files = readdirSync(corpusDir).filter((f) => f.endsWith(".json") && f !== "web-divergences.json").sort();
    const progs = [];
    for (const f of files) {
        const doc = JSON.parse(readFileSync(join(corpusDir, f), "utf8"));
        for (const c of doc.cases ?? []) {
            const lines = [];
            for (const n of c.nodes) {
                const props = Object.entries(n.style ?? {}).map(([k, v]) => `${k}=${v}`).join(",");
                lines.push(`node ${n.id} ${n.parent ?? "-"} ${props}`.trimEnd());
            }
            lines.push(`layout ${c.nodes[0].id} ${c.root.w} ${c.root.h}${c.root.dir ? " " + c.root.dir : ""}`, "");
            progs.push({ id: `${f}:${c.name}`, prog: lines.join("\n") });
        }
    }
    return progs;
}

const corpusProgs = loadCorpusPrograms();
const grid1kProg = buildGridStressProgram(1000);
const flex1kProg = buildFlexStressProgram(1000);

// Warmup WASM + verify 0.00 px CLI<->WASM drift across all corpus cases
let maxDriftPx = 0;
for (const cp of corpusProgs) {
    const wOut = wasmOracle.evalRaw(cp.prog);
    const cRes = spawnSync(oracleBin, [], { input: cp.prog, encoding: "utf8" });
    if (cRes.status !== 0) throw new Error(`CLI oracle failed on ${cp.id}`);
    const wRects = parseOracleRects(wOut);
    const cRects = parseOracleRects(cRes.stdout);
    for (const [k, wr] of Object.entries(wRects)) {
        const cr = cRects[k];
        if (!cr) throw new Error(`missing rect ${k} on ${cp.id}`);
        maxDriftPx = Math.max(
            maxDriftPx,
            Math.abs(wr.x - cr.x),
            Math.abs(wr.y - cr.y),
            Math.abs(wr.w - cr.w),
            Math.abs(wr.h - cr.h),
        );
    }
}

// Warmup stress
for (let i = 0; i < 3; i++) {
    wasmOracle.evalRaw(grid1kProg);
    wasmOracle.evalRaw(flex1kProg);
}

const benchWasm = (prog, iters = 30) => {
    const samples = [];
    for (let i = 0; i < iters; i++) {
        const t0 = performance.now();
        const out = wasmOracle.evalRaw(prog);
        const dt = performance.now() - t0;
        if (!out.includes("root 0.00 0.00")) throw new Error("invalid wasm output");
        samples.push(dt);
    }
    return stats(samples);
};

const benchCli = (prog, iters = 10) => {
    const samples = [];
    for (let i = 0; i < iters; i++) {
        const t0 = performance.now();
        const r = spawnSync(oracleBin, [], { input: prog, encoding: "utf8" });
        const dt = performance.now() - t0;
        if (r.status !== 0 || !r.stdout.includes("root 0.00 0.00")) throw new Error("invalid cli output");
        samples.push(dt);
    }
    return stats(samples);
};

// Corpus total time in WASM (all 43 cases sequential)
const corpusWasmSamples = [];
for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    for (const cp of corpusProgs) wasmOracle.evalRaw(cp.prog);
    corpusWasmSamples.push(performance.now() - t0);
}

const grid1kWasm = benchWasm(grid1kProg, 30);
const flex1kWasm = benchWasm(flex1kProg, 30);
const grid1kCli = benchCli(grid1kProg, 10);
const flex1kCli = benchCli(flex1kProg, 10);

const p2 = {
    engine: wasmOracle.engineName,
    abiVersion: wasmOracle.abiVersion,
    supportsGrid: wasmOracle.supportsGrid,
    corpusCases: corpusProgs.length,
    maxCliWasmDriftPx: round3(maxDriftPx),
    corpusAllWasmMs: stats(corpusWasmSamples),
    grid1000WasmMs: grid1kWasm,
    grid1000WasmNodesPerSec: Math.round(1001 / (grid1kWasm.p50 / 1000)),
    flex1000WasmMs: flex1kWasm,
    flex1000WasmNodesPerSec: Math.round(1001 / (flex1kWasm.p50 / 1000)),
    grid1000CliSubprocessMs: grid1kCli,
    flex1000CliSubprocessMs: flex1kCli,
};

// ═══════════════════════════════════════════════════════════════════════════
// P3 — Pipeline SDUI / A2UI AI-Native (Crypto v2, O(1) patch, Schemas,
//      sdui_verify + WCAG AA + SVG, Gateway HTTP TS & Python)
// ═══════════════════════════════════════════════════════════════════════════
console.log("[perf-suite] P3: Pipeline SDUI / A2UI AI-Native (Crypto, O(1), Schemas, Verify, Gateways)...");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pubX = publicKey.export({ format: "jwk" }).x;
const sampleEnv = {
    sdui: SDUI_VERSION,
    aud: "com.elur.perf",
    docId: "dashboard",
    seq: 1,
    etag: "dashboard@1",
    doc: {
        root: {
            type: "column",
            id: "root",
            style: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12, padding: 16, backgroundColor: "#ffffff" },
            children: Array.from({ length: 12 }, (_, i) => ({
                type: "column",
                id: `card_${i}`,
                style: { padding: 12, backgroundColor: "#f4f6f8", borderRadius: 8 },
                children: [
                    { type: "text", id: `t_${i}`, text: `KPI #${i + 1}`, style: { color: "#111827", fontSize: 16, fontWeight: "bold" } },
                    { type: "button", id: `b_${i}`, text: "Abrir", style: { minHeight: 44, minWidth: 80, color: "#ffffff", backgroundColor: "#1d4ed8" } },
                ],
            })),
        },
    },
};

const verifyEd = (payload, sig) =>
    cryptoVerify(null, Buffer.from(payload, "utf8"), publicKey, Buffer.from(sig.sig, "base64url"));

// Warmup Crypto
for (let i = 0; i < 10; i++) {
    const p = sigPayload(sampleEnv);
    const sig = cryptoSign(null, Buffer.from(p, "utf8"), privateKey).toString("base64url");
    await verifyEnvelopeSignature({ ...sampleEnv, sig: { alg: "ed25519", kid: "app", key: pubX, sig } }, verifyEd, [pubX]);
}

const signSamples = [];
const verifySamples = [];
let signedSample = null;
for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    const p = sigPayload(sampleEnv);
    const sig = cryptoSign(null, Buffer.from(p, "utf8"), privateKey).toString("base64url");
    signSamples.push(performance.now() - t0);
    signedSample = { ...sampleEnv, sig: { alg: "ed25519", kid: "app", key: pubX, sig } };

    const t1 = performance.now();
    const v = await verifyEnvelopeSignature(signedSample, verifyEd, [pubX]);
    verifySamples.push(performance.now() - t1);
    if (!v.ok) throw new Error("verifyEnvelopeSignature failed in P3");
}

// O(1) updateDataModel scaling at 100 / 1,000 / 10,000 fields
function benchDataModelO1(fieldCount) {
    const dataModel = {};
    for (let i = 0; i < fieldCount; i++) dataModel[`k${i}`] = i;
    const renderer = createA2uiRenderer();
    renderer.apply({
        version: "1.0",
        createSurface: {
            surfaceId: "s",
            catalogId: A2UI_BASIC_CATALOG_V1,
            dataModel,
            components: [
                { id: "root", component: "Column", children: ["t0"] },
                { id: "t0", component: "Text", text: { "@path": "/k0" } },
            ],
        },
    });
    for (let i = 0; i < 5; i++) {
        renderer.apply({ version: "1.0", updateDataModel: { surfaceId: "s", path: "/k0", value: i } });
    }
    const samples = [];
    for (let i = 0; i < 50; i++) {
        const t0 = performance.now();
        renderer.apply({ version: "1.0", updateDataModel: { surfaceId: "s", path: "/k0", value: i + 100 } });
        samples.push(performance.now() - t0);
    }
    return stats(samples);
}

// compileSduiSchema across all 4 providers
const schemaBench = {};
for (const fmt of ["openai", "gemini", "anthropic", "gbnf"]) {
    compileSduiSchema({ format: fmt, version: "1.0", profile: "compact" });
    const samples = [];
    for (let i = 0; i < 30; i++) {
        const t0 = performance.now();
        compileSduiSchema({ format: fmt, version: "1.0", profile: "compact" });
        samples.push(performance.now() - t0);
    }
    schemaBench[fmt] = stats(samples);
}

// Full sdui_verify loop: irToOracleInput -> Taffy WASM -> layoutRules + a11yRules (WCAG AA) -> wireframe SVG
const verifyLoopSamples = [];
for (let i = 0; i < 5; i++) {
    const inp = irToOracleInput(sampleEnv.doc.root, {}, { w: 390, h: 844 });
    const rects = parseOracleRects(wasmOracle.evalRaw(inp.lines.join("\n") + "\n"));
    layoutRules(inp.nodes, rects, { w: 390, h: 844 });
    a11yRules(inp.nodes, rects);
}
for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    const inp = irToOracleInput(sampleEnv.doc.root, {}, { w: 390, h: 844 });
    const rects = parseOracleRects(wasmOracle.evalRaw(inp.lines.join("\n") + "\n"));
    layoutRules(inp.nodes, rects, { w: 390, h: 844 });
    a11yRules(inp.nodes, rects);
    renderWireframeSvg(
        inp.nodes.map((n) => ({
            id: n.id,
            type: n.type,
            x: rects[n.id]?.x ?? 0,
            y: rects[n.id]?.y ?? 0,
            w: rects[n.id]?.w ?? 0,
            h: rects[n.id]?.h ?? 0,
            text: n.text,
        })),
        { w: 390, h: 844 },
    );
    verifyLoopSamples.push(performance.now() - t0);
}

// HTTP Gateway throughput: @elurjs/sdui-server (TS) and elur-sdui-server (Python)
async function benchHttpServe(baseUrl, nReq = 200) {
    const payload = JSON.stringify({ doc: "dashboard", profile: { platform: "web", ir: 10, sdui: SDUI_VERSION } });
    // Warmup
    for (let i = 0; i < 10; i++) {
        const r = await fetch(`${baseUrl}/serve`, { method: "POST", headers: { "content-type": "application/json" }, body: payload });
        if (r.status !== 200) throw new Error(`warmup /serve status=${r.status}`);
    }
    const samples = [];
    const tAll0 = performance.now();
    for (let i = 0; i < nReq; i++) {
        const t0 = performance.now();
        const r = await fetch(`${baseUrl}/serve`, { method: "POST", headers: { "content-type": "application/json" }, body: payload });
        await r.text();
        samples.push(performance.now() - t0);
        if (r.status !== 200) throw new Error(`/serve status=${r.status}`);
    }
    const totalMs = performance.now() - tAll0;
    return {
        requests: nReq,
        reqPerSec: Math.round(nReq / (totalMs / 1000)),
        latencyMs: stats(samples),
    };
}

// TS Gateway
const tsGw = createSduiGateway({ appId: "com.elur.perf", publicKey: pubX, requireSig: true });
await tsGw.publishEnvelope("dashboard", signedSample);
const tsPort = 19910 + Math.floor(Math.random() * 40);
const tsSrv = createServer(toNodeHandler(tsGw));
await new Promise((res) => tsSrv.listen(tsPort, "127.0.0.1", res));
let tsHttpBench = null;
try {
    tsHttpBench = await benchHttpServe(`http://127.0.0.1:${tsPort}`, 200);
} finally {
    tsSrv.close();
}

// Python Gateway
let pyHttpBench = null;
const pyCheck = spawnSync("python3", ["-c", "import cryptography"], { encoding: "utf8" });
if (pyCheck.status === 0) {
    const pyPort = 19960 + Math.floor(Math.random() * 30);
    const pyProc = spawn("python3", [
        "-m", "elur_sdui_server",
        "--host", "127.0.0.1",
        "--port", String(pyPort),
        "--aud", "com.elur.perf",
        "--pubkey", pubX,
        "--require-sig",
    ], {
        cwd: join(ROOT, "server-sdks/python"),
        env: { ...process.env, PYTHONPATH: join(ROOT, "server-sdks/python") },
        stdio: ["ignore", "pipe", "pipe"],
    });
    try {
        const base = `http://127.0.0.1:${pyPort}`;
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
            try {
                const r = await fetch(`${base}/`);
                if (r.status === 200) break;
            } catch { /* wait */ }
            await new Promise((r) => setTimeout(r, 80));
        }
        const pubRes = await fetch(`${base}/publish`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: "sdui", doc: "dashboard", envelope: signedSample }),
        });
        if (pubRes.status !== 200) throw new Error(`py publish status=${pubRes.status}`);
        pyHttpBench = await benchHttpServe(base, 200);
    } finally {
        pyProc.kill("SIGTERM");
    }
}

const p3 = {
    ed25519SignMs: stats(signSamples),
    ed25519SignOpsPerSec: Math.round(1000 / stats(signSamples).p50),
    ed25519VerifyMs: stats(verifySamples),
    ed25519VerifyOpsPerSec: Math.round(1000 / stats(verifySamples).p50),
    updateDataModelO1Ms: {
        fields100: benchDataModelO1(100),
        fields1000: benchDataModelO1(1000),
        fields10000: benchDataModelO1(10000),
    },
    compileSchemaMs: schemaBench,
    sduiVerifyFullLoopMs: stats(verifyLoopSamples),
    gatewayHttpServe: {
        tsSdk: tsHttpBench,
        pythonSdk: pyHttpBench,
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// P4 — Host Nativo Linux GTK4 (`elur-linux`)
// ═══════════════════════════════════════════════════════════════════════════
let p4Linux = { skipped: SKIP_HOST };
const linuxBin = join(ROOT, "packages/linux-x64/bin/elur-linux");
if (!SKIP_HOST && existsSync(linuxBin)) {
    console.log("[perf-suite] P4-Linux: Host nativo GTK4 (elur-linux cold start, RSS/PSS, CPU)...");
    // Asegurar bundles generados para ejemplo real (mareas o generated/)
    const genDir = join(ROOT, "generated");
    if (!existsSync(join(genDir, "elurApp.js"))) {
        spawnSync("bun", ["run", "gen:all"], { cwd: ROOT, stdio: "inherit" });
    }
    const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
    const hasXvfb = spawnSync("which", ["xvfb-run"], { encoding: "utf8" }).status === 0;
    const launchCmd = (extraArgs) => {
        const baseArgs = ["--dir", genDir, "--app", "elurApp.js", "--width", "390", "--height", "844", ...extraArgs];
        if (!hasDisplay && hasXvfb) {
            return ["xvfb-run", ["-a", linuxBin, ...baseArgs]];
        }
        return [linuxBin, baseArgs];
    };

    const readProcMemMB = (pid) => {
        try {
            const smaps = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
            const rss = Number(/Rss:\s+(\d+)\s+kB/.exec(smaps)?.[1] ?? 0) / 1024;
            const pss = Number(/Pss:\s+(\d+)\s+kB/.exec(smaps)?.[1] ?? 0) / 1024;
            return { rssMB: round3(rss), pssMB: round3(pss) };
        } catch {
            try {
                const st = readFileSync(`/proc/${pid}/status`, "utf8");
                const rss = Number(/VmRSS:\s+(\d+)\s+kB/.exec(st)?.[1] ?? 0) / 1024;
                return { rssMB: round3(rss), pssMB: null };
            } catch {
                return { rssMB: null, pssMB: null };
            }
        }
    };

    const ttffSamples = [];
    const rssSamples = [];
    const pssSamples = [];

    for (let r = 0; r < RUNS; r++) {
        const [cmd, cmdArgs] = launchCmd(["--trace"]);
        const t0 = performance.now();
        const child = spawn(cmd, cmdArgs, {
            cwd: ROOT,
            env: { ...process.env, GDK_BACKEND: process.env.WAYLAND_DISPLAY ? "wayland,x11" : "x11" },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let firstTraceMs = null;
        let mem = { rssMB: null, pssMB: null };
        await new Promise((resolveRun) => {
            const timer = setTimeout(() => {
                try { child.kill("SIGTERM"); } catch { /* ignore */ }
                resolveRun();
            }, 8000);
            const onData = (buf) => {
                const text = String(buf);
                if (firstTraceMs === null && (text.includes("[rect] id=2") || text.includes("[rect] id=3"))) {
                    firstTraceMs = performance.now() - t0;
                    // Esperar 250ms para estabilizar memoria post-mount y leer /proc/<pid>
                    setTimeout(() => {
                        mem = readProcMemMB(child.pid);
                        clearTimeout(timer);
                        try { child.kill("SIGTERM"); } catch { /* ignore */ }
                        resolveRun();
                    }, 250);
                }
            };
            child.stdout.on("data", onData);
            child.stderr.on("data", onData);
            child.on("exit", () => {
                clearTimeout(timer);
                resolveRun();
            });
        });
        if (firstTraceMs !== null) {
            ttffSamples.push(firstTraceMs);
            if (mem.rssMB !== null) rssSamples.push(mem.rssMB);
            if (mem.pssMB !== null) pssSamples.push(mem.pssMB);
        }
    }

    p4Linux = {
        binary: "packages/linux-x64/bin/elur-linux",
        display: hasDisplay ? (process.env.WAYLAND_DISPLAY ? "wayland" : "x11") : (hasXvfb ? "xvfb" : "none"),
        coldStartTtffMs: ttffSamples.length ? stats(ttffSamples) : null,
        rssMB: rssSamples.length ? stats(rssSamples) : null,
        pssMB: pssSamples.length ? stats(pssSamples) : null,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// P8 — Huella de Artefactos y Binarios
// ═══════════════════════════════════════════════════════════════════════════
const p8 = {
    elurLinuxKB: fileSizeKB("packages/linux-x64/bin/elur-linux"),
    elurWindowsExeKB: fileSizeKB("packages/windows-x64/bin/elur-windows.exe"),
    windowsBootstrapDllKB: fileSizeKB("packages/windows-x64/bin/Microsoft.WindowsAppRuntime.Bootstrap.dll"),
    layoutOracleWasmKB: fileSizeKB("native/layout-oracle/prebuilt/wasm/layout_oracle.wasm"),
    layoutOracleLinuxKB: fileSizeKB("native/layout-oracle/prebuilt/linux-x64/layout_oracle"),
    layoutOracleWinKB: fileSizeKB("native/layout-oracle/prebuilt/windows-x64/layout_oracle.exe"),
    layoutOracleDarwinArm64KB: fileSizeKB("native/layout-oracle/prebuilt/darwin-arm64/layout_oracle"),
    layoutOracleDarwinX64KB: fileSizeKB("native/layout-oracle/prebuilt/darwin-x64/layout_oracle"),
    taffyAndroidArm64LibKB: fileSizeKB("targets/android/app/src/main/cpp/taffy-libs/arm64-v8a/libelur_layout_taffy.a"),
    sduiServerDistKB: fileSizeKB("packages/sdui-server/dist/index.mjs"),
};

const report = { env: envMeta, P1: p1, P2: p2, P3: p3, P4_linux: p4Linux, P8: p8 };
const outJson = join(outDir, "linux-perf.json");
writeFileSync(outJson, JSON.stringify(report, null, 2) + "\n");
console.log(`[perf-suite] Listo → ${outJson}`);
console.log(JSON.stringify({ P2: p2, P3_summary: {
    signMs: p3.ed25519SignMs.p50,
    verifyMs: p3.ed25519VerifyMs.p50,
    o1_10kMs: p3.updateDataModelO1Ms.fields10000.p50,
    sduiVerifyMs: p3.sduiVerifyFullLoopMs.p50,
    tsServeRps: p3.gatewayHttpServe.tsSdk?.reqPerSec,
    pyServeRps: p3.gatewayHttpServe.pythonSdk?.reqPerSec,
}, P4_linux: p4Linux, P8: p8 }, null, 2));
