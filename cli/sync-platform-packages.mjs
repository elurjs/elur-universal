#!/usr/bin/env node
/**
 * Sincroniza versiones en lockstep y empaqueta los artefactos de plataforma
 * desde `targets/*` hacia `packages/{android,linux,linux-x64,windows,windows-x64}`
 * (ADR-0223). `targets/*` permanece como fuente canónica única en Git.
 *
 * Uso:
 *   bun cli/sync-platform-packages.mjs [--version X.Y.Z] [--only android|linux|windows]
 *       [--linux-bin <elur-linux>] [--windows-bin-dir <dir>]
 */
import {
    chmodSync, copyFileSync, cpSync, existsSync, mkdirSync,
    readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);
const opt = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
};

const PLATFORM_PKGS = [
    "android",
    "linux",
    "linux-x64",
    "windows",
    "windows-x64",
];

const LOCKSTEP_WORKSPACE_PKGS = [
    "sdui-server",
    "universal-ui",
    "camera",
    "files",
    "location",
    "microphone",
    "permissions",
    "secure-storage",
];

const rootPkgPath = join(root, "package.json");
const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
const nextVersion = opt("--version") ?? rootPkg.version;
const only = opt("--only");

if (opt("--version") && rootPkg.version !== nextVersion) {
    rootPkg.version = nextVersion;
    writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + "\n");
}

for (const name of [...PLATFORM_PKGS, ...LOCKSTEP_WORKSPACE_PKGS]) {
    const p = join(root, "packages", name, "package.json");
    if (!existsSync(p)) continue;
    const j = JSON.parse(readFileSync(p, "utf8"));
    let dirty = false;
    if (j.version !== nextVersion) {
        j.version = nextVersion;
        dirty = true;
    }
    if (j.peerDependencies?.["@elurjs/universal"]) {
        const expectedPeer = PLATFORM_PKGS.includes(name) ? nextVersion : `^${nextVersion}`;
        if (j.peerDependencies["@elurjs/universal"] !== expectedPeer) {
            j.peerDependencies["@elurjs/universal"] = expectedPeer;
            dirty = true;
        }
    }
    for (const binDep of ["@elurjs/linux-x64", "@elurjs/windows-x64"]) {
        if (j.optionalDependencies?.[binDep] &&
            j.optionalDependencies[binDep] !== nextVersion) {
            j.optionalDependencies[binDep] = nextVersion;
            dirty = true;
        }
    }
    if (dirty) writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
}

if (!only || only === "android") {
    const src = join(root, "targets/android");
    const dst = join(root, "packages/android/template");
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, {
        recursive: true,
        filter: (s) => {
            const rel = s.slice(src.length);
            return !/[/\\](\.gradle|build|captures|\.idea|\.cxx)([/\\]|$)/.test(rel) &&
                !/local\.properties$/.test(rel) &&
                !/[/\\]assets[/\\]elur/.test(rel) &&
                !/[/\\]\.kotlin[/\\]/.test(rel) &&
                !/[/\\](benchmark|engines|test|androidTest)([/\\]|$)/.test(rel) &&
                !/[/\\](skia-libs|taffy-libs)([/\\]|$)/.test(rel) &&
                !/compile_commands\.json$/.test(rel);
        },
    });
    // Retirar permisos dev del monorepo del template publicado (@elurjs/android);
    // `elur build` materializa los permisos reales del proyecto consumidor.
    const tplManifest = join(dst, "app/src/main/AndroidManifest.xml");
    if (existsSync(tplManifest)) {
        const xml = readFileSync(tplManifest, "utf8").replace(
            /\n*[ \t]*<!-- BEGIN ELUR MODULE PERMISSIONS \(generated — do not edit\) -->[\s\S]*?<!-- END ELUR MODULE PERMISSIONS -->\n*/,
            "\n\n",
        );
        writeFileSync(tplManifest, xml);
    }
    console.log(`[sync-platforms] android → packages/android/template (v${nextVersion})`);
}

if (!only || only === "linux") {
    const src = join(root, "targets/linux");
    const dst = join(root, "packages/linux/host");
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, {
        recursive: true,
        filter: (s) => {
            const rel = s.slice(src.length);
            return !/[/\\](build[^/\\]*|skia-libs|generated)([/\\]|$)/.test(rel);
        },
    });
    console.log(`[sync-platforms] linux → packages/linux/host (v${nextVersion})`);
}

if (!only || only === "windows") {
    const src = join(root, "targets/windows");
    const dst = join(root, "packages/windows/host");
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, {
        recursive: true,
        filter: (s) => {
            const rel = s.slice(src.length);
            return !/[/\\](packages|elur-windows|x64|Debug|Release)([/\\]|$)/.test(rel) &&
                !/\.user$/.test(rel);
        },
    });
    console.log(`[sync-platforms] windows → packages/windows/host (v${nextVersion})`);
}

const linuxBin = opt("--linux-bin");
if (linuxBin) {
    const abs = resolve(linuxBin);
    if (!existsSync(abs)) {
        console.error(`[sync-platforms] --linux-bin no existe: ${abs}`);
        process.exit(1);
    }
    const outDir = join(root, "packages/linux-x64/bin");
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const outBin = join(outDir, "elur-linux");
    copyFileSync(abs, outBin);
    chmodSync(outBin, 0o755);
    console.log(`[sync-platforms] linux-x64 → ${outBin}`);
}

const winBinDir = opt("--windows-bin-dir");
if (winBinDir) {
    const abs = resolve(winBinDir);
    const exe = join(abs, "elur-windows.exe");
    if (!existsSync(exe)) {
        console.error(`[sync-platforms] elur-windows.exe no encontrado en ${abs}`);
        process.exit(1);
    }
    const outDir = join(root, "packages/windows-x64/bin");
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    copyFileSync(exe, join(outDir, "elur-windows.exe"));
    const bootstrap = join(abs, "Microsoft.WindowsAppRuntime.Bootstrap.dll");
    if (existsSync(bootstrap)) {
        copyFileSync(bootstrap, join(outDir, "Microsoft.WindowsAppRuntime.Bootstrap.dll"));
    }
    console.log(`[sync-platforms] windows-x64 → ${outDir}`);
}
