// @vitest-environment node
// Fase 2 (ADR-0230, ADR-0231, ADR-0232):
// - spec/catalog.v1.json fuente única de verdad
// - Server TCK (GW-T1/GW-T2/GW-T3) certificando:
//     1) @elurjs/sdui-server (TS/JS Web-Standard SDK)
//     2) github.com/elurjs/elur-sdui-go (Go SDK vía scaffold `elur create --server go`)
//     3) CLI `elur sdui gateway`
// - Scaffolds `elur create --mode universal-ai --server go|ts|js`
// - yoga_oracle C ABI + CLI 0.0 px parity

import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createWasmOracle } from "../../src/sdui/index";
import {
    createPemSigner, createSduiGateway, toNodeHandler,
} from "../../packages/sdui-server/src/index";
import { runServerTck } from "../../cli/tck-server.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ELUR_CLI = join(ROOT, "cli/elur.mjs");
const GO_BIN = existsSync("/usr/local/go/bin/go") ? "/usr/local/go/bin/go" : "go";

async function getFreePort(): Promise<number> {
    return new Promise((res, rej) => {
        const s = createNetServer();
        s.unref();
        s.on("error", rej);
        s.listen(0, "127.0.0.1", () => {
            const addr = s.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            s.close(() => res(port));
        });
    });
}

