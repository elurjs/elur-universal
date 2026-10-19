#!/usr/bin/env bun
// cli/dev.mjs — loop de desarrollo (T-8): watch → rebuild → relaunch.
//
//   bun cli/elur.mjs dev --target android [--app entry.ts] [--engine X]
//   bun cli/elur.mjs dev --target web [--app entry.ts]
//   bun cli/elur.mjs dev --target web --ssr --app <appDir> [--port 3418]
//        [--config cfg] [--shells m] [--scheme-cookie n] [--out dir]
//   --full   fuerza rebuild APK + adb install (Kotlin/manifest/plugins)
//   --json   logs estructurados NDJSON por stdout (ADR-0106): una línea
//            {"ts":ms,"ev":"dev.build.end",...} por evento; la salida de
//            los subprocesos se desvía a stderr para no romper el stream.
//
// Android por defecto NO reinstala: el host lee appAsset custom desde
// /data/local/tmp primero (dev path U13) — el loop es rebuild JS +
// adb push + am start (sin gradle, sin install). Web solo rebuja dist/
// — el refresh del navegador es del usuario.

import { execFileSync, spawn } from "node:child_process";
import {
    existsSync, readdirSync, readFileSync, statSync, watch,
} from "node:fs";
import { resolve, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);
const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
};

const target = opt("--target") ?? "android";
const appEntry = opt("--app") ??
    (existsSync(join(process.cwd(), "src/entry.ts"))
        ? "src/entry.ts" : "examples/entry.ts");
const engineExtra = opt("--engine");
const full = args.includes("--full");
const jsonLogs = args.includes("--json");
// ADR-0142: --ssr en web sirve el SSR real en dev — rebuild del bundle
// server+client y restart del proceso bun por cambio.
const ssr = target === "web" && args.includes("--ssr");
const ssrPort = opt("--port") ?? "3418";
let ssrProc = null;
const ssrOutDir = () =>
    opt("--out") ?? join(
        dirname(resolve(process.cwd(), appEntry)), "dist", "ssr");
function restartSsrServer() {
    ssrProc?.kill("SIGTERM");
    const serverJs = join(ssrOutDir(), "server.js");
    ssrProc = spawn("bun", [serverJs], {
        cwd: process.cwd(),
        env: { ...process.env, PORT: ssrPort },
        stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
    });
    ssrProc.on("exit", () => { /* el restart del próximo rebuild cubre */ });
}
const killSsr = () => { try { ssrProc?.kill("SIGKILL"); } catch { } };
process.on("exit", killSsr);
process.on("SIGINT", () => { killSsr(); process.exit(130); });
process.on("SIGTERM", () => { killSsr(); process.exit(143); });

// Logging NDJSON (ADR-0106): --json emite un objeto por línea en stdout;
// los subprocesos van a stderr (fd 2) para que el stream quede limpio.
function log(ev, fields = {}) {
    if (jsonLogs) {
        process.stdout.write(JSON.stringify({ ts: Date.now(), ev, ...fields }) + "\n");
    } else {
        const msg = fields.msg ?? ev;
        const rest = Object.entries(fields)
            .filter(([k]) => k !== "msg")
            .map(([k, v]) => `${k}=${v}`).join(" ");
        console.log(`[dev] ${msg}${rest ? " " + rest : ""}`);
    }
}

// cwd = proyecto del invocador; root solo para recursos del paquete.
const run = (cmd, ...a) =>
    execFileSync(cmd, a.filter(Boolean), {
        cwd: process.cwd(),
        stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
    });
const tryRun = (cmd, ...a) => {
    try {
        return execFileSync(cmd, a, { stdio: ["ignore", "pipe", "ignore"] })
            .toString();
    } catch { return null; }
};

// applicationId + sufijo debug (.dev) — el componente de launch es
// <applicationId>.dev/<main class>. Lee elur.app.json o el template.
function debugAppId() {
    for (const p of [join(process.cwd(), "elur.app.json"),
    join(root, "elur.app.json")]) {
        if (existsSync(p)) {
            const cfg = JSON.parse(readFileSync(p, "utf8"));
            if (cfg.applicationId) return cfg.applicationId + ".dev";
        }
    }
    for (const p of [
        join(process.cwd(), "targets/android/app/build.gradle.kts"),
        join(root, "targets/android/app/build.gradle.kts")]) {
        try {
            const kts = readFileSync(p, "utf8");
            const m = kts.match(/applicationId = "([^"]+)"/);
            return m ? m[1] + ".dev" : null;
        } catch { }
    }
    return null;
}

function deviceOnline() {
    const out = tryRun("adb", "devices");
    return !!out && out.split("\n").some((l) => l.trim().endsWith("device"));
}

