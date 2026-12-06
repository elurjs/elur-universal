#!/usr/bin/env node
// cli/gen-host-integration.mjs — integración de paquetes con el host
// Android (ADR-0102/0103): lee los elur.plugin.json del grafo y
//  1. materializa los PermissionDecl.android como bloque gestionado en
//     AndroidManifest.xml (sourceSets no mergean manifests de paquete)
//  2. emite ElurModuleRegistrar.kt — registerModule por
//     bindings.android.class (PackageList/GeneratedPluginRegistrant)
//
//   bun cli/gen-host-integration.mjs [--root <dir>]
//
// Fuentes de manifests: packages/* (workspace) + node_modules
// (consumidor). Dedupe por moduleName — el primero gana, se reporta.
// TODO-D4 (residual): AAR de paquetes — con librerías publicadas el
// merger de Gradle hace esto solo; este paso queda como verificación.

import {
    existsSync, readdirSync, readFileSync, writeFileSync, realpathSync,
    mkdirSync, copyFileSync, rmSync,
} from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFontLicenses } from "./font-license.mjs";
import { findLinuxHostSource, findWorkspaceBoundary } from "./lib-platforms.mjs";
import {
    applyAppConfigGradle,
    applyAppConfigManifestScheme,
    applyAppConfigStrings,
    appPermissionsToAndroidRefs,
    generateAndroidModuleRegistrar,
    generateFontsManifest,
    generateLinuxModuleArtifacts,
    generateProguardKeepRules,
    mergeAndroidManifestPermissions,
    mergeGradleModuleSources,
} from "../src/native/hostArtifacts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const target = args.includes("--target")
    ? args[args.indexOf("--target") + 1]
    : "android";
const root = args.includes("--root")
    ? resolve(args[args.indexOf("--root") + 1])
    : resolve(__dirname, "..");

// --check (gate CI): nada se escribe — cada artefacto generado se
// compara con lo que hay en disco y cualquier drift es exit 1 con la
// lista de ficheros afectados. Cubre "plugin add olvidado" y ediciones
// manuales de los bloques gestionados.
const CHECK = args.includes("--check");
const drift = [];
function emit(path, content) {
    const prev = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (prev === content) return false;
    if (CHECK) {
        drift.push(relative(root, path));
        return true;
    }
    writeFileSync(path, content);
    return true;
}
function emitBinary(path, srcAbs) {
    if (CHECK) {
        let ok = existsSync(path);
        if (ok) {
            const a = readFileSync(srcAbs), b = readFileSync(path);
            ok = a.length === b.length && a.equals(b);
        }
        if (!ok) drift.push(relative(root, path));
        return true;
    }
    copyFileSync(srcAbs, path);
    return true;
}
function emitRm(path) {
    if (!existsSync(path)) return;
    if (CHECK) { drift.push(relative(root, path) + " (residual)"); return; }
    rmSync(path, { recursive: true, force: true });
}
function gate() {
    if (!CHECK) return;
    if (drift.length) {
        console.error(`[host-integration] --check: ${drift.length} artefacto(s) ` +
            `desincronizados — corre 'bun cli/gen-host-integration.mjs' y commitea:`);
        for (const d of drift) console.error(`  - ${d}`);
        process.exit(1);
    }
    console.log("[host-integration] --check: artefactos en sync");
    process.exit(0);
}

const MANIFEST_XML =
    "targets/android/app/src/main/AndroidManifest.xml";
const REGISTRAR_KT =
    "targets/android/app/src/main/java/com/elur/universal/ElurModuleRegistrar.kt";

function collectManifests() {
    const files = [];
    const seen = new Set();
    const push = (p) => {
        if (!existsSync(p)) return;
        const real = realpathSync(p); // workspace symlinks → mismo file
        if (!seen.has(real)) { seen.add(real); files.push(p); }
    };
    const pkgDir = join(root, "packages");
    if (existsSync(pkgDir)) {
        for (const d of readdirSync(pkgDir)) {
            push(join(pkgDir, d, "elur.plugin.json"));
        }
    }
    const scanNodeModules = (nm) => {
        if (!existsSync(nm)) return;
        for (const d of readdirSync(nm)) {
            if (d.startsWith("@")) {
                const scopeDir = join(nm, d);
                for (const s of readdirSync(scopeDir)) {
                    push(join(scopeDir, s, "elur.plugin.json"));
                }
            } else {
                push(join(nm, d, "elur.plugin.json"));
            }
        }
    };
    scanNodeModules(join(root, "node_modules"));
    const wsBoundary = findWorkspaceBoundary(root);
    if (wsBoundary !== resolve(root)) {
        scanNodeModules(join(wsBoundary, "node_modules"));
    }
    return files;
}