async function waitHealth(url: string, timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const r = await fetch(url);
            if (r.ok) return;
        } catch {
            // esperando bind
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timeout esperando ${url}`);
}

describe("Fase 2 — Gateway Spec, catalog.v1.json, SDKs TS/JS & Go, Server TCK y Scaffolds", () => {
    const dirs: string[] = [];
    const procs: ChildProcess[] = [];
    const servers: Server[] = [];

    afterEach(async () => {
        for (const p of procs.splice(0)) {
            try { p.kill("SIGTERM"); } catch { }
        }
        for (const s of servers.splice(0)) {
            await new Promise<void>((r) => s.close(() => r()));
        }
        for (const d of dirs.splice(0)) {
            rmSync(d, { recursive: true, force: true });
        }
    });

    it("G1: spec/catalog.v1.json sincronizado y contiene versiones, dominios y catálogo A2UI/SDUI", () => {
        const chk = spawnSync("bun", [join(ROOT, "cli/gen-catalog-spec.mjs"), "--check"], {
            cwd: ROOT,
            encoding: "utf8",
        });
        expect(chk.status).toBe(0);
        const spec = JSON.parse(readFileSync(join(ROOT, "spec/catalog.v1.json"), "utf8"));
        expect(spec.versions.gateway).toBe(1);
        expect(spec.versions.sdui).toBe(2);
        expect(spec.crypto.domains.sduiEnvelopeV2).toBe("elur.sdui.envelope.v2\0");
        expect(spec.elements.column).toBeDefined();
        expect(spec.a2ui.components).toContain("Button");
        expect(spec.expr.ops).toContain("formatNumber");
    });

    it("G4 + G1: @elurjs/sdui-server (TS/JS SDK) pasa el Server TCK completo (GW-T1 + GW-T2 + GW-T3)", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-sdk-ts-"));
        dirs.push(dir);
        const keyPfx = join(dir, "app");
        expect(spawnSync("bun", [ELUR_CLI, "sdui", "keygen", "--out", keyPfx], {
            cwd: ROOT,
        }).status).toBe(0);

        const pem = readFileSync(`${keyPfx}.key`, "utf8");
        const pub = readFileSync(`${keyPfx}.pub`, "utf8").trim();
        const signer = await createPemSigner(pem, "app");
        let hookCalled = false;

        const gw = createSduiGateway({
            appId: "com.elur.tck.ts",
            publicKey: pub,
            requireSig: true,
            signer,
            authToken: "ts-tck-token",
            corsOrigins: "*",
        });
        gw.onAction("a2ui.action", () => { hookCalled = true; });

        const srv = createServer(toNodeHandler(gw));
        servers.push(srv);
        await new Promise<void>((resolveListen) => srv.listen(0, "127.0.0.1", resolveListen));
        const addr = srv.address() as { port: number };
        const url = `http://127.0.0.1:${addr.port}`;

        const report = await runServerTck({
            url,
            tier: "GW-T3",
            keyFile: `${keyPfx}.key`,
            authToken: "ts-tck-token",
            aud: "com.elur.tck.ts",
            verifyTools: true,
        });
        expect(report.failed).toBe(0);
        expect(report.ok).toBe(true);
        expect(report.passed).toBeGreaterThanOrEqual(22);
        expect(hookCalled).toBe(true);
    }, 20000);

    it("G3 + G4 + G1: elur create --mode universal-ai --server go genera workspace y el servidor Go pasa el Server TCK GW-T3", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-ws-go-"));
        dirs.push(dir);
        const wsDir = join(dir, "mi-app-go");
        const res = spawnSync("bun", [
            ELUR_CLI, "create", wsDir,
            "--mode", "universal-ai",
            "--server", "go",
            "--id", "com.elur.gotck",
            "--local",
        ], { cwd: ROOT, encoding: "utf8" });
        expect(res.status).toBe(0);

        expect(existsSync(join(wsDir, "elur.workspace.json"))).toBe(true);
        expect(existsSync(join(wsDir, "contracts/policy.json"))).toBe(true);
        expect(existsSync(join(wsDir, "contracts/catalog.custom.json"))).toBe(true);
        expect(existsSync(join(wsDir, "contracts/keys/app.pub"))).toBe(true);
        expect(existsSync(join(wsDir, "app/src/app.ts"))).toBe(true);
        expect(existsSync(join(wsDir, "server/cmd/server/main.go"))).toBe(true);

        const goCheck = spawnSync(GO_BIN, ["version"], { encoding: "utf8" });
        const goVerMatch = /go1\.(\d+)/.exec(goCheck.stdout || "");
        if (goCheck.status !== 0 || !goVerMatch || Number(goVerMatch[1]) < 23) {
            return;
        }
        const port = await getFreePort();
        const goErr: string[] = [];
        const goProc = spawn(GO_BIN, ["run", "./cmd/server"], {
            cwd: join(wsDir, "server"),
            env: {
                ...process.env,
                ELUR_ADDR: `127.0.0.1:${port}`,
                ELUR_PUBLISH_TOKEN: "go-tck-token",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        goProc.stderr?.on("data", (d) => goErr.push(String(d)));
        procs.push(goProc);
        const url = `http://127.0.0.1:${port}`;
        try {
            await waitHealth(`${url}/`, 45000);
        } catch (e) {
            throw new Error(`${(e as Error).message} — stderr: ${goErr.join("")}`);
        }

        const report = await runServerTck({
            url,
            tier: "GW-T3",
            keyFile: join(wsDir, "contracts/keys/app.key"),
            authToken: "go-tck-token",
            aud: "com.elur.gotck",
        });
        expect(report.failed).toBe(0);
        expect(report.ok).toBe(true);
        expect(report.passed).toBeGreaterThanOrEqual(15);
    }, 60000);

    it("G3: elur create --mode universal-ai --server ts y --server js generan workspaces completos", () => {
        for (const lang of ["ts", "js"] as const) {
            const dir = mkdtempSync(join(tmpdir(), `elur-ws-${lang}-`));
            dirs.push(dir);
            const wsDir = join(dir, `app-${lang}`);
            const r = spawnSync("bun", [
                ELUR_CLI, "create", wsDir,
                "--mode", "universal-ai",
                "--server", lang,
                "--local",
            ], { cwd: ROOT, encoding: "utf8" });
            expect(r.status).toBe(0);
            const ws = JSON.parse(readFileSync(join(wsDir, "elur.workspace.json"), "utf8"));
            expect(ws.server.lang).toBe(lang);
            const ext = lang === "ts" ? "ts" : "mjs";
            expect(existsSync(join(wsDir, `server/src/index.${ext}`))).toBe(true);
            expect(existsSync(join(wsDir, `server/src/surfaces.${ext}`))).toBe(true);
            expect(existsSync(join(wsDir, `server/src/agent.${ext}`))).toBe(true);
            expect(existsSync(join(wsDir, "app/src/app.ts"))).toBe(true);
            const wsRootPkg = JSON.parse(readFileSync(join(wsDir, "package.json"), "utf8"));
            expect(wsRootPkg.scripts["dev:server"]).toMatch(/^cd server && /);
            expect(wsRootPkg.devDependencies["@elurjs/universal"]).toBeTruthy();
        }

        // Regresión: sin --local, server/package.json debe pedir @elurjs/sdui-server@^<pkgVersion> (nunca ^0.1.0)
        const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
        const prodParent = mkdtempSync(join(tmpdir(), "elur-ws-npm-"));
        dirs.push(prodParent);
        const prodDir = join(prodParent, "ws-ts-npm");
        const prodRes = spawnSync("bun", [
            ELUR_CLI, "create", prodDir,
            "--mode", "universal-ai",
            "--server", "ts",
            "--name", "NpmTest",
            "--id", "com.elur.npmtest",
            "--scheme", "npmtest",
        ], { cwd: ROOT, encoding: "utf8" });
        expect(prodRes.status).toBe(0);
        const prodRootPkg = JSON.parse(readFileSync(join(prodDir, "package.json"), "utf8"));
        expect(prodRootPkg.workspaces).toEqual(["app", "server"]);
        expect(prodRootPkg.devDependencies["@elurjs/universal"]).toBe(`^${rootPkg.version}`);
        const srvPkg = JSON.parse(readFileSync(join(prodDir, "server/package.json"), "utf8"));
        expect(srvPkg.dependencies["@elurjs/sdui-server"]).toBe(`^${rootPkg.version}`);
        expect(srvPkg.dependencies["@elurjs/sdui-server"]).not.toBe("^0.1.0");
        expect(srvPkg.devDependencies.tsx).toBe("^4.23.13");
        expect(srvPkg.devDependencies.typescript).toBe("^7.0.2");
        expect(srvPkg.devDependencies["@types/node"]).toBe("^22.0.0");
    });

    it("G1: CLI `elur sdui tck-server` certifica al gateway CLI en GW-T2", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-cli-tck-"));
        dirs.push(dir);
        const keyPfx = join(dir, "cli");
        expect(spawnSync("bun", [ELUR_CLI, "sdui", "keygen", "--out", keyPfx], {
            cwd: ROOT,
        }).status).toBe(0);

        const port = await getFreePort();
        const gw = spawn("bun", [
            ELUR_CLI, "sdui", "gateway",
            "--port", String(port),
            "--pubkey", `${keyPfx}.pub`,
            "--require-sig",
            "--aud", "com.elur.clitck",
            "--auth-token", "cli-tck-tok",
        ], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
        procs.push(gw);
        const url = `http://127.0.0.1:${port}`;
        await waitHealth(`${url}/`, 8000);

        const reportFile = join(dir, "server-tck-report.json");
        const tck = spawnSync("bun", [
            ELUR_CLI, "sdui", "tck-server",
            "--url", url,
            "--tier", "GW-T2",
            "--key", `${keyPfx}.key`,
            "--auth-token", "cli-tck-tok",
            "--aud", "com.elur.clitck",
            "--out", reportFile,
        ], { cwd: ROOT, encoding: "utf8" });
        expect(tck.status).toBe(0);
        const rep = JSON.parse(readFileSync(reportFile, "utf8"));
        expect(rep.ok).toBe(true);
        expect(rep.failed).toBe(0);
    }, 20000);

    it("G2: layout_oracle CLI reentrante, librería compartida C-ABI y layout_oracle.wasm con paridad 0.0 px", async () => {
        const bin = [
            join(ROOT, "native/layout-oracle/prebuilt/linux-x64/layout_oracle"),
            join(ROOT, "native/layout-taffy/target/release/layout_oracle"),
            join(ROOT, "native/layout-oracle/build/yoga_oracle"),
        ].find((p) => existsSync(p))!;
        const so = [
            join(ROOT, "native/layout-taffy/target/release/libelur_layout_taffy.so"),
            join(ROOT, "native/layout-oracle/build/libelur_oracle.so"),
        ].find((p) => existsSync(p))!;
        const wasmPath = [
            join(ROOT, "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm"),
            join(ROOT, "native/layout-oracle/prebuilt/wasm/yoga_oracle.wasm"),
        ].find((p) => existsSync(p))!;
        expect(bin && existsSync(bin)).toBe(true);
        expect(existsSync(join(ROOT, "native/layout/elur_layout.h"))).toBe(true);
        if (existsSync(join(ROOT, "native/layout-taffy/target/release"))) {
            expect(so && existsSync(so)).toBe(true);
        }
        const prog = [
            "node root - flexDirection=column,padding=16,gap=8",
            "node a root height=40",
            "node b root flexGrow=1",
            "layout root 390 844",
            "",
        ].join("\n");
        const r = spawnSync(bin, [], { input: prog, encoding: "utf8" });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("root 0.00 0.00 390.00 844.00");
        expect(r.stdout).toContain("a 16.00 16.00 358.00 40.00");
        expect(r.stdout).toContain("b 16.00 64.00 358.00 764.00");
        if (wasmPath && existsSync(wasmPath)) {
            const wasmOracle = await createWasmOracle(readFileSync(wasmPath));
            expect(wasmOracle.abiVersion).toBeGreaterThanOrEqual(1);
            expect(wasmOracle.evalRaw(prog)).toBe(r.stdout);
        }
    });

    it("G3-Py: elur create --mode universal-ai --server py genera workspace y server-sdks/python pasa el Server TCK GW-T3 completo", async () => {
        const pyCheck = spawnSync("python3", ["-c", "import cryptography"], { encoding: "utf8" });
        if (pyCheck.status !== 0) return; // Entorno sin Python cryptography

        const dir = mkdtempSync(join(tmpdir(), "elur-ws-py-"));
        dirs.push(dir);
        const wsDir = join(dir, "app-py");
        const r = spawnSync("bun", [
            ELUR_CLI, "create", wsDir,
            "--mode", "universal-ai",
            "--server", "py",
            "--name", "PyTckApp",
            "--id", "com.elur.pytck",
            "--scheme", "pytck",
            "--local",
        ], { cwd: ROOT, encoding: "utf8" });
        expect(r.status).toBe(0);
        expect(existsSync(join(wsDir, "server/src/main.py"))).toBe(true);
        expect(existsSync(join(wsDir, "contracts/keys/app.key"))).toBe(true);

        const port = await getFreePort();
        const pySrv = spawn("python3", ["src/main.py"], {
            cwd: join(wsDir, "server"),
            env: {
                ...process.env,
                ELUR_HOST: "127.0.0.1",
                ELUR_PORT: String(port),
                ELUR_PUBLISH_TOKEN: "py-tck-tok",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        procs.push(pySrv);
        const url = `http://127.0.0.1:${port}`;
        await waitHealth(`${url}/`, 8000);

        const rep = await runServerTck({
            url,
            tier: "GW-T3",
            keyFile: join(wsDir, "contracts/keys/app.key"),
            authToken: "py-tck-tok",
            aud: "com.elur.pytck",
        });
        expect(rep.failed, JSON.stringify(rep.checks.filter((c: { ok: boolean }) => !c.ok))).toBe(0);
        expect(rep.ok).toBe(true);
        expect(rep.passed).toBeGreaterThanOrEqual(14);
    }, 25000);
});
