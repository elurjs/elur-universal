/**
 * Resolución unificada de paquetes de plataforma `@elurjs/{android,linux,windows}`
 * y sus binarios prebuilt `@elurjs/{linux,windows}-x64` (ADR-0223).
 *
 * Funciona tanto en proyectos consumidores (donde cada target vive en su
 * paquete npm independiente instalado vía `elur add <target>`) como dentro
 * del propio monorepo `framework/` (`project === root`).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ADDABLE_TARGETS = ["android", "linux", "windows"];

/**
 * Package manager del proyecto consumidor: manda el lockfile; sin
 * lockfile, el user-agent del invocador (`npx`/`bunx`/`pnpm dlx`) y por
 * defecto npm. El binario `elur` corre siempre sobre bun — esto solo
 * gobierna `install`/`run` de la app consumidora.
 */
export function detectPm(dir) {
    if (existsSync(join(dir, "bun.lock")) ||
        existsSync(join(dir, "bun.lockb"))) return "bun";
    if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(dir, "yarn.lock"))) return "yarn";
    if (existsSync(join(dir, "package-lock.json"))) return "npm";
    const ua = process.env.npm_config_user_agent ?? "";
    if (ua.startsWith("bun")) return "bun";
    if (ua.startsWith("pnpm")) return "pnpm";
    if (ua.startsWith("yarn")) return "yarn";
    return "npm";
}

/** Comandos equivalentes por PM para hints y documentación generada. */
export function pmCommands(pm) {
    switch (pm) {
        case "bun":
            return { install: "bun install", run: "bun run", exec: "bunx" };
        case "pnpm":
            return { install: "pnpm install", run: "pnpm", exec: "pnpm dlx" };
        case "yarn":
            return { install: "yarn", run: "yarn", exec: "yarn dlx" };
        default:
            return { install: "npm install", run: "npm run", exec: "npx" };
    }
}

/** Binario ejecutable del PM — en Windows npm/pnpm/yarn son `.cmd`. */
export function pmBin(pm) {
    return process.platform === "win32" && pm !== "bun" ? `${pm}.cmd` : pm;
}

/**
 * Runtime JS actual para invocar scripts internos de `cli/*.mjs` (incluyendo
 * aquellos que importan fuentes `.ts`). Si ya corremos sobre Bun usa `bun`
 * directo; sobre Node registra `tsx` vía `--import` para no exigir Bun
 * instalado en la máquina del consumidor.
 */
export function resolveJsRuntime(rootDir) {
    if (process.versions?.bun) {
        return { cmd: process.execPath, prefixArgs: [] };
    }
    const bases = [rootDir, process.cwd()].filter(Boolean);
    for (const b of bases) {
        const pj = join(b, "package.json");
        if (!existsSync(pj)) continue;
        try {
            const tsxEntry = createRequire(pj).resolve("tsx");
            return {
                cmd: process.execPath,
                prefixArgs: ["--import", pathToFileURL(tsxEntry).href],
            };
        } catch { }
    }
    try {
        const tsxEntry = createRequire(import.meta.url).resolve("tsx");
        return {
            cmd: process.execPath,
            prefixArgs: ["--import", pathToFileURL(tsxEntry).href],
        };
    } catch {
        return { cmd: process.execPath, prefixArgs: [] };
    }
}

export const TARGET_SCRIPTS = {
    android: {
        "dev:android": "elur dev --target android --app src/entry.ts",
        "build:android": "elur build --target android --apk --app src/entry.ts",
    },
    linux: {
        "dev:linux": "elur dev --target linux --app src/entry.ts --dev-fast",
        "build:linux": "elur build --target linux --app src/entry.ts",
    },
    windows: {
        "dev:windows": "elur dev --target windows --app src/entry.ts --dev-fast",
        "build:windows": "elur build --target windows --app src/entry.ts",
    },
};

function walkNodeModules(startDir, subPath) {
    let cur = resolve(startDir);
    while (true) {
        const candidate = join(cur, "node_modules", subPath);
        if (existsSync(candidate)) return candidate;
        const parent = dirname(cur);
        if (parent === cur) return null;
        cur = parent;
    }
}

/**
 * Encuentra la raíz del workspace más cercana que contiene `project` (un directorio
 * padre con `elur.workspace.json` o `package.json` con `"workspaces"`). Permite
 * resolver paquetes hoisted en workspaces npm/bun/pnpm/yarn sin cruzar a repos
 * padres no relacionados.
 */