function rebuild() {
    const t0 = Date.now();
    log("dev.build.start", { target, app: appEntry, msg: "rebuilding" });
    try {
        if (target === "web") {
            if (ssr) {
                // --app aquí es el directorio de rutas (app/), como
                // en build --ssr/--ssg. --config/--shells/--out pasan.
                const ssrArgs = ["build", "--target", "web", "--ssr",
                    "--app", appEntry];
                for (const f of ["--config", "--shells", "--out",
                    "--lang", "--title", "--scheme-cookie"]) {
                    const v = opt(f);
                    if (v) ssrArgs.push(f, v);
                }
                run("bun", join(__dirname, "elur.mjs"), ...ssrArgs);
                restartSsrServer();
                log("dev.build.end", {
                    ok: true, ms: Date.now() - t0,
                    port: ssrPort,
                    msg: `SSR rebuild + server reiniciado (:${ssrPort})`
                });
                return;
            }
            run("bun", join(__dirname, "elur.mjs"), "build", "--target", "web",
                "--app", appEntry);
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                msg: "dist/ actualizado — refresca el navegador"
            });
            return;
        }
        if (full) {
            run("bun", join(__dirname, "elur.mjs"), "build", "--target", "android",
                "--app", appEntry, "--apk",
                ...(engineExtra ? ["--engine", engineExtra] : []));
            if (deviceOnline()) {
                const apk = join(process.cwd(),
                    "targets/android/app/build/outputs/apk/debug/app-debug.apk");
                tryRun("adb", "install", "-r", apk);
                const id = debugAppId();
                if (id) tryRun("adb", "shell", "am", "start", "-n",
                    `${id}/com.elur.universal.MainActivity`);
                log("dev.build.end", {
                    ok: true, ms: Date.now() - t0,
                    path: "apk", msg: "APK reinstalado + relanzado"
                });
            }
            return;
        }
        // Path caliente: rebuild JS → push a /data/local/tmp → relaunch con
        // -e appAsset — sin gradle ni install (U13 dev path).
        run("bun", join(__dirname, "elur.mjs"), "build", "--target", "android",
            "--app", appEntry,
            ...(engineExtra ? ["--engine", engineExtra] : []));
        if (!deviceOnline()) {
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                push: false,
                msg: "sin device — assets listos, nada que relanzar"
            });
            return;
        }
        const devAsset = "elurApp.dev.js";
        tryRun("adb", "push",
            join(process.cwd(), "generated/elurApp.js"), `/data/local/tmp/${devAsset}`);
        const id = debugAppId();
        if (id) {
            // ADR-0111: devSeq único por rebuild — onNewIntent lo usa de
            // trigger de relaunch aunque asset/engine sean idénticos, y
            // el host siembra el snapshot vivo (nav+app) en la instancia
            // nueva → hot reload con estado preservado.
            tryRun("adb", "shell", "am", "start", "-n",
                `${id}/com.elur.universal.MainActivity`,
                "-e", "appAsset", devAsset,
                "-e", "devSeq", String(Date.now()),
                ...(engineExtra ? ["-e", "engine", engineExtra] : []));
        }
        log("dev.build.end", {
            ok: true, ms: Date.now() - t0,
            push: `/data/local/tmp/${devAsset}`, launch: id,
            msg: `bundle → /data/local/tmp/${devAsset} + relaunch`
        });
    } catch (e) {
        log("dev.build.end", {
            ok: false, ms: Date.now() - t0,
            error: String(e?.message ?? e), msg: "build falló"
        });
    }
}

// Watch: walk de dirs fuente + watcher por directorio (fs.watch
// recursive no es portable a Linux) — re-escaneo en cada evento para
// capturar directorios nuevos.
const SKIP = new Set(
    ["node_modules", "build", "dist", "generated", ".gradle", ".git", ".kotlin"]);
function watchDirs() {
    const dirs = [];
    const seeds = [
        join(root, "src"),
        join(root, "packages"),
        resolve(appEntry.startsWith("/")
            ? appEntry : join(process.cwd(), appEntry))
            .replace(/[/\\][^/\\]+$/, ""),
        join(process.cwd(), "src"),
    ];
    const seen = new Set();
    const walk = (d, depth) => {
        if (depth > 8 || seen.has(d) || !existsSync(d) ||
            !statSync(d).isDirectory()) return;
        seen.add(d);
        dirs.push(d);
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory() && !SKIP.has(e.name)) {
                walk(join(d, e.name), depth + 1);
            }
        }
    };
    for (const s of seeds) walk(s, 0);
    return dirs;
}

log("dev.start", {
    target, app: appEntry, full, json: jsonLogs,
    msg: `target=${target} app=${appEntry}${full ? " (full)" : ""}`
});
rebuild();

let timer = null;
const watchers = [];
function arm() {
    for (const w of watchers.splice(0)) w.close();
    for (const d of watchDirs()) {
        watchers.push(watch(d, { persistent: true }, (ev, name) => {
            if (!name || name.startsWith(".")) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                log("dev.change", {
                    file: `${relative(root, d)}${sep}${name}`,
                    msg: `cambio en ${relative(root, d)}${sep}${name}`
                });
                rebuild();
                arm(); // re-escanear dirs (pueden haber aparecido nuevos)
            }, 400);
        }));
    }
}
arm();
log("dev.watch", { dirs: watchers.length, msg: "watching — Ctrl+C para salir" });
