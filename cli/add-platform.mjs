#!/usr/bin/env node
/**
 * Añade una o varias plataformas nativas a un proyecto consumidor al estilo
 * Capacitor (ADR-0223): instala `@elurjs/<target>`, registra los scripts
 * `dev:<target>` / `build:<target>` en `package.json` y materializa la
 * plantilla local cuando aplica (`targets/android/`).
 *
 * Uso:
 *   elur add <android|linux|windows|all> [--local] [--no-install] [--force]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    ADDABLE_TARGETS,
    TARGET_SCRIPTS,
    detectPm,
    findAndroidTemplateDir,
    findLinuxHostBin,
    findWindowsHostBin,
    pmBin,
    resolveJsRuntime,
    scaffoldAndroidTarget,
} from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const project = process.cwd();
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
    console.log("uso: elur add <android|linux|windows|all> [--local] [--no-install] [--force]");
    process.exit(0);
}

const positional = args.filter((a) => !a.startsWith("--"));
const isLocal = args.includes("--local");
const noInstall = args.includes("--no-install");
const force = args.includes("--force");

if (!positional.length) {
    console.error("uso: elur add <android|linux|windows|all> [--local] [--no-install] [--force]");
    process.exit(1);
}

const requested = positional.includes("all")
    ? [...ADDABLE_TARGETS]
    : positional;

for (const t of requested) {
    if (!ADDABLE_TARGETS.includes(t)) {
        console.error(`[add] plataforma desconocida: ${t} (${ADDABLE_TARGETS.join("|")}|all)`);
        process.exit(1);
    }
}

const pkgJsonPath = join(project, "package.json");
if (!existsSync(pkgJsonPath)) {
    console.error(`[add] no se encontró package.json en ${project}`);
    process.exit(1);
}

const frameworkVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const pm = detectPm(project);
const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
pkgJson.scripts ??= {};
pkgJson.devDependencies ??= {};

for (const t of requested) {
    const depName = `@elurjs/${t}`;
    const spec = isLocal
        ? `file:${join(root, "packages", t)}`
        : `^${frameworkVersion}`;
    if (!pkgJson.dependencies?.[depName]) {
        pkgJson.devDependencies[depName] = spec;
    }
    for (const [scriptName, scriptCmd] of Object.entries(TARGET_SCRIPTS[t])) {
        if (!pkgJson.scripts[scriptName] || force) {
            pkgJson.scripts[scriptName] = scriptCmd;
        }
    }
}

writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 4) + "\n");

if (!noInstall) {
    console.log(`[add] instalando ${requested.map((t) => `@elurjs/${t}`).join(", ")}…`);
    const bin = pmBin(pm);
    const r = spawnSync(bin, ["install"], {
        cwd: project,
        stdio: "inherit",
        // win32: bun/npm pueden ser shims .cmd (npm -g) y Node ≥20.12
        // rechaza spawn .cmd sin shell (EINVAL, CVE-2024-27980).
        shell: process.platform === "win32",
    });
    if (r.error || r.status !== 0) {
        console.error(`[add] '${pm} install' falló (${r.error?.message ?? `exit ${r.status}`}) — instala las dependencias manualmente y reintenta`);
        process.exit(r.status ?? 1);
    }
}

const appCfgPath = join(project, "elur.app.json");
const appCfg = existsSync(appCfgPath)
    ? JSON.parse(readFileSync(appCfgPath, "utf8"))
    : {};
const appName = appCfg.name ?? pkgJson.name ?? basename(project);
const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app";
const appId = appCfg.applicationId ?? `com.example.${slug}`;
const scheme = appCfg.scheme ?? slug;

for (const t of requested) {
    if (t === "android") {
        const androidGradle = join(project, "targets/android/app/build.gradle.kts");
        if (!existsSync(androidGradle) || force) {
            const tplDir = findAndroidTemplateDir(project, root);
            if (!tplDir) {
                console.error(`[add] plantilla @elurjs/android no encontrada — ejecuta '${pm} install' primero`);
                process.exit(1);
            }
            scaffoldAndroidTarget({
                tplDir,
                destDir: project,
                appName,
                appId,
                scheme,
            });
            // Siembra inicial de assets JS (elurSignals.js + elurApp.js) si las
            // dependencias ya están instaladas — permite abrir Android Studio o
            // correr ./gradlew assembleDebug directo tras `elur add android`
            // sin FileNotFoundException: elurSignals.js.
            if (!noInstall && existsSync(join(project, "src/entry.ts"))) {
                const jsRt = resolveJsRuntime(root);
                spawnSync(
                    jsRt.cmd,
                    [...jsRt.prefixArgs, join(__dirname, "elur.mjs"), "build", "--target", "android", "--dev-fast"],
                    { cwd: project, stdio: "inherit" },
                );
            }
            console.log(`[add] android → targets/android creado (applicationId=${appId})`);
        } else {
            console.log("[add] android → targets/android ya existe (usa --force para regenerar)");
        }
    } else if (t === "linux") {
        const bin = findLinuxHostBin(project, root);
        console.log(`[add] linux → @elurjs/linux registrado` +
            (bin ? ` (prebuilt listo: ${bin})` : " (fuentes CMake listas)"));
    } else if (t === "windows") {
        const bin = findWindowsHostBin(project, root);
        console.log(`[add] windows → @elurjs/windows registrado` +
            (bin ? ` (prebuilt listo: ${bin})` : " (en Windows x64 descarga @elurjs/windows-x64 automáticamente)"));
    }
}
