#!/usr/bin/env bun
// cli/doctor.mjs — diagnóstico del toolchain (ADR-0103): verifica el
// entorno de desarrollo y reporta ok/falta por pieza. Exit ≠ 0 si
// falta algo requerido para el target indicado.
//
//   bun cli/elur.mjs doctor [--target android|web]

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";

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
    const javac = cmdVersion("javac");
    javac ? ok(`${javac}`)
        : fail("JDK 17+ requerido (javac no encontrado en PATH)");

    let sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
        ?? null;
    if (!sdkRoot) {
        // fallback del proyecto: targets/android/local.properties sdk.dir
        try {
            const lp = readFileSync(
                join(process.cwd(), "targets/android/local.properties"), "utf8");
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
    const gradlew = join(process.cwd(), "targets/android/gradlew");
    existsSync(gradlew)
        ? ok("gradlew presente — Gradle via wrapper, nada que instalar")
        : warn("targets/android/gradlew ausente (framework dev dir?)");
    const hermesc = cmdVersion("hermesc")
        ?? (existsSync("node_modules/hermes-compiler") ? "npm pkg" : null);
    hermesc
        ? ok(`hermesc ${hermesc} — pin hermes-compiler=260318099.0.2 (HBC 99)`)
        : warn("hermesc no resoluble — gen:hbc lo necesita");

    // T-6: alineación 16KB de los .so nativos — vendored (src/main/cpp)
    // + merged_native_libs (lo que entra al APK tras el último build).
    // Solo cuentan los ABIs declarados en abiFilters — intermediates de
    // builds viejos pueden acumular ABIs ya retirados (x86/armeabi).
    const appRoot = join(process.cwd(), "targets/android/app");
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
            const rel = relative(process.cwd(), p);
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

// ── Firma de release (T-6/3.4): qué fuente resuelve el signingConfig
//    — keystore/release.properties (gitignored) o env ELUR_*; sin
//    credenciales release firma debug (medible, no publicable). ──────
{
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
