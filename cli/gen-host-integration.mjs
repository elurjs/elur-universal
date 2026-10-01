#!/usr/bin/env bun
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
} from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
    generateAndroidModuleRegistrar,
    mergeAndroidManifestPermissions,
    mergeGradleModuleSources,
} from "../src/native/hostArtifacts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const root = args.includes("--root")
    ? resolve(args[args.indexOf("--root") + 1])
    : resolve(__dirname, "..");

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
    const nm = join(root, "node_modules");
    if (existsSync(nm)) {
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

// 1. Permisos → AndroidManifest (ADR-0102)
const perms = [];
for (const m of manifests) {
    for (const p of m.permissions ?? []) {
        if (typeof p?.android === "string") {
            perms.push({ perm: p.android, pkg: m.name });
        }
    }
}
const manifestPath = join(root, MANIFEST_XML);
const before = readFileSync(manifestPath, "utf8");
const after = mergeAndroidManifestPermissions(before, perms);
if (after !== before) {
    writeFileSync(manifestPath, after);
}
console.log(
    `[host-integration] manifest: ${perms.length} permiso(s) declarados, ` +
    `${(after.match(/<uses-permission/g) ?? []).length} en el xml` +
    (after !== before ? " (actualizado)" : " (sin cambios)"));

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
if (prev !== registrarSrc) {
    writeFileSync(registrarPath, registrarSrc);
}
console.log(
    `[host-integration] registrar: ${bindings.length} binding(s) ` +
    `(${bindings.map((b) => b.className.split(".").pop()).join(", ") || "—"})` +
    (prev !== registrarSrc ? " — actualizado" : " — sin cambios"));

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
if (ktsAfter !== ktsBefore) {
    writeFileSync(gradlePath, ktsAfter);
}
console.log(
    `[host-integration] sourceSets: ${srcDirs.length} srcDir(s) de paquete` +
    (ktsAfter !== ktsBefore ? " — actualizado" : " — sin cambios"));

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
if (bad) process.exit(1);