const manifests = [];
{
    const seenModules = new Set();
    for (const f of collectManifests()) {
        const m = JSON.parse(readFileSync(f, "utf8"));
        if (seenModules.has(m.moduleName)) {
            console.warn(
                `[host-integration] moduleName '${m.moduleName}' duplicado ` +
                `(${m.name}) — gana el primero`);
            continue;
        }
        seenModules.add(m.moduleName);
        m.__dir = dirname(realpathSync(f));
        manifests.push(m);
    }
}

// ── Linux: bindings.linux → registrar.cpp + module_sources.cmake ───
// (ADR-0103 port — el merge de permisos/manifests es solo Android).
if (target === "linux") {
    const frameworkRoot = resolve(__dirname, "..");
    const isMonorepo = resolve(root) === frameworkRoot;
    const hostSrc = findLinuxHostSource(root, frameworkRoot);
    const genDir = isMonorepo || existsSync(join(root, "targets/linux/CMakeLists.txt"))
        ? join(root, "targets/linux/generated")
        : hostSrc
            ? join(hostSrc, "generated")
            : null;
    const bindings = [];
    for (const m of manifests) {
        const b = m.bindings?.linux;
        if (!b?.register || !m.platforms?.includes("linux")) continue;
        const baseDir = genDir ? dirname(genDir) : root;
        const sources = (b.sources ?? []).map((s) =>
            isMonorepo
                ? relative(root, join(m.__dir, s)).replaceAll("\\", "/")
                : relative(baseDir, join(m.__dir, s)).replaceAll("\\", "/"));
        for (const s of sources) {
            const probe = isMonorepo ? join(root, s) : resolve(baseDir, s);
            if (!existsSync(probe)) {
                console.warn(
                    `[host-integration] ${m.name}: fuente ${s} no existe — omitida`);
            }
        }
        bindings.push({
            register: b.register,
            sources: sources.filter((s) =>
                existsSync(isMonorepo ? join(root, s) : resolve(baseDir, s))),
        });
    }
    if (genDir && (isMonorepo || bindings.length > 0)) {
        const art = generateLinuxModuleArtifacts(bindings);
        mkdirSync(genDir, { recursive: true });
        for (const [file, content] of [
            ["elur_module_registrar.cpp", art.registrar],
            ["module_sources.cmake", art.sources],
        ]) {
            emit(join(genDir, file), content);
        }
    }
    console.log(
        `[host-integration] linux: ${bindings.length} binding(s) ` +
        `(${bindings.map((b) => b.register).join(", ") || "—"})`);

    // Fuentes (ADR-0135, port del lane Android): elur.app.json +
    // plugin.json de paquetes → generated/fonts/ junto al bundle —
    // el host las registra en fontconfig al arranque (familia
    // declarada → familia real del archivo vía alias).
    const cfgPath = args.includes("--config")
        ? resolve(args[args.indexOf("--config") + 1])
        : join(process.cwd(), "elur.app.json");
    const fonts = [];
    if (existsSync(cfgPath)) {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        for (const f of cfg.fonts ?? [])
            fonts.push({ ...f, __dir: dirname(cfgPath) });
    }
    for (const m of manifests) {
        for (const f of m.fonts ?? []) fonts.push({ ...f, __dir: m.__dir });
    }
    const fontsDir = join(root, "generated/fonts");
    if (fonts.length) {
        mkdirSync(fontsDir, { recursive: true });
        let copied = 0;
        for (const f of fonts) {
            if (!f.family || !f.src) continue;
            const srcAbs = resolve(f.__dir, f.src);
            const file = f.src.split("/").pop();
            if (!existsSync(srcAbs)) {
                console.warn(`[host-integration] font ${f.family}: ${f.src} no existe — omitida`);
                continue;
            }
            emitBinary(join(fontsDir, file), srcAbs);
            copied++;
        }
        const licCopied = CHECK ? 0 : copyFontLicenses(
            fonts.map((f) => resolve(f.__dir, f.src ?? "")), fontsDir);
        emit(join(fontsDir, "fonts.json"), generateFontsManifest(fonts));
        console.log(`[host-integration] linux fonts: ${copied} archivo(s)` +
            `${licCopied ? ` + ${licCopied} licencia(s)` : ""} → generated/fonts/`);
    } else {
        emitRm(fontsDir);
    }
    gate();
    process.exit(0);
}

