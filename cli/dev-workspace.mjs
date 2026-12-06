#!/usr/bin/env node
// cli/dev-workspace.mjs — comando `dev` unificado para workspaces `--mode universal-ai`
// y `--mode hybrid` (ADR-0242): arranca `dev:server` y `dev:app` en paralelo con logs
// prefijados `[server]` / `[app]`, reinicio limpio al cambiar archivos del servidor
// (cuando no es `tsx watch`) y cierre coordinado en SIGINT/SIGTERM.

import { existsSync, readFileSync, watch } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const cwd = process.cwd();
const wsFile = join(cwd, "elur.workspace.json");
const pkgFile = join(cwd, "package.json");

if (!existsSync(wsFile) || !existsSync(pkgFile)) {
    console.error("[elur dev-workspace] ejecuta este comando en la raíz de un workspace Elur (con elur.workspace.json)");
    process.exit(1);
}

const ws = JSON.parse(readFileSync(wsFile, "utf8"));
const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
const scripts = pkg.scripts ?? {};

const useBun = typeof process.versions?.bun === "string" ||
    String(process.env.npm_config_user_agent ?? "").includes("bun");
const pmBin = useBun ? "bun" : "npm";
const pmArgs = (script) => ["run", script];

const C_RESET = "\x1b[0m";
const C_CYAN = "\x1b[36m";
const C_GREEN = "\x1b[32m";
const C_YELLOW = "\x1b[33m";

function prefixStream(stream, label, color) {
    let buf = "";
    stream.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
            if (line.length > 0) {
                process.stdout.write(`${color}[${label}]${C_RESET} ${line}\n`);
            }
        }
    });
    stream.on("end", () => {
        if (buf.length > 0) {
            process.stdout.write(`${color}[${label}]${C_RESET} ${buf}\n`);
            buf = "";
        }
    });
}

let serverProc = null;
let appProc = null;
let shuttingDown = false;
let restartingServer = false;

function startServer() {
    if (!scripts["dev:server"]) return;
    serverProc = spawn(pmBin, pmArgs("dev:server"), {
        cwd,
        env: { ...process.env, FORCE_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
    });
    prefixStream(serverProc.stdout, "server", C_CYAN);
    prefixStream(serverProc.stderr, "server", C_YELLOW);
    serverProc.on("exit", (code, sig) => {
        if (shuttingDown || restartingServer) return;
        process.stdout.write(
            `${C_YELLOW}[server]${C_RESET} salió (code=${code ?? "null"} sig=${sig ?? "none"})\n`,
        );
    });
}

function startApp() {
    if (!scripts["dev:app"]) return;
    appProc = spawn(pmBin, pmArgs("dev:app"), {
        cwd,
        env: { ...process.env, FORCE_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
    });
    prefixStream(appProc.stdout, "app", C_GREEN);
    prefixStream(appProc.stderr, "app", C_YELLOW);
    appProc.on("exit", (code, sig) => {
        if (shuttingDown) return;
        process.stdout.write(
            `${C_YELLOW}[app]${C_RESET} salió (code=${code ?? "null"} sig=${sig ?? "none"})\n`,
        );
    });
}

function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const w of watchers) {
        try { w.close(); } catch {}
    }
    for (const p of [serverProc, appProc]) {
        if (p && !p.killed) {
            try { p.kill("SIGTERM"); } catch {}
        }
    }
    setTimeout(() => process.exit(code), 150);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

const watchers = [];
const serverDir = resolve(cwd, ws.server?.dir ?? "server");
const watchDirs = [join(serverDir, "src"), join(serverDir, "cmd"), join(serverDir, "internal")]
    .filter((d) => existsSync(d));

let restartTimer = null;
for (const dir of watchDirs) {
    try {
        const w = watch(dir, { recursive: true }, (_ev, fname) => {
            if (!fname || shuttingDown) return;
            if (restartTimer) clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
                if (shuttingDown) return;
                process.stdout.write(`${C_CYAN}[workspace]${C_RESET} cambio en server (${fname}) → reiniciando servidor...\n`);
                restartingServer = true;
                if (serverProc && !serverProc.killed) {
                    serverProc.once("exit", () => {
                        restartingServer = false;
                        if (!shuttingDown) startServer();
                    });
                    serverProc.kill("SIGTERM");
                } else {
                    restartingServer = false;
                    startServer();
                }
            }, 250);
        });
        watchers.push(w);
    } catch {
        // Algunos FS no soportan watch recursivo; el server sigue corriendo normal.
    }
}

process.stdout.write(
    `${C_CYAN}[workspace]${C_RESET} ${ws.name ?? "elur"} (server=${ws.server?.lang ?? "ts"} :${ws.server?.port ?? 8471} + app web)\n`,
);
startServer();
startApp();
