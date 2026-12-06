#!/usr/bin/env node
// cli/elur.mjs — entrypoint del toolchain Elur Universal (Node 20+ / Bun)
//
//   elur build --target web      → targets/web/dist/
//   elur build --target android  → generated/ + assets de targets/android
//   elur build --target android --apk → + gradle assembleDebug
//   elur build --target linux    → generated/elurApp.{js,qjsc} + dist/linux/

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, existsSync, readdirSync, readFileSync, rmSync, renameSync, writeFileSync } from "node:fs";
import { basename, resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleToString } from "./bundler.mjs";
import {
    findAndroidTemplateDir,
    findLinuxHostBin,
    findLinuxHostSource,
    findWindowsHostBin,
    findWindowsHostVcxproj,
    isPlatformInstalled,
    resolveJsRuntime,
    scaffoldAndroidTarget,
} from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
// root = el paquete (repo framework o node_modules/@elurjs/universal);
// project = cwd del invocador (la app consumidora). Dentro del repo
// coinciden; instalado desde npm todo path de usuario resuelve contra
// project y todo recurso del toolchain contra root.
const root = resolve(__dirname, "..");
const project = process.cwd();
const args = process.argv.slice(2);

const cmd = args[0];
const HELP_FLAGS = new Set(["--help", "-h", "help"]);
if (!cmd || HELP_FLAGS.has(cmd)) {
    console.log(
        "uso: elur <comando> [opciones]\n\n" +
        "Comandos principales:\n" +
        "  create <dir> [--template default|sdui] [--platforms android,linux,windows]\n" +
        "  add <android|linux|windows|all> [--local] [--no-install]\n" +
        "  dev [--target web|android|linux|windows] [--app src/entry.ts]\n" +
        "  build --target web|android|linux|windows [--apk|--aab] [--release]\n" +
        "  sdui <catalog|validate|lower|render|inspect|gateway|mcp|keygen|sign>\n" +
        "  doctor [--target web|android|linux|windows]\n" +
        "  gen-routes | gen-route-types | gen-ssr-client | plugin | inspect",
    );
    process.exit(0);
}

const pkg = (p) => join(root, p);
const jsRt = resolveJsRuntime(root);
const spawnQuiet = (cmd, a, cwd = project) =>
    spawnSync(cmd, a.filter(Boolean), {
        cwd,
        stdio: "inherit",
        shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd),
    });
const gradlewBin = () =>
    process.platform === "win32" ? "gradlew.bat" : "./gradlew";
const stepError = (cmd, a, r) => {
    const clean = a.filter(Boolean);
    const labelIdx = clean[0] === "--import" ? 2 : 0;
    const err = new Error(
        `${basename(cmd)} ${basename(clean[labelIdx] ?? clean[0] ?? "")} falló` +
        (r.signal ? ` (señal ${r.signal})` : ` (exit ${r.status})`));
    err.status = r.status ?? 1;
    err.signal = r.signal;
    err.cli = true;
    return err;
};
// Paso interno del pipeline de build: lanza error marcado para que el
// handler de más abajo imprima una línea limpia en vez del stack de
// spawn — los try/catch de HBC/QJSC sí capturan el fallo.
const run = (cmd, ...a) => {
    const r = spawnQuiet(cmd, a);
    if (r.error) throw r.error;
    if (r.signal || r.status !== 0) throw stepError(cmd, a, r);
};
const runJs = (script, ...a) => run(jsRt.cmd, ...jsRt.prefixArgs, script, ...a);
// Sub-CLI directo (create/add/doctor/dev/…): su diagnóstico ya salió por
// stdio heredado — propagamos su código sin volcar el error de spawn.
const delegate = (...a) => {
    const r = spawnQuiet(jsRt.cmd, [...jsRt.prefixArgs, ...a]);
    if (r.error) {
        console.error(`[elur] ${r.error.message}`);
        process.exit(1);
    }
    if (r.signal) {
        process.exit(r.signal === "SIGINT" || r.signal === "SIGTERM" ? 0 : 1);
    }
    if (r.status === 130 || r.status === 143) process.exit(0);
    process.exit(r.status ?? 0);
};
process.on("uncaughtException", (e) => {
    if (e?.cli) {
        console.error(`[elur] ${e.message}`);
        process.exit(e.status ?? 1);
    }
    console.error(e);
    process.exit(1);
});

