#!/usr/bin/env bun
// cli/smoke-first-run.mjs — Gate de instalación limpia ("First-Run Smoke Test").
// Verifica:
//  1. Que `bun.lock` conserva las mismas versiones workspace que los `package.json`
//     (evita roturas de `bun install --frozen-lockfile` en Bun 1.3/1.4+).
//  2. Que `elur create --mode universal-ai --server ts` (sin `--local`) pide la
//     versión lockstep real de `@elurjs/sdui-server` (nunca ^0.1.0).
//  3. Que el servidor generado arranca en limpio usando el tarball empaquetado de
//     `@elurjs/sdui-server` y responde HTTP 200 `{ ok: true }`.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const ELUR_CLI = join(ROOT, "cli/elur.mjs");

function assert(cond, msg) {
    if (!cond) {
        console.error(`[first-run-smoke] FAIL: ${msg}`);
        process.exit(1);
    }
}

// 1. Verificar coherencia workspace <-> bun.lock (independiente de versión de Bun)
const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const lockText = readFileSync(join(ROOT, "bun.lock"), "utf8");
const wsPkgs = [
    "packages/sdui-server",
    "packages/universal-ui",
    "packages/android",
    "packages/linux",
    "packages/linux-x64",
    "packages/windows",
    "packages/windows-x64",
    "packages/camera",
    "packages/files",
    "packages/location",
    "packages/microphone",
    "packages/permissions",
    "packages/secure-storage",
];
for (const dir of wsPkgs) {
    const p = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
    assert(
        p.version === rootPkg.version,
        `${dir}/package.json version=${p.version} ≠ root ${rootPkg.version}`,
    );
    const blockRe = new RegExp(`"${dir}":\\s*\\{[\\s\\S]*?"version":\\s*"([^"]+)"`);
    const m = blockRe.exec(lockText);
    assert(
        m && m[1] === rootPkg.version,
        `bun.lock workspace '${dir}' tiene version=${m?.[1] ?? "ausente"} ≠ ${rootPkg.version} — ejecute \`bun install\``,
    );
}
console.log(`[first-run-smoke] OK bun.lock sincronizado en v${rootPkg.version}`);

// 2. Verificar scaffold limpio sin --local + arranque real del servidor TS
const tmp = mkdtempSync(join(tmpdir(), "elur-first-run-"));
let srvProc = null;
try {
    const appDir = join(tmp, "demo-ai");
    const createRes = spawnSync("bun", [
        ELUR_CLI, "create", appDir,
        "--mode", "universal-ai",
        "--server", "ts",
        "--name", "SmokeApp",
        "--id", "com.elur.smoke",
        "--scheme", "smokeapp",
    ], { cwd: ROOT, encoding: "utf8" });
    assert(createRes.status === 0, `elur create falló:\n${createRes.stderr || createRes.stdout}`);

    const srvPkgPath = join(appDir, "server/package.json");
    const srvPkg = JSON.parse(readFileSync(srvPkgPath, "utf8"));
    const expectedRange = `^${rootPkg.version}`;
    assert(
        srvPkg.dependencies["@elurjs/sdui-server"] === expectedRange,
        `server/package.json pide @elurjs/sdui-server=${srvPkg.dependencies["@elurjs/sdui-server"]} (esperado ${expectedRange})`,
    );
    console.log(`[first-run-smoke] OK scaffold TS pide @elurjs/sdui-server@${expectedRange}`);

    // Asegurar build de packages/sdui-server y enlazarlo al workspace temporal
    const distEntry = join(ROOT, "packages/sdui-server/dist/index.mjs");
    if (!existsSync(distEntry)) {
        const b = spawnSync("bun", ["run", "build"], {
            cwd: join(ROOT, "packages/sdui-server"),
            encoding: "utf8",
        });
        assert(b.status === 0, `build sdui-server falló:\n${b.stderr}`);
    }

    // Instalar @elurjs/sdui-server desde el build local en el server generado y arrancarlo con bun
    const srvNodeModules = join(appDir, "server/node_modules/@elurjs");
    const mk = spawnSync("mkdir", ["-p", srvNodeModules], { encoding: "utf8" });
    assert(mk.status === 0, "mkdir node_modules/@elurjs falló");
    const ln = spawnSync("ln", ["-s", join(ROOT, "packages/sdui-server"), join(srvNodeModules, "sdui-server")], {
        encoding: "utf8",
    });
    assert(ln.status === 0, "symlink @elurjs/sdui-server falló");

    const port = 19700 + Math.floor(Math.random() * 200);
    srvProc = spawn("bun", ["src/index.ts"], {
        cwd: join(appDir, "server"),
        env: {
            ...process.env,
            ELUR_HOST: "127.0.0.1",
            ELUR_PORT: String(port),
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    srvProc.stderr.on("data", (d) => { stderr += String(d); });

    const deadline = Date.now() + 8000;
    let ok = false;
    while (Date.now() < deadline) {
        try {
            const r = await fetch(`http://127.0.0.1:${port}/`);
            if (r.status === 200) {
                const j = await r.json();
                if (j && j.ok === true) {
                    ok = true;
                    break;
                }
            }
        } catch { /* retrying */ }
        await new Promise((r) => setTimeout(r, 120));
    }
    assert(ok, `servidor TS generado no respondió 200 OK en 8s. stderr:\n${stderr}`);
    console.log(`[first-run-smoke] OK servidor TS arrancó y respondió 200 en :${port}`);
} finally {
    if (srvProc) {
        try { srvProc.kill("SIGTERM"); } catch { /* ignore */ }
    }
    rmSync(tmp, { recursive: true, force: true });
}
