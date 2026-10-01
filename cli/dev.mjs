#!/usr/bin/env bun
// cli/dev.mjs — loop de desarrollo (T-8): watch → rebuild → relaunch.
//
//   bun cli/elur.mjs dev --target android [--app entry.ts] [--engine X]
//   bun cli/elur.mjs dev --target web [--app entry.ts]
//   --full   fuerza rebuild APK + adb install (Kotlin/manifest/plugins)
//
// Android por defecto NO reinstala: el host lee appAsset custom desde
// /data/local/tmp primero (dev path U13) — el loop es rebuild JS +
// adb push + am start (sin gradle, sin install). Web solo rebuja dist/
// — el refresh del navegador es del usuario.

import { execFileSync } from "node:child_process";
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
const appEntry = opt("--app") ?? "examples/entry.ts";
const engineExtra = opt("--engine");
const full = args.includes("--full");

const run = (cmd, ...a) =>
    execFileSync(cmd, a.filter(Boolean), { cwd: root, stdio: "inherit" });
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
    try {
        const kts = readFileSync(
            join(root, "targets/android/app/build.gradle.kts"), "utf8");
        const m = kts.match(/applicationId = "([^"]+)"/);
        return m ? m[1] + ".dev" : null;
    } catch { return null; }
}

function deviceOnline() {
    const out = tryRun("adb", "devices");
    return !!out && out.split("\n").some((l) => l.trim().endsWith("device"));
}

function rebuild() {
    if (target === "web") {
        run("bun", "cli/elur.mjs", "build", "--target", "web",
            "--app", appEntry);
        console.log("[dev] dist/ actualizado — refresca el navegador");
        return;
    }
    if (full) {
        run("bun", "cli/elur.mjs", "build", "--target", "android",
            "--app", appEntry, "--apk",
            ...(engineExtra ? ["--engine", engineExtra] : []));
        if (deviceOnline()) {
            const apk = join(root,
                "targets/android/app/build/outputs/apk/debug/app-debug.apk");
            tryRun("adb", "install", "-r", apk);
            const id = debugAppId();
            if (id) tryRun("adb", "shell", "am", "start", "-n",
                `${id}/com.elur.universal.MainActivity`);
            console.log("[dev] APK reinstalado + relanzado");
        }
        return;
    }
    // Path caliente: rebuild JS → push a /data/local/tmp → relaunch con
    // -e appAsset — sin gradle ni install (U13 dev path).
    run("bun", "cli/elur.mjs", "build", "--target", "android",
        "--app", appEntry,
        ...(engineExtra ? ["--engine", engineExtra] : []));
    if (!deviceOnline()) {
        console.log("[dev] sin device — assets listos, nada que relanzar");
        return;
    }
    const devAsset = "elurApp.dev.js";
    tryRun("adb", "push",
        join(root, "generated/elurApp.js"), `/data/local/tmp/${devAsset}`);
    const id = debugAppId();
    if (id) {
        tryRun("adb", "shell", "am", "start", "-n",
            `${id}/com.elur.universal.MainActivity`,
            "-e", "appAsset", devAsset,
            ...(engineExtra ? ["-e", "engine", engineExtra] : []));
    }
    console.log(`[dev] bundle → /data/local/tmp/${devAsset} + relaunch`);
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
        resolve(appEntry.startsWith("/") ? appEntry : join(root, appEntry))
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

console.log(`[dev] target=${target} app=${appEntry}${full ? " (full)" : ""}`);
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
                console.log(`[dev] cambio en ${relative(root, d)}${sep}${name}`);
                rebuild();
                arm(); // re-escanear dirs (pueden haber aparecido nuevos)
            }, 400);
        }));
    }
}
arm();
console.log("[dev] watching — Ctrl+C para salir");