if (cmd === "gen-route-types") {
    // --app <dir> (src/app default) --out <file> (.elur/routes.d.ts)
    delegate(pkg("cli/gen-route-types.mjs"), ...args.slice(1));
}

if (cmd === "gen-ssr-client") {
    // --app <dir> --out <file> (default <app>/../client.gen.ts)
    delegate(pkg("cli/gen-ssr-client.mjs"), ...args.slice(1));
}

if (cmd === "gen-routes") {
    // ADR-0133 — tabla RouteRecord[] desde app/ (fuente única).
    // --app <dir> --out <file> (default <app>/../routes.gen.ts)
    delegate(pkg("cli/gen-routes.mjs"), ...args.slice(1));
}

if (cmd === "plugin") {
    // ADR-0077 — elur.plugin.json: gen | check | sync
    delegate(pkg("cli/plugin-manifest.mjs"), ...args.slice(1));
}

if (cmd === "create") {
    // ADR-0103/0223 — scaffold ligero (core + web); plataformas nativas se añaden con `elur add`.
    delegate(pkg("cli/create-app.mjs"), ...args.slice(1));
}

if (cmd === "add") {
    // ADR-0223 — añade plataformas nativas modulares (@elurjs/android|linux|windows).
    delegate(pkg("cli/add-platform.mjs"), ...args.slice(1));
}

if (cmd === "doctor") {
    // ADR-0103 — diagnóstico de toolchain del entorno.
    delegate(pkg("cli/doctor.mjs"), ...args.slice(1));
}

if (cmd === "dev") {
    // Loop de desarrollo (T-8): watch → rebuild → install/relaunch.
    // --json → logs NDJSON (ADR-0106). Ctrl+C del hijo sale limpio
    // porque delegate propaga señales sin stack.
    delegate(pkg("cli/dev.mjs"), ...args.slice(1));
}

if (cmd === "dev-workspace") {
    // ADR-0242 — levanta server + app en paralelo con logs prefijados y auto-restart del servidor.
    delegate(pkg("cli/dev-workspace.mjs"), ...args.slice(1));
}

if (cmd === "debug") {
    // ADR-0106 — inspección del tráfico de módulos vía logcat.
    delegate(pkg("cli/debug.mjs"), ...args.slice(1));
}

if (cmd === "inspect") {
    // Docs §3.16 — overlay de cajas+ids: `?__inspect=1` en web,
    // `-e inspect true` en Android.
    delegate(pkg("cli/inspect.mjs"), ...args.slice(1));
}

if (cmd === "sdui") {
    // ADR-0182 — herramientas del dialecto SDUI:
    //   catalog (vocabulario del agente) · validate · lower
    delegate(pkg("cli/sdui.mjs"), ...args.slice(1));
}

if (cmd === "visual-parity") {
    // Docs §3.16 — paridad geométrica web↔Android por data-elur-id.
    delegate(pkg("cli/visual-parity.mjs"), ...args.slice(1));
}

if (cmd === "engines") {
    // T-5: publica los binarios de motor como AAR a dist/maven (repo
    // dir local — el remoto es la pieza pendiente de publicación).
    const gr = spawnQuiet(gradlewBin(),
        [":engines:hermesvm:publishAllPublicationsToDistRepository"],
        join(root, "targets/android"));
    if (gr.error || gr.status !== 0) process.exit(gr.status ?? 1);
    console.log("[elur] hermesvm AAR → dist/maven (consumidor: maven repo + implementation)");
    process.exit(0);
}

if (cmd !== "build") {
    console.error(`uso: elur add <android|linux|windows|all> | elur create <dir> | elur build --target web|android|linux|ios|windows [--app entry.ts] [--apk|--aab] [--release] [--engine quickjs|hermes] [--splits] [--minify] [--require-hbc] [--require-qjsc] [--compile-host] [--config elur.app.json] | elur build --target web --ssg|--ssr --app <appDir> [--shells m] [--site url|--scheme-cookie n] [--out dir] | elur dev … | elur doctor … | elur inspect … | elur sdui … | elur gen-routes [--app dir] [--out file] | elur gen-route-types [--app dir] [--out file] | elur gen-ssr-client [--app dir] [--out file] [--static] | elur plugin manifest|check|sync|codegen|create|add …`);
    process.exit(1);
}