export function findWorkspaceBoundary(project) {
    let cur = resolve(project);
    let boundary = cur;
    for (let depth = 0; depth < 4; depth++) {
        const parent = dirname(cur);
        if (parent === cur) break;
        if (existsSync(join(parent, "elur.workspace.json"))) {
            boundary = parent;
            break;
        }
        const pj = join(parent, "package.json");
        if (existsSync(pj)) {
            try {
                const parsed = JSON.parse(readFileSync(pj, "utf8"));
                if (parsed && (Array.isArray(parsed.workspaces) || (parsed.workspaces && typeof parsed.workspaces === "object"))) {
                    boundary = parent;
                    break;
                }
            } catch { }
        }
        cur = parent;
    }
    return boundary;
}

/**
 * Devuelve el directorio instalado de `@elurjs/<name>` si está presente en
 * `project` (o hoisted en la raíz del workspace, o en `root` dentro del monorepo).
 */
export function resolveElurPkgDir(name, project, root) {
    const isMonorepo = resolve(project) === resolve(root);
    const localDirect = join(project, "node_modules/@elurjs", name);
    if (existsSync(join(localDirect, "package.json"))) return localDirect;
    if (!isMonorepo) {
        const boundary = findWorkspaceBoundary(project);
        const hoisted = walkNodeModules(project, join("@elurjs", name, "package.json"));
        // Permitir hoisting dentro del proyecto o su workspace raíz sin cruzar a repos ajenos
        if (hoisted && (hoisted.startsWith(boundary + "/") || hoisted.startsWith(boundary + "\\") || hoisted === boundary)) {
            return dirname(hoisted);
        }
        return null;
    }
    const monoFound = walkNodeModules(root, join("@elurjs", name, "package.json"));
    if (monoFound) return dirname(monoFound);
    const ws = join(root, "packages", name);
    if (existsSync(join(ws, "package.json"))) return ws;
    return null;
}

/**
 * Importa un módulo de toolchain (`@babel/core`, `@babel/preset-env`, etc.)
 * buscando en `project`, en cualquiera de los paquetes de plataforma
 * instalados (por si el gestor no hizo hoisting) y finalmente en `root`.
 */
export async function importToolchainModule(specifier, project, root) {
    const candidates = [project];
    for (const t of ADDABLE_TARGETS) {
        const d = resolveElurPkgDir(t, project, root);
        if (d) candidates.push(d);
    }
    if (root) candidates.push(root);
    for (const dir of candidates) {
        if (!dir) continue;
        const pj = join(dir, "package.json");
        if (!existsSync(pj)) continue;
        try {
            const req = createRequire(pj);
            const resolved = req.resolve(specifier);
            return await import(pathToFileURL(resolved).href);
        } catch { }
    }
    return await import(specifier);
}

/** Resuelve la ruta al binario `hermesc` si `hermes-compiler` está instalado. */
export function resolveHermescBin(project, root) {
    const binSub = process.platform === "darwin"
        ? "osx-bin/hermesc"
        : process.platform === "win32"
            ? "win64-bin/hermesc.exe"
            : "linux64-bin/hermesc";
    const bases = [project];
    const androidPkg = resolveElurPkgDir("android", project, root);
    if (androidPkg) bases.push(androidPkg);
    if (root) bases.push(root);
    for (const b of bases) {
        if (!b) continue;
        const direct = join(b, "node_modules/hermes-compiler/hermesc", binSub);
        if (existsSync(direct)) return direct;
        const pj = join(b, "package.json");
        if (existsSync(pj)) {
            try {
                const hcPkg = createRequire(pj).resolve("hermes-compiler/package.json");
                const p = join(dirname(hcPkg), "hermesc", binSub);
                if (existsSync(p)) return p;
            } catch { }
        }
    }
    return null;
}

/** Verifica si una plataforma nativa está habilitada en el proyecto. */
export function isPlatformInstalled(target, project, root) {
    if (target === "web") return true;
    if (resolve(project) === resolve(root)) return true;
    if (target === "android") {
        return existsSync(join(project, "targets/android/app/build.gradle.kts")) ||
            Boolean(resolveElurPkgDir("android", project, root));
    }
    if (target === "linux") {
        return existsSync(join(project, "targets/linux/CMakeLists.txt")) ||
            existsSync(join(project, "targets/linux/build/elur-linux")) ||
            Boolean(resolveElurPkgDir("linux", project, root)) ||
            Boolean(resolveElurPkgDir("linux-x64", project, root));
    }
    if (target === "windows") {
        return existsSync(join(project, "targets/windows/elur-windows.vcxproj")) ||
            existsSync(join(project, "targets/windows/x64/Release/elur-windows.exe")) ||
            Boolean(resolveElurPkgDir("windows", project, root)) ||
            Boolean(resolveElurPkgDir("windows-x64", project, root));
    }
    return false;
}

