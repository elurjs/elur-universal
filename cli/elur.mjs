#!/usr/bin/env bun
// cli/elur.mjs — entrypoint del toolchain Elur Universal
//
//   bun cli/elur.mjs build --target web      → targets/web/dist/
//   bun cli/elur.mjs build --target android  → generated/ + assets de targets/android
//   bun cli/elur.mjs build --target android --apk → + gradle assembleDebug

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);

const cmd = args[0];

const run = (cmd, ...a) =>
    execFileSync(cmd, a.filter(Boolean), { cwd: root, stdio: "inherit" });

if (cmd === "gen-route-types") {
    // --app <dir> (src/app default) --out <file> (.elur/routes.d.ts)
    run("bun", "cli/gen-route-types.mjs", ...args.slice(1));
    process.exit(0);
}

if (cmd === "gen-ssr-client") {
    // --app <dir> --out <file> (default <app>/../client.gen.ts)
    run("bun", "cli/gen-ssr-client.mjs", ...args.slice(1));
    process.exit(0);
}

if (cmd !== "build") {
    console.error(`uso: elur build --target web|android [--apk] | elur gen-route-types [--app dir] [--out file] | elur gen-ssr-client [--app dir] [--out file]`);
    process.exit(1);
}

const target = args[args.indexOf("--target") + 1];
const withApk = args.includes("--apk");

if (target === "web") {
    const dist = join(root, "targets/web/dist");
    mkdirSync(dist, { recursive: true });
    run("bun", "build", "targets/web/main.ts",
        "--target=browser", "--format=iife",
        `--outfile=${join(dist, "app.js")}`);
    copyFileSync(join(root, "targets/web/index.html"), join(dist, "index.html"));
    console.log(`[elur] web → ${dist}  (abre dist/index.html o sirve con un server)`);
} else if (target === "android") {
    const assets = join(root, "targets/android/app/src/main/assets");
    mkdirSync(assets, { recursive: true });

    // 1. signals + app bundle (reconciler + ui + host + counter en un solo IIFE)
    run("bun", "cli/gen-signals.mjs");
    run("bun", "cli/gen-bundle.mjs",
        "targets/android/entry.ts", "generated/elurApp.js");
    // bundle de verificación on-device (P1-ENC): se carga con
    // am start -e appAsset elurEncParity.js
    run("bun", "cli/gen-bundle.mjs",
        "tests/device/enc-parity.ts", "generated/elurEncParity.js");
    // suite de estrés on-device (ui`` end-to-end):
    // am start -e appAsset elurStress.js -e benchmark true
    run("bun", "cli/gen-bundle.mjs",
        "tests/device/stress.ts", "generated/elurStress.js");

    // 2. copiar a assets (el runtime embebido los evalúa como JS global)
    for (const f of ["elurSignals.js", "elurApp.js", "elurEncParity.js", "elurStress.js"]) {
        copyFileSync(join(root, "generated", f), join(assets, f));
    }
    console.log(`[elur] android → ${assets} (elurSignals.js, elurApp.js, elurEncParity.js, elurStress.js)`);

    // 3. HBC para el engine Hermes (ADR-0016): ES5 → bytecode v99.
    //    Si hermesc falla (dep sin instalar) seguimos — MainActivity
    //    hace fallback a source JS cuando no hay .hbc.
    try {
        for (const b of ["elurSignals", "elurApp"]) {
            run("bun", "cli/gen-es5.mjs", `generated/${b}.js`, `generated/${b}.es5.js`);
            run("bun", "cli/gen-hbc.mjs", `generated/${b}.es5.js`);
            copyFileSync(join(root, "generated", `${b}.es5.hbc`), join(assets, `${b}.hbc`));
        }
        console.log(`[elur] android → ${assets} (elurSignals.hbc, elurApp.hbc — HBC 99)`);
    } catch (e) {
        console.warn(`[elur] gen:hbc omitido (${e.message?.split("\n")[0]}) — Hermes usará source JS`);
    }

    // 3. opcional: compilar el APK
    if (withApk) {
        execSync("./gradlew assembleDebug", { cwd: join(root, "targets/android"), stdio: "inherit" });
    }
} else {
    console.error(`[elur] target desconocido: ${target} (web|android)`);
    process.exit(1);
}