const target = args[args.indexOf("--target") + 1];
const withApk = args.includes("--apk");
const withAab = args.includes("--aab");
const withSplits = args.includes("--splits");
const withMinify = args.includes("--minify");
// ADR-0213 — loop de desarrollo: omite bytecode (HBC/QJSC) y bundles
// auxiliares; el host cae a source JS. Nunca en release.
const devFast = args.includes("--dev-fast");
// --app <entry.ts>: composition root de la app (V17 — modelo público).
// El entry importa su app y el framework; los defaults son los del
// ejemplo. La app exporta createApp(): AppResult (ver screen-host.ts).
const appEntry = args.includes("--app")
    ? args[args.indexOf("--app") + 1]
    : null;
// Default de composition root: el scaffold de `elur create` lo pone en
// src/entry.ts (consumidor); el repo del framework usa examples/entry.ts.
const defaultAppEntry =
    existsSync(join(project, "src/entry.ts")) ? "src/entry.ts" : "examples/entry.ts";
// T-2: identidad de la app — elur.app.json en el cwd (raíz de la app
// consumidora) o --config <path>. El repo del framework no lo tiene:
// allí la config no aplica y engine queda por flag.
const configPath = args.includes("--config")
    ? resolve(args[args.indexOf("--config") + 1])
    : join(process.cwd(), "elur.app.json");
const appCfg = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf8"))
    : null;
// V16: --require-hbc → un fallo de gen-hbc aborta el build (release);
// sin él se sigue con fallback a source JS PERO se borran los .hbc
// stale — un APK nunca mezcla bytecode de un build anterior.
// ADR-0083: --release exige --engine <quickjs|hermes> (el manifiesto lo
// declara y el host lo ejecuta — sin declaración release no arranca) e
// implica --require-hbc cuando el engine declarado es hermes.
// T-2: elur.app.json.engine sirve de default cuando no hay --engine.
const isRelease = args.includes("--release");
const engineArg = (args.includes("--engine")
    ? args[args.indexOf("--engine") + 1]
    : appCfg?.engine) ?? null;
if (isRelease && engineArg !== "quickjs" && engineArg !== "hermes") {
    console.error(`[elur] --release requiere --engine quickjs|hermes (engine declarado o elur.app.json.engine)`);
    process.exit(1);
}
const requireHbc = args.includes("--require-hbc") || (isRelease && engineArg === "hermes");
// ADR-0194: elur.app.json.surface fija la superficie declarada —
// "native" (default) | "custom" (Skia-árbol opt-in) | "auto".
const surfaceArg = appCfg?.surface ?? null;
if (surfaceArg !== null && !["native", "custom", "auto"].includes(surfaceArg)) {
    console.error(`[elur] surface desconocida: ${surfaceArg} (native|custom|auto)`);
    process.exit(1);
}
// ADR-0157: .qjsc es el bytecode del lane quickjs — misma política:
// en release+quickjs el fallo de gen-qjsc aborta el build (mejor que
// un APK que hard-falla en boot por asset bytecode ausente).
const requireQjsc = args.includes("--require-qjsc") || (isRelease && engineArg === "quickjs");
if (devFast && (isRelease || requireHbc || requireQjsc)) {
    console.error("[elur] --dev-fast no es compatible con --release/--require-hbc/--require-qjsc");
    process.exit(1);
}

// --app puede ser el directorio de rutas (app/) o el entry.ts de la app —
// con fichero se deriva <dir>/app; así el mismo flag sirve en todos los
// modos de build (ADR-0142).
const routesDir = appEntry && appEntry.endsWith(".ts")
    ? join(dirname(resolve(appEntry)), "app")
    : appEntry;