/** Localiza el binario ejecutable `elur-linux` (proyecto → prebuilt → fuente compilada). */
export function findLinuxHostBin(project, root) {
    const local = join(project, "targets/linux/build/elur-linux");
    if (existsSync(local)) return local;
    if (resolve(project) === resolve(root)) {
        const mono = join(root, "targets/linux/build/elur-linux");
        if (existsSync(mono)) return mono;
    }
    const prebuiltDir = resolveElurPkgDir("linux-x64", project, root) ??
        (() => {
            const lp = resolveElurPkgDir("linux", project, root);
            return lp ? resolveElurPkgDir("linux-x64", lp, root) : null;
        })();
    if (prebuiltDir) {
        const pb = join(prebuiltDir, "bin/elur-linux");
        if (existsSync(pb)) return pb;
    }
    const linuxPkg = resolveElurPkgDir("linux", project, root);
    if (linuxPkg) {
        const built = join(linuxPkg, "host/build/elur-linux");
        if (existsSync(built)) return built;
    }
    const legacy = join(root, "targets/linux/build/elur-linux");
    if (existsSync(legacy)) return legacy;
    return null;
}

/** Localiza el directorio con `CMakeLists.txt` del host Linux. */
export function findLinuxHostSource(project, root) {
    const local = join(project, "targets/linux");
    if (existsSync(join(local, "CMakeLists.txt"))) return local;
    const linuxPkg = resolveElurPkgDir("linux", project, root);
    if (linuxPkg && existsSync(join(linuxPkg, "host/CMakeLists.txt"))) {
        return join(linuxPkg, "host");
    }
    const mono = join(root, "targets/linux");
    if (existsSync(join(mono, "CMakeLists.txt"))) return mono;
    return null;
}

/** Localiza el ejecutable `elur-windows.exe` (proyecto → prebuilt → fuente compilada). */
export function findWindowsHostBin(project, root) {
    for (const rel of [
        "targets/windows/x64/Release/elur-windows.exe",
        "targets/windows/x64/Debug/elur-windows.exe",
    ]) {
        const p = join(project, rel);
        if (existsSync(p)) return p;
    }
    if (resolve(project) === resolve(root)) {
        for (const rel of [
            "targets/windows/x64/Release/elur-windows.exe",
            "targets/windows/x64/Debug/elur-windows.exe",
        ]) {
            const p = join(root, rel);
            if (existsSync(p)) return p;
        }
    }
    const prebuiltDir = resolveElurPkgDir("windows-x64", project, root) ??
        (() => {
            const wp = resolveElurPkgDir("windows", project, root);
            return wp ? resolveElurPkgDir("windows-x64", wp, root) : null;
        })();
    if (prebuiltDir) {
        const pb = join(prebuiltDir, "bin/elur-windows.exe");
        if (existsSync(pb)) return pb;
    }
    const winPkg = resolveElurPkgDir("windows", project, root);
    if (winPkg) {
        for (const rel of [
            "host/x64/Release/elur-windows.exe",
            "host/x64/Debug/elur-windows.exe",
        ]) {
            const p = join(winPkg, rel);
            if (existsSync(p)) return p;
        }
    }
    for (const rel of [
        "targets/windows/x64/Release/elur-windows.exe",
        "targets/windows/x64/Debug/elur-windows.exe",
    ]) {
        const p = join(root, rel);
        if (existsSync(p)) return p;
    }
    return null;
}

/** Localiza el `.vcxproj` del host Windows. */
export function findWindowsHostVcxproj(project, root) {
    const local = join(project, "targets/windows/elur-windows.vcxproj");
    if (existsSync(local)) return local;
    const winPkg = resolveElurPkgDir("windows", project, root);
    if (winPkg) {
        const p = join(winPkg, "host/elur-windows.vcxproj");
        if (existsSync(p)) return p;
    }
    const mono = join(root, "targets/windows/elur-windows.vcxproj");
    if (existsSync(mono)) return mono;
    return null;
}

