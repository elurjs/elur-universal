#!/usr/bin/env bun
// cli/doctor.mjs — diagnóstico del toolchain (ADR-0103): verifica el
// entorno de desarrollo y reporta ok/falta por pieza. Exit ≠ 0 si
// falta algo requerido para el target indicado.
//
//   bun cli/elur.mjs doctor [--target android|web]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
}

process.exit(bad ? 1 : 0);