if (target === "web" && args.includes("--ssr")) {
    // ADR-0142: servidor SSR autocontenido → dist/ssr/server.js.
    const ssrArgs = ["--app", routesDir ?? "src/app"];
    if (appCfg) ssrArgs.push("--config", configPath);
    for (const f of ["--shells", "--out", "--lang", "--title", "--port", "--scheme-cookie", "--head", "--framework"]) {
        const i = args.indexOf(f);
        if (i >= 0 && args[i + 1]) ssrArgs.push(f, args[i + 1]);
    }
    runJs(pkg("cli/build-ssr.mjs"), ...ssrArgs);
} else if (target === "web" && args.includes("--ssg")) {
    // ADR-0137: SSG universal — --shells/--site/--out/--lang/--title
    // pasan tal cual a build-ssg.
    const appDirSsg = routesDir ?? "src/app";
    const ssgArgs = ["--app", appDirSsg];
    if (appCfg) ssgArgs.push("--config", configPath);
    for (const f of ["--shells", "--site", "--out", "--lang", "--title", "--framework"]) {
        const i = args.indexOf(f);
        if (i >= 0 && args[i + 1]) ssgArgs.push(f, args[i + 1]);
    }
    runJs(pkg("cli/build-ssg.mjs"), ...ssgArgs);
} else if (target === "web") {
    const dist = join(project, "targets/web/dist");
    mkdirSync(dist, { recursive: true });
    // ADR-0101: el bundle web lleva resolución X.web.ts + define
    // __ELUR_PLATFORM__="web" — mismo pipeline que los nativos.
    const { platformResolvePlugin, platformDefines } =
        await import("./platform-plugin.mjs");
    let code;
    try {
        code = await bundleToString({
            entrypoint: resolve(project, appEntry ?? defaultAppEntry),
            platform: "browser",
            format: "iife",
            plugins: [platformResolvePlugin("web")],
            define: platformDefines("web"),
            logPrefix: "[elur]",
        });
    } catch {
        process.exit(1);
    }
    writeFileSync(join(dist, "app.js"), code);
    copyFileSync(join(root, "targets/web/index.html"), join(dist, "index.html"));
    console.log(`[elur] web → ${dist}  (abre dist/index.html o sirve con un server)`);
} else if (target === "android") {
    if (!isPlatformInstalled("android", project, root)) {
        console.error("[elur] plataforma 'android' no instalada en este proyecto — ejecuta: npx elur add android");
        process.exit(1);
    }
    if (!existsSync(join(project, "targets/android/app/build.gradle.kts")) &&
        resolve(project) !== resolve(root)) {
        const tplDir = findAndroidTemplateDir(project, root);
        if (!tplDir) {
            console.error("[elur] falta targets/android — ejecuta: npx elur add android");
            process.exit(1);
        }
        const appName = appCfg?.name ?? "App";
        const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app";
        scaffoldAndroidTarget({
            tplDir,
            destDir: project,
            appName,
            appId: appCfg?.applicationId ?? `com.example.${slug}`,
            scheme: appCfg?.scheme ?? slug,
        });
    }
    const assets = join(project, "targets/android/app/src/main/assets");
    mkdirSync(assets, { recursive: true });

    // ADR-0102/0103: integración de paquetes con el host — merge de
    // permisos al AndroidManifest + ElurModuleRegistrar.kt generado +
    // keep-rules + identidad de app (elur.app.json, T-2).
    runJs(pkg("cli/gen-host-integration.mjs"), "--root", project,
        ...(appCfg ? ["--config", configPath] : []));

    // 1. signals + app bundle (aislado en elurApp.android.js para no pisar
    //    dev:linux / dev:windows concurrentes, con copia a elurApp.js).
    runJs(pkg("cli/gen-signals.mjs"));
    runJs(pkg("cli/gen-bundle.mjs"),
        appEntry ?? defaultAppEntry, "generated/elurApp.android.js",
        "--platform", "android");
    copyFileSync(
        join(project, "generated/elurApp.android.js"),
        join(project, "generated/elurApp.js"),
    );
    // bundle de verificación on-device (P1-ENC): se carga con
    // am start -e appAsset elurEncParity.js
    // ADR-0213 — dev-fast no genera los bundles de verificación
    // on-device (no se usan en el loop de UI).
    if (!devFast) {
        const encParitySrc = join(root, "tests/device/enc-parity.ts");
        if (existsSync(encParitySrc)) {
            runJs(pkg("cli/gen-bundle.mjs"),
                encParitySrc, "generated/elurEncParity.js",
                "--platform", "android");
        }
        // suite de estrés on-device (ui`` end-to-end):
        // am start -e appAsset elurStress.js -e benchmark true
        const stressSrc = join(root, "tests/device/stress.ts");
        if (existsSync(stressSrc)) {
            runJs(pkg("cli/gen-bundle.mjs"),
                stressSrc, "generated/elurStress.js",
                "--platform", "android");
        }
    }

    // 2. copiar a assets vía staging (V16): los archivos se escriben a
    //    assets/.staging/ y se renombran — rename mismo-fs es atómico,
    //    un build a medio hacer no deja assets corruptos. Los elur*
    //    del build anterior que ya no se generan se eliminan (nada de
    //    .hbc/.js residuales de otra versión).
    const staging = join(assets, ".staging");
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const assetFiles = devFast
        ? ["elurSignals.js", "elurApp.js"]
        : ["elurSignals.js", "elurApp.js", "elurEncParity.js", "elurStress.js"];
    for (const f of assetFiles) {
        const src = f === "elurApp.js"
            ? join(project, "generated/elurApp.android.js")
            : join(project, "generated", f);
        if (existsSync(src)) copyFileSync(src, join(staging, f));
    }

    let hbcOk = false;
    let qjscOk = false;
    if (devFast) {
        console.log("[elur] dev-fast: sin HBC/QJSC — el host usa source JS");
    } else {
        // 3. HBC para el engine Hermes (ADR-0016): ES5 → bytecode v99.
        //    Fallo con --require-hbc → build aborta. Sin él: warning y los
        //    .hbc anteriores se borran del staging — el APK nunca mezcla
        //    bytecode de un build previo con JS de este.
        hbcOk = true;
        try {
            for (const b of ["elurSignals", "elurApp"]) {
                const srcJs = b === "elurApp" ? "generated/elurApp.android.js" : `generated/${b}.js`;
                const outEs5 = b === "elurApp" ? "generated/elurApp.android.es5.js" : `generated/${b}.es5.js`;
                runJs(pkg("cli/gen-es5.mjs"), srcJs, outEs5);
                runJs(pkg("cli/gen-hbc.mjs"), outEs5);
                copyFileSync(join(project, `${outEs5.replace(/\.js$/, "")}.hbc`), join(staging, `${b}.hbc`));
            }
        } catch (e) {
            hbcOk = false;
            for (const f of readdirSync(staging)) {
                if (f.endsWith(".hbc")) rmSync(join(staging, f));
            }
            if (requireHbc) {
                console.error(`[elur] gen:hbc FALLÓ con --require-hbc: ${e.message?.split("\n")[0]}`);
                rmSync(staging, { recursive: true, force: true });
                process.exit(1);
            }
            console.warn(`[elur] gen:hbc omitido (${e.message?.split("\n")[0]}) — Hermes usará source JS`);
        }

        // 3b. QJSC para el engine QuickJS (ADR-0157): el mismo .es5.js que
        //    alimenta hermesc → bytecode BC 28 vía qjsc -b -C -s del clone
        //    de referencia (-s único: conserva debug info para stacks de
        //    producción — ADR-0192; mismo árbol que el vendored — ADR-0156). Misma
        //    política que hbc: fallo con --require-qjsc aborta; sin él,
        //    warning y purge — el APK nunca mezcla builds.
        qjscOk = true;
        try {
            for (const b of ["elurSignals", "elurApp"]) {
                const outEs5 = b === "elurApp" ? "generated/elurApp.android.es5.js" : `generated/${b}.es5.js`;
                runJs(pkg("cli/gen-qjsc.mjs"), outEs5);
                copyFileSync(join(project, `${outEs5.replace(/\.js$/, "")}.qjsc`), join(staging, `${b}.qjsc`));
            }
        } catch (e) {
            qjscOk = false;
            for (const f of readdirSync(staging)) {
                if (f.endsWith(".qjsc")) rmSync(join(staging, f));
            }
            if (requireQjsc) {
                console.error(`[elur] gen:qjsc FALLÓ con --require-qjsc: ${e.message?.split("\n")[0]}`);
                rmSync(staging, { recursive: true, force: true });
                process.exit(1);
            }
            console.warn(`[elur] gen:qjsc omitido (${e.message?.split("\n")[0]}) — QuickJS usará source JS`);
        }
    }

    // 4. Swap atómico por archivo + purga de elur* no regenerados.
    const staged = new Set(readdirSync(staging));
    for (const f of readdirSync(assets)) {
        if (/^elur.*\.(js|hbc|qjsc)$/.test(f) && !staged.has(f)) rmSync(join(assets, f));
    }
    for (const f of staged) {
        renameSync(join(staging, f), join(assets, f));
    }
    rmSync(staging, { recursive: true, force: true });
    console.log(`[elur] android → ${assets} (${[...staged].join(", ")}${hbcOk ? " — HBC 99" : ""}${qjscOk ? " — BC 28" : ""})`);

    // 5. Manifiesto de la combinación declarada (V16): versiones +
    //    sha256 de cada asset — un checkout limpio debe reproducirlo.
    runJs(pkg("cli/gen-manifest.mjs"), "--dir", assets,
        ...(engineArg ? ["--engine", engineArg] : []),
        ...(surfaceArg ? ["--surface", surfaceArg] : []));

    // 6. opcional: compilar el APK/AAB (T-6: --aab → bundleRelease para
    //    Play; --splits/-Pelur.splits → APK por ABI + universal;
    //    --minify/-Pelur.minify → R8 + shrinkResources con las
    //    keep-rules generadas de proguard-rules-elur.pro).
    if (withApk || withAab) {
        const task = withAab
            ? (isRelease ? "bundleRelease" : "bundleDebug")
            : (isRelease ? "assembleRelease" : "assembleDebug");
        const props = [
            withSplits ? "-Pelur.splits=true" : null,
            withMinify ? "-Pelur.minify=true" : null,
        ].filter(Boolean);
        const gr = spawnQuiet(gradlewBin(), [...props, task],
            join(project, "targets/android"));
        if (gr.error || gr.status !== 0) process.exit(gr.status ?? 1);
    }
} else if (target === "linux" || target === "ios" || target === "windows") {
    if ((target === "linux" || target === "windows") &&
        !isPlatformInstalled(target, project, root)) {
        console.error(`[elur] plataforma '${target}' no instalada en este proyecto — ejecuta: npx elur add ${target}`);
        process.exit(1);
    }
    // Targets nativos (propuesta targets-nativos-nuevos): el bundle
    // compartido resuelve por PLATFORM_FILE_ORDER (.<plat>. → .native.
    // → base). Linux además integra bindings.linux de los paquetes
    // (ADR-0103 port) → targets/linux/generated/{registrar,sources}.
    if (target === "linux") {
        runJs(pkg("cli/gen-host-integration.mjs"), "--target", "linux",
            "--root", project);
    }
    const targetBundle = `generated/elurApp.${target}.js`;
    const targetEs5 = `generated/elurApp.${target}.es5.js`;
    const targetQjsc = `generated/elurApp.${target}.es5.qjsc`;
    runJs(pkg("cli/gen-signals.mjs"));
    runJs(pkg("cli/gen-bundle.mjs"),
        appEntry ?? defaultAppEntry, targetBundle,
        "--platform", target);
    copyFileSync(join(project, targetBundle), join(project, "generated/elurApp.js"));
    if (devFast) {
        for (const stale of [join(project, targetQjsc), join(project, "generated/elurApp.es5.qjsc")]) {
            if (existsSync(stale)) rmSync(stale, { force: true });
        }
        console.log(`[elur] ${target} (dev-fast) → ${targetBundle}`);
    } else {
        // QJSC es optimización (init −40%, ADR-0157): sin qjsc disponible
        // el host cae a source JS — misma política graceful que android.
        let qjscOk = false;
        try {
            runJs(pkg("cli/gen-es5.mjs"), targetBundle, targetEs5);
            runJs(pkg("cli/gen-qjsc.mjs"), targetEs5);
            copyFileSync(join(project, targetQjsc), join(project, "generated/elurApp.es5.qjsc"));
            qjscOk = true;
        } catch (e) {
            for (const stale of [join(project, targetQjsc), join(project, "generated/elurApp.es5.qjsc")]) {
                if (existsSync(stale)) rmSync(stale, { force: true });
            }
            if (requireQjsc) {
                console.error(`[elur] gen:qjsc FALLÓ con --require-qjsc: ${e.message?.split("\n")[0]}`);
                process.exit(1);
            }
            console.warn(`[elur] gen:qjsc omitido (${e.message?.split("\n")[0]}) — el host cargará source JS`);
        }
        console.log(`[elur] ${target} → ${targetBundle}${qjscOk ? ` + ${targetQjsc}` : " (source — sin qjsc)"}`);
    }
    // Host nativo: el binario se compila una vez por máquina — build
    // lo invoca (paridad con el APK de android); el loop dev pasa
    // --skip-host porque el exe no cambia con cada save de JS.
    const compileHost = args.includes("--compile-host");
    const stageNativeBundle = (outDir) => {
        const outGen = join(outDir, "generated");
        mkdirSync(outGen, { recursive: true });
        const sigSrc = join(project, "generated/elurSignals.js");
        if (existsSync(sigSrc)) copyFileSync(sigSrc, join(outGen, "elurSignals.js"));
        const appSrc = join(project, targetBundle);
        if (existsSync(appSrc)) copyFileSync(appSrc, join(outGen, "elurApp.js"));
        const qjscSrc = join(project, targetQjsc);
        if (existsSync(qjscSrc)) copyFileSync(qjscSrc, join(outGen, "elurApp.es5.qjsc"));
    };
    if (target === "linux" && !args.includes("--skip-host")) {
        const localCmake = existsSync(join(project, "targets/linux/CMakeLists.txt")) &&
            resolve(project) !== resolve(root);
        const prebuilt = !compileHost && !localCmake
            ? findLinuxHostBin(project, root)
            : null;
        if (prebuilt) {
            const distLinux = join(project, "dist/linux");
            mkdirSync(distLinux, { recursive: true });
            const dstBin = join(distLinux, "elur-linux");
            copyFileSync(prebuilt, dstBin);
            chmodSync(dstBin, 0o755);
            stageNativeBundle(distLinux);
            console.log(`[elur] host → ${dstBin} (prebuilt listo)`);
        } else {
            const hostDir = findLinuxHostSource(project, root);
            if (process.platform === "linux") {
                if (!hostDir) {
                    console.warn("[elur] fuentes de @elurjs/linux no encontradas — host sin compilar");
                } else {
                    const buildDir = join(hostDir, "build");
                    if (!existsSync(join(buildDir, "CMakeCache.txt"))) {
                        run("cmake", "-B", buildDir, "-S", hostDir,
                            `-DELUR_NATIVE_DIR=${join(root, "native")}`,
                            ...(process.env.ELUR_QJS_DIR ? [`-DELUR_QJS_DIR=${process.env.ELUR_QJS_DIR}`] : []));
                    }
                    run("cmake", "--build", buildDir, "-j4");
                    console.log(`[elur] host → ${buildDir}/elur-linux`);
                }
            } else if (hostDir) {
                console.log("[elur] host linux sin compilar aquí — el binario lo produce cmake en Linux o @elurjs/linux-x64");
            }
        }
    }
    if (target === "windows" && !args.includes("--skip-host")) {
        const localVcx = existsSync(join(project, "targets/windows/elur-windows.vcxproj")) &&
            resolve(project) !== resolve(root);
        const prebuilt = !compileHost && !localVcx
            ? findWindowsHostBin(project, root)
            : null;
        if (prebuilt) {
            const distWin = join(project, "dist/windows");
            mkdirSync(distWin, { recursive: true });
            const dstExe = join(distWin, "elur-windows.exe");
            copyFileSync(prebuilt, dstExe);
            const bootDll = join(dirname(prebuilt), "Microsoft.WindowsAppRuntime.Bootstrap.dll");
            if (existsSync(bootDll)) {
                copyFileSync(bootDll, join(distWin, "Microsoft.WindowsAppRuntime.Bootstrap.dll"));
            }
            stageNativeBundle(distWin);
            console.log(`[elur] host → ${dstExe} (prebuilt listo, sin MSBuild)`);
        } else {
            const vcxproj = findWindowsHostVcxproj(project, root);
            if (process.platform === "win32") {
                if (!vcxproj) {
                    console.warn("[elur] elur-windows.vcxproj no encontrado — host sin compilar");
                } else {
                    run("msbuild", vcxproj,
                        "/p:Configuration=Release", "/p:Platform=x64", "/restore",
                        `/p:ElurNativeDir=${join(root, "native")}`,
                        ...(process.env.ELUR_QJS_DIR ? [`/p:ElurQjsDir=${process.env.ELUR_QJS_DIR}`] : []));
                    console.log(`[elur] host → ${join(dirname(vcxproj), "x64/Release/elur-windows.exe")}`);
                }
            } else if (vcxproj) {
                console.log("[elur] host windows sin compilar aquí — en Windows usa @elurjs/windows-x64 prebuilt o msbuild");
            }
        }
    }
} else {
    console.error(`[elur] target desconocido: ${target} (web|android|linux|ios|windows)`);
    process.exit(1);
}