/** Localiza la plantilla Gradle de Android (`@elurjs/android/template` o repo). */
export function findAndroidTemplateDir(project, root) {
    const androidPkg = resolveElurPkgDir("android", project, root);
    if (androidPkg && existsSync(join(androidPkg, "template/settings.gradle.kts"))) {
        return join(androidPkg, "template");
    }
    const mono = join(root, "targets/android");
    if (existsSync(join(mono, "settings.gradle.kts"))) return mono;
    return null;
}

/**
 * Materializa `targets/android/` en un proyecto consumidor a partir de `tplDir`
 * aplicando `appName`, `appId` y `scheme` (ADR-0103 / ADR-0223).
 */
export function scaffoldAndroidTarget({ tplDir, destDir, appName, appId, scheme }) {
    const out = join(destDir, "targets/android");
    mkdirSync(out, { recursive: true });
    cpSync(tplDir, out, {
        recursive: true,
        filter: (src) => {
            const rel = src.slice(tplDir.length);
            return !/[/\\](\.gradle|build|captures|\.idea|\.cxx)([/\\]|$)/.test(rel) &&
                !/local\.properties$/.test(rel) &&
                !/[/\\]assets[/\\]elur/.test(rel) &&
                !/[/\\]\.kotlin[/\\]/.test(rel) &&
                !/[/\\](benchmark|engines|test|androidTest)([/\\]|$)/.test(rel) &&
                !/[/\\]skia-libs([/\\]|$)/.test(rel);
        },
    });

    const ktsPath = join(out, "app/build.gradle.kts");
    writeFileSync(ktsPath, readFileSync(ktsPath, "utf8")
        .replace(/applicationId\s*=\s*"[^"]+"/, `applicationId = "${appId}"`)
        .replace(
            /\/\/ BEGIN ELUR MODULE SOURCES[\s\S]*?\/\/ END ELUR MODULE SOURCES/,
            "// BEGIN ELUR MODULE SOURCES (generated — do not edit)\n" +
            "            // END ELUR MODULE SOURCES",
        ));

    const stringsPath = join(out, "app/src/main/res/values/strings.xml");
    writeFileSync(stringsPath, readFileSync(stringsPath, "utf8")
        .replace(/(<string name="app_name">)[^<]*(<\/string>)/, `$1${appName}$2`));

    const manifestPath = join(out, "app/src/main/AndroidManifest.xml");
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8")
        .replace(/android:scheme="[^"]+"/, `android:scheme="${scheme}"`)
        .replace(
            /<!-- BEGIN ELUR MODULE PERMISSIONS[\s\S]*?<!-- END ELUR MODULE PERMISSIONS -->/,
            "<!-- BEGIN ELUR MODULE PERMISSIONS (generated — do not edit) -->\n" +
            "    <!-- END ELUR MODULE PERMISSIONS -->",
        ));

    const registrarPath = join(
        out, "app/src/main/java/com/elur/universal/ElurModuleRegistrar.kt");
    if (existsSync(registrarPath)) {
        writeFileSync(registrarPath, `// Generated by cli/gen-host-integration.mjs — do not edit.
package com.elur.universal

import android.app.Activity

object ElurModuleRegistrar {
    fun registerAll(renderer: ElurHostRenderer, activity: Activity) {
    }
}
`);
    }

    const settingsPath = join(out, "settings.gradle.kts");
    writeFileSync(settingsPath, readFileSync(settingsPath, "utf8")
        .split("\n")
        .filter((l) => !/include\(":(engines|benchmark)/.test(l))
        .join("\n"));

    const cmakePath = join(out, "app/src/main/cpp/CMakeLists.txt");
    writeFileSync(cmakePath, readFileSync(cmakePath, "utf8")
        .replace(
            "set(ELUR_NATIVE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native)",
            "set(ELUR_NATIVE_DIR \"${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../node_modules/@elurjs/universal/native\")\n" +
            "if(NOT EXISTS \"${ELUR_NATIVE_DIR}/layout/elur_layout.h\")\n" +
            "    set(ELUR_NATIVE_DIR \"${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../../node_modules/@elurjs/universal/native\")\n" +
            "endif()",
        ));

    const sdkCandidate = [
        process.env.ANDROID_HOME,
        process.env.ANDROID_SDK_ROOT,
        join(homedir(), "Android/Sdk"),
        join(homedir(), "Library/Android/sdk"),
    ].find((p) => p && existsSync(p));
    if (sdkCandidate) {
        writeFileSync(
            join(out, "local.properties"),
            `sdk.dir=${sdkCandidate.replace(/\\/g, "\\\\")}\n`,
        );
    }
    return out;
}
