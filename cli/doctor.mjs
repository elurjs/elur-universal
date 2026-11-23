#!/usr/bin/env bun
// cli/doctor.mjs — diagnóstico del toolchain (ADR-0103): verifica el
// entorno de desarrollo y reporta ok/falta por pieza. Exit ≠ 0 si
// falta algo requerido para el target indicado.
//
//   bun cli/elur.mjs doctor [--target web|android|linux|windows]

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
    findLinuxHostBin,
    findWindowsHostBin,
    isPlatformInstalled,
    resolveHermescBin,
} from "./lib-platforms.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = process.cwd();
const args = process.argv.slice(2);
const target = args.includes("--target")
    ? args[args.indexOf("--target") + 1] : null;

let bad = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const warn = (msg) => console.log(`  ! ${msg}`);
const fail = (msg) => { bad++; console.log(`  ✗ ${msg}`); };

function cmdVersion(cmd, argv = ["--version"]) {
    try {
        return execFileSync(cmd, argv, { stdio: ["ignore", "pipe", "ignore"] })
            .toString().split("\n")[0].trim();
    } catch { return null; }
}

// Binarios cuya versión sale por stderr (ssh -V, scp -V) o cuyo éxito es
// simplemente resolver — devuelve la primera línea de cualquier stream.
function cmdProbe(cmd, argv) {
    try {
        const r = spawnSync(cmd, argv, { stdio: ["ignore", "pipe", "pipe"] });
        if (r.error) return null;
        const out = (r.stdout?.toString() || r.stderr?.toString() || "")
            .split("\n")[0].trim();
        return out || "presente";
    } catch { return null; }
}

// T-6 — Google Play exige alineación 16KB en .so (nov 2025). Se leen
// los program headers ELF sin depender de readelf: PT_LOAD debe tener
// p_align ≥ 0x4000. Devuelve { align } o null si no es ELF válido.
function soMaxLoadAlign(path) {
    const fd = readFileSync(path);
    if (fd.length < 64 || fd.readUInt32BE(0) !== 0x7f454c46) return null;
    const is64 = fd[4] === 2;
    let phoff, phentsize, phnum, alignOff, alignSize;
    if (is64) {
        phoff = Number(fd.readBigUInt64LE(0x20));
        phentsize = fd.readUInt16LE(0x36);
        phnum = fd.readUInt16LE(0x38);
        alignOff = 0x30; alignSize = 8;
    } else {
        phoff = fd.readUInt32LE(0x1c);
        phentsize = fd.readUInt16LE(0x2a);
        phnum = fd.readUInt16LE(0x2c);
        alignOff = 0x1c; alignSize = 4;
    }
    let max = 0;
    for (let i = 0; i < phnum; i++) {
        const e = phoff + i * phentsize;
        if (e + phentsize > fd.length) return null;
        const pType = fd.readUInt32LE(e);
        if (pType !== 1) continue; // PT_LOAD
        const a = alignSize === 8
            ? Number(fd.readBigUInt64LE(e + alignOff))
            : fd.readUInt32LE(e + alignOff);
        if (a > max) max = a;
    }
    return { align: max };
}

function findSo(dir, out = []) {
    if (!existsSync(dir)) return out;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) findSo(p, out);
        else if (e.name.endsWith(".so")) out.push(p);
    }
    return out;
}

console.log("[doctor] toolchain");
const bunV = cmdVersion("bun");
bunV ? ok(`bun ${bunV}`) : fail("bun no encontrado — toolchain JS del framework");

if (target === "web" || !target) {
    const node = cmdVersion("node");
    node ? ok(`node ${node} (tests/dev)`) : warn("node no encontrado — solo vitest/playwright lo usan");
}