// 1. Permisos → AndroidManifest (ADR-0102 + permisos declarativos de elur.app.json)
const perms = [];
for (const m of manifests) {
    for (const p of m.permissions ?? []) {
        if (typeof p?.android === "string") {
            perms.push({ perm: p.android, pkg: m.name });
        }
    }
}
const earlyCfgPath = args.includes("--app-config")
    ? resolve(args[args.indexOf("--app-config") + 1])
    : join(process.cwd(), "elur.app.json");
if (existsSync(earlyCfgPath)) {
    try {
        const earlyCfg = JSON.parse(readFileSync(earlyCfgPath, "utf8"));
        perms.push(...appPermissionsToAndroidRefs(earlyCfg?.permissions));
    } catch { /* el bloque 5 reporta JSON inválido */ }
}
const manifestPath = join(root, MANIFEST_XML);
const before = readFileSync(manifestPath, "utf8");
const after = mergeAndroidManifestPermissions(before, perms);
emit(manifestPath, after);
console.log(
    `[host-integration] manifest: ${perms.length} permiso(s) declarados, ` +
    `${(after.match(/<uses-permission/g) ?? []).length} en el xml` +
    (after !== before ? (CHECK ? " (DRIFT)" : " (actualizado)") : " (sin cambios)"));

// 2. Bindings → ElurModuleRegistrar.kt (ADR-0103)
const bindings = [];
for (const m of manifests) {
    const cls = m.bindings?.android?.class;
    if (!cls) continue;
    if (m.platforms?.includes("android")) {
        bindings.push({ className: cls, ctor: m.bindings.android.ctor });
    }
}
const registrarPath = join(root, REGISTRAR_KT);
const registrarSrc = generateAndroidModuleRegistrar(bindings);
const prev = existsSync(registrarPath)
    ? readFileSync(registrarPath, "utf8") : null;
emit(registrarPath, registrarSrc);
console.log(
    `[host-integration] registrar: ${bindings.length} binding(s) ` +
    `(${bindings.map((b) => b.className.split(".").pop()).join(", ") || "—"})` +
    (prev !== registrarSrc ? (CHECK ? " — DRIFT" : " — actualizado") : " — sin cambios"));

// 3. SourceSets de paquetes → bloque gestionado en build.gradle.kts:
//    la app compila los bindings Kotlin desde el paquete (workspace o
//    node_modules) — la ruta es relativa a targets/android/app/.
const gradlePath =
    join(root, "targets/android/app/build.gradle.kts");
const appDir = dirname(gradlePath);
const srcDirs = [];
for (const m of manifests) {
    if (!m.bindings?.android?.class || !m.platforms?.includes("android")) {
        continue;
    }
    const d = join(m.__dir, "android/src/main/java");
    if (!existsSync(d)) {
        console.warn(
            `[host-integration] ${m.name}: bindings.android.class sin ` +
            `carpeta android/src/main/java — se omite del sourceSet`);
        continue;
    }
    srcDirs.push(relative(appDir, d));
}
const ktsBefore = readFileSync(gradlePath, "utf8");
const ktsAfter = mergeGradleModuleSources(ktsBefore, srcDirs);
emit(gradlePath, ktsAfter);
console.log(
    `[host-integration] sourceSets: ${srcDirs.length} srcDir(s) de paquete` +
    (ktsAfter !== ktsBefore ? (CHECK ? " — DRIFT" : " — actualizado") : " — sin cambios"));

// 4. Keep rules R8 (T-6): clases instanciadas por el registrant +
//    entry points JNI del shell → app/proguard-rules-elur.pro.
const proPath =
    join(root, "targets/android/app/proguard-rules-elur.pro");
const proSrc = generateProguardKeepRules(bindings);
const proPrev = existsSync(proPath) ? readFileSync(proPath, "utf8") : null;
emit(proPath, proSrc);
console.log(
    `[host-integration] proguard: ${bindings.length} keep(s) de binding` +
    (proPrev !== proSrc ? (CHECK ? " — DRIFT" : " — actualizado") : " — sin cambios"));