if (target === "android" || !target) {
    console.log("[doctor] android");
    if (!target && !isPlatformInstalled("android", project, root)) {
        warn("plataforma no añadida — usa 'bunx elur add android' cuando la necesites");
    } else {
        if (target === "android" && !isPlatformInstalled("android", project, root)) {
            warn("@elurjs/android no instalado en este proyecto (bunx elur add android)");
        }
        const javac = cmdVersion("javac");
        javac ? ok(`${javac}`)
            : fail("JDK 17+ requerido (javac no encontrado en PATH)");

        let sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
            ?? null;
        if (!sdkRoot) {
            try {
                const lp = readFileSync(
                    join(project, "targets/android/local.properties"), "utf8");
                const m = lp.match(/^sdk\.dir=(.+)$/m);
                if (m) sdkRoot = m[1].trim().replace(/\\(.)/g, "$1");
            } catch { /* sin local.properties */ }
        }
        if (!sdkRoot || !existsSync(sdkRoot)) {
            fail("ANDROID_HOME/ANDROID_SDK_ROOT sin definir (o local.properties sdk.dir)");
        } else {
            ok(`sdk ${sdkRoot}`);
            const ndkDir = join(sdkRoot, "ndk");
            existsSync(ndkDir) && readdirSync(ndkDir).length
                ? ok(`ndk ${readdirSync(ndkDir).sort().pop()}`)
                : warn("ndk/ vacío — el build de C++ (CESM) lo requiere");
            const cmakeDir = join(sdkRoot, "cmake");
            existsSync(cmakeDir) && readdirSync(cmakeDir).length
                ? ok(`cmake ${readdirSync(cmakeDir).sort().pop()}`)
                : fail("cmake del SDK ausente — externalNativeBuild lo requiere");
            const adb = cmdVersion("adb", ["version"]);
            adb ? ok("adb presente") : warn("adb ausente — install/logcat por comando");
        }
        const gradlew = join(project, "targets/android/gradlew");
        existsSync(gradlew)
            ? ok("gradlew presente — Gradle via wrapper, nada que instalar")
            : warn("targets/android/gradlew ausente (ejecuta 'bunx elur add android')");
        const hermesc = cmdVersion("hermesc")
            ?? (resolveHermescBin(project, root) ? "npm pkg" : null);
        hermesc
            ? ok(`hermesc ${hermesc} — pin hermes-compiler=260318099.0.2 (HBC 99)`)
            : warn("hermesc no resoluble — gen:hbc lo necesita");

        const appRoot = join(project, "targets/android/app");
        let abiFilter = null;
        try {
            const kts = readFileSync(join(appRoot, "build.gradle.kts"), "utf8");
            const m = kts.match(/abiFilters\s*\+=\s*listOf\(([^)]*)\)/);
            if (m) {
                abiFilter = new Set(
                    [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
            }
        } catch { /* sin kts legible — reportar todo */ }
        const soDirs = [
            join(appRoot, "src/main/cpp"),
            join(appRoot, "build/intermediates/merged_native_libs"),
        ];
        const sos = [];
        for (const d of soDirs) findSo(d, sos);
        const inAbi = (p) => !abiFilter ||
            [...abiFilter].some((a) => p.includes(`/${a}/`));
        const filtered = sos.filter(inAbi);
        if (!filtered.length) {
            warn("sin .so que revisar — corre assembleDebug para el check 16KB");
        } else {
            let misaligned = 0;
            const reported = new Set();
            for (const p of filtered) {
                const rel = relative(project, p);
                if (reported.has(rel)) continue;
                reported.add(rel);
                const r = soMaxLoadAlign(p);
                if (!r) { warn(`${rel}: ELF ilegible`); continue; }
                if (r.align >= 0x4000) {
                    ok(`${rel} — align ${r.align}`);
                } else {
                    misaligned++;
                    fail(`${rel} — align ${r.align} < 16384 (16KB page size)`);
                }
            }
            if (!misaligned) ok(`${reported.size} .so alineados a 16KB`);
        }
    }
}

if (target === "linux" || !target) {
    console.log("[doctor] linux");
    if (!target && !isPlatformInstalled("linux", project, root)) {
        warn("plataforma no añadida — usa 'bunx elur add linux' cuando la necesites");
    } else {
        const prebuilt = findLinuxHostBin(project, root);
        if (prebuilt) {
            ok(`elur-linux listo (${relative(project, prebuilt) || prebuilt})`);
        }
        const needSource = !prebuilt;
        const pkgConfig = cmdVersion("pkg-config");
        if (!pkgConfig) {
            needSource
                ? fail("pkg-config no encontrado — requerido para compilar el host GTK4")
                : warn("pkg-config ausente — solo requerido si compilas con --compile-host");
        } else {
            ok(`pkg-config ${pkgConfig}`);
            const pkgHas = (name) => {
                try {
                    execFileSync("pkg-config", ["--exists", name],
                        { stdio: "ignore" });
                    return cmdVersion("pkg-config", ["--modversion", name]);
                } catch { return null; }
            };
            const gtk4 = pkgHas("gtk4");
            gtk4 ? ok(`gtk4 ${gtk4}`)
                : (needSource
                    ? fail("libgtk-4-dev ausente (pkg-config --exists gtk4)")
                    : warn("libgtk-4-dev ausente — prebuilt activo; solo requerido con --compile-host"));
            const soup = pkgHas("libsoup-3.0");
            soup ? ok(`libsoup-3.0 ${soup}`)
                : warn("libsoup-3.0 dev ausente — ImageService no compila desde fuente");
            const fc = pkgHas("fontconfig");
            fc ? ok(`fontconfig ${fc}`) : warn("fontconfig dev ausente");
        }
        const cmake = cmdVersion("cmake");
        cmake ? ok(`${cmake}`)
            : (needSource ? fail("cmake requerido (build del host GTK4)") : warn("cmake ausente (solo requerido con --compile-host)"));
        const cxx = cmdVersion("c++") ?? cmdVersion("g++")
            ?? cmdVersion("clang++");
        cxx ? ok(`compilador C++ ${cxx}`)
            : (needSource ? fail("compilador C++20 ausente (c++/g++/clang++)") : warn("compilador C++ ausente (solo requerido con --compile-host)"));
        (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
            ? ok(`display ${process.env.WAYLAND_DISPLAY ? "wayland" : "x11"}`)
            : warn("sin DISPLAY/WAYLAND_DISPLAY — dev:linux construye pero no lanza");
    }
}

if (target === "windows" || !target) {
    console.log("[doctor] windows");
    if (!target && !isPlatformInstalled("windows", project, root)) {
        warn("plataforma no añadida — usa 'bunx elur add windows' cuando la necesites");
    } else if (process.platform === "win32") {
        const exe = findWindowsHostBin(project, root);
        if (exe) {
            ok(`elur-windows.exe listo (${relative(project, exe) || exe}) — dev:windows lo relanza sin MSBuild`);
        }
        const msbuild = cmdVersion("msbuild", ["-version"])
            ?? cmdVersion("vswhere", ["-latest", "-property", "installationVersion"]);
        msbuild ? ok(`msbuild/vswhere ${msbuild}`)
            : (exe
                ? warn("VS Build Tools ausente — no requerido con el prebuilt @elurjs/windows-x64")
                : fail("VS Build Tools 2022 ausente y sin prebuilt — ejecuta 'bun install' o instala MSBuild"));
        const cmakeW = cmdVersion("cmake");
        cmakeW ? ok(`${cmakeW}`)
            : warn("cmake ausente — solo se usa para compilar quickjs.lib desde fuente");
    } else {
        process.env.ELUR_WIN_SSH
            ? ok(`ELUR_WIN_SSH=${process.env.ELUR_WIN_SSH} — push+relaunch remoto`)
            : warn("ELUR_WIN_SSH sin definir — dev:windows solo emite el bundle (loop remoto opcional)");
        const ssh = cmdProbe("ssh", ["-V"]);
        ssh ? ok(`ssh presente (${ssh})`)
            : warn("ssh ausente — scp/relaunch remoto no disponible");
        const scp = cmdProbe("scp", ["-V"]);
        scp ? ok("scp presente") : warn("scp ausente — el bundle no viaja");
    }
}

// ── Firma de release (T-6/3.4): solo si Android está presente ──────
if ((target === "android" || !target) && isPlatformInstalled("android", project, root)) {
    console.log("Firma de release:");
    const propsFile = join(process.cwd(), "targets/android/keystore/release.properties");
    const envKeys = ["ELUR_STORE_FILE", "ELUR_STORE_PASSWORD",
        "ELUR_KEY_ALIAS", "ELUR_KEY_PASSWORD"];
    if (existsSync(propsFile)) {
        const props = readFileSync(propsFile, "utf8");
        const missing = ["storeFile", "storePassword", "keyAlias",
            "keyPassword"].filter((k) => !props.includes(k + "="));
        if (missing.length) {
            fail(`keystore/release.properties incompleto — faltan: ${missing.join(", ")}`);
        } else {
            ok("keystore/release.properties completo → firma release real");
        }
    } else if (envKeys.every((k) => !!process.env[k])) {
        ok("env ELUR_* completo → firma release real (CI)");
    } else {
        const set = envKeys.filter((k) => !!process.env[k]);
        if (set.length) {
            fail(`env ELUR_* incompleto — faltan: ${envKeys.filter((k) => !process.env[k]).join(", ")}`);
        } else {
            warn("sin credenciales release → release firma debug " +
                "(targets/android/keystore/release.properties o env ELUR_*)");
        }
    }
}

process.exit(bad ? 1 : 0);