// 5. Identidad de app (ADR-0103 §3/T-2): elur.app.json → defaultConfig,
//    strings.xml y scheme del deep-link. Se lee del cwd (raíz de la app
//    consumidora) o de --config <path>; el repo del framework no lo
//    tiene → la sección es no-op en builds internos.
const cfgPath = args.includes("--config")
    ? resolve(args[args.indexOf("--config") + 1])
    : join(process.cwd(), "elur.app.json");
let cfgChanged = 0;
if (existsSync(cfgPath)) {
    let cfg;
    try {
        cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    } catch (e) {
        console.error(`[host-integration] elur.app.json inválido: ${e.message}`);
        process.exit(1);
    }
    const apply = (path, fn) => {
        if (!existsSync(path)) return;
        const b = readFileSync(path, "utf8");
        const a = fn(b, cfg);
        if (a !== b) { emit(path, a); cfgChanged++; }
    };
    apply(gradlePath, applyAppConfigGradle);
    apply(manifestPath, applyAppConfigManifestScheme);
    apply(join(root, "targets/android/app/src/main/res/values/strings.xml"),
        applyAppConfigStrings);
    console.log(
        `[host-integration] elur.app.json (${cfgPath}) aplicada` +
        (cfgChanged ? ` — ${cfgChanged} artefacto(s)${CHECK ? " DRIFT" : ""}` : " — sin cambios"));

    // 5b. Fuentes (ADR-0135): elur.app.json + elur.plugin.json de los
    //     paquetes → assets/fonts/ + fonts.json (manifiesto familia→caras
    //     que ElurFontRegistry carga en runtime). `src` es relativa a la
    //     raíz de quien la declara (app o paquete).
    const fonts = Array.isArray(cfg.fonts) ? cfg.fonts.map(f => ({ ...f, __dir: dirname(cfgPath) })) : [];
    for (const m of manifests) {
        for (const f of m.fonts ?? []) fonts.push({ ...f, __dir: m.__dir });
    }
    const fontsDir = join(root, "targets/android/app/src/main/assets/fonts");
    if (fonts.length) {
        mkdirSync(fontsDir, { recursive: true });
        let copied = 0;
        for (const f of fonts) {
            if (!f.family || !f.src) continue;
            const srcAbs = resolve(f.__dir, f.src);
            const file = f.src.split("/").pop();
            if (!existsSync(srcAbs)) {
                console.warn(`[host-integration] font ${f.family}: ${f.src} no existe — omitida`);
                continue;
            }
            emitBinary(join(fontsDir, file), srcAbs);
            copied++;
        }
        const licCopied = CHECK ? 0 : copyFontLicenses(
            fonts.map((f) => resolve(f.__dir, f.src ?? "")), fontsDir);
        emit(join(fontsDir, "fonts.json"), generateFontsManifest(fonts));
        console.log(`[host-integration] fonts: ${copied} archivo(s)` +
            `${licCopied ? ` + ${licCopied} licencia(s)` : ""} → assets/fonts/ + fonts.json`);
    } else {
        // La app ya no declara fuentes — el registro residual confundiría.
        emitRm(fontsDir);
    }
} else {
    console.log("[host-integration] sin elur.app.json — identidad del template");
}

// 6. Avisos OSS → assets/oss-notices.txt: ElurLicensesActivity lo muestra
//    vía deep link reservado scheme://app/_licenses. Fuente: el
//    THIRD_PARTY_NOTICES.md de la raíz del proyecto (app consumidora o
//    framework).
const noticesSrc = join(root, "THIRD_PARTY_NOTICES.md");
const noticesDst =
    join(root, "targets/android/app/src/main/assets/oss-notices.txt");
if (existsSync(noticesSrc)) {
    const changed = emit(noticesDst, readFileSync(noticesSrc, "utf8"));
    console.log(`[host-integration] oss-notices: asset` +
        (changed ? (CHECK ? " — DRIFT" : " — actualizado") : " — sin cambios"));
} else {
    emitRm(noticesDst);
    console.log("[host-integration] sin THIRD_PARTY_NOTICES.md — oss-notices omitido");
}

// Reporte: plataforma android declarada sin binding → fail-loud.
let bad = 0;
for (const m of manifests) {
    if (m.platforms?.includes("android") && !m.bindings?.android?.class) {
        bad++;
        console.error(
            `[host-integration] ${m.name}: platform 'android' sin ` +
            `bindings.android.class — el registrant no puede instanciarlo`);
    }
}
gate();
if (bad) process.exit(1);
