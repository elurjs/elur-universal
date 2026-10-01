#!/usr/bin/env bun
// cli/plugin-manifest.mjs — capa 2 del contrato de módulos (ADR-0077,
// §8.4/§14): genera y verifica `elur.plugin.json` desde el def TS
// (fuente de autoría — D-A).
//
//   elur plugin manifest <defFile.ts> [--export NAME]
//        [--pkg @scope/name] [--web <entry>] [--out <file>]
//   elur plugin check    <defFile.ts> [--export NAME] [--manifest <file>]
//   elur plugin sync     <dir...>
//   elur plugin codegen  <defFile.ts> --lang ts|kotlin [--export NAME]
//        [--pkg kotlin.pkg] [--out <file>]
//
// manifest — escribe elur.plugin.json junto al def (o --out).
// check    — regenera y compara con el manifest existente: drift → exit 1.
// sync     — por cada elur.plugin.json en los dirs: localiza el def del
//            paquete, regenera y compara; reporta capabilities
//            duplicadas entre manifests. Deriva o def ausente → exit 1.
// codegen  — capa 4 (ADR-0081): facade TS tipado o esqueleto Kotlin del
//            def, a stdout o --out. Los mocks NO se generan: son
//            createModuleMock(def) en runtime — derivados del def, sin
//            artefacto que derivar.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
    checkDuplicateCapabilities,
    checkPluginManifestShape,
    defToPluginManifest,
    verifyPluginManifest,
} from "../src/native/pluginManifest";
import {
    generateKotlinModule,
    generateTsApi,
} from "../src/native/codegen";

const args = process.argv.slice(2);
const cmd = args[0];           // manifest | check | sync | codegen
const positional = args.slice(1).filter((a) => !a.startsWith("--"));

function opt(name) {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
}

if (cmd !== "manifest" && cmd !== "check" && cmd !== "sync" && cmd !== "codegen") {
    console.error(
        "uso: elur plugin manifest <defFile.ts> [--export NAME] " +
        "[--pkg @scope/name] [--web entry] [--out elur.plugin.json]\n" +
        "     elur plugin check <defFile.ts> [--export NAME] [--manifest file]\n" +
        "     elur plugin sync <dir...>\n" +
        "     elur plugin codegen <defFile.ts> --lang ts|kotlin " +
        "[--export NAME] [--pkg kotlin.pkg] [--out file]",
    );
    process.exit(1);
}

function isDef(v) {
    return !!v && typeof v === "object" &&
        typeof v.name === "string" &&
        typeof v.abiVersion === "number" &&
        Array.isArray(v.capabilities);
}

async function loadDefs(defFile) {
    const mod = await import(resolve(defFile));
    const found = [];
    for (const k of Object.keys(mod)) {
        if (isDef(mod[k])) found.push({ exportName: k, def: mod[k] });
    }
    return found;
}

async function pickDef(defFile) {
    const exportName = opt("--export");
    const defs = await loadDefs(defFile);
    if (exportName) {
        const hit = defs.find((d) => d.exportName === exportName);
        if (!hit) {
            console.error(
                `[plugin] ${defFile}: export '${exportName}' no es NativeModuleDef` +
                (defs.length ? ` (candidatos: ${defs.map((d) => d.exportName)})` : ""),
            );
            process.exit(1);
        }
        return hit.def;
    }
    if (defs.length !== 1) {
        console.error(
            `[plugin] ${defFile}: ${defs.length} defs exportadas ` +
            `(${defs.map((d) => d.exportName).join(",") || "ninguna"})` +
            " — indicar --export",
        );
        process.exit(1);
    }
    return defs[0].def;
}

async function cmdManifest() {
    const defFile = positional[0];
    if (!defFile || !existsSync(defFile)) {
        console.error(`[plugin] defFile no encontrado: ${defFile}`);
        process.exit(1);
    }
    const def = await pickDef(defFile);
    const pkg = opt("--pkg") ?? `@elurjs/${def.name.replace(/^elur\./, "")}`;
    if (opt("--web")) {
        console.warn(
            "[plugin] --web obsoleto: declarar fallback.web en el def " +
            "(ADR-0082 — el def es la fuente de autoría)");
    }
    const out = opt("--out") ?? join(dirname(resolve(defFile)), "elur.plugin.json");
    // ADR-0103: bindings es autorable — regenerar preserva los campos
    // que no derivan del def.
    const existing = existsSync(out)
        ? JSON.parse(readFileSync(out, "utf8")) : undefined;
    const manifest = defToPluginManifest(def, { name: pkg, preserve: existing });
    writeFileSync(out, JSON.stringify(manifest, null, 4) + "\n");
    console.log(`[plugin] ${out} ← ${defFile} (${def.name}@${def.version})`);
}

async function cmdCheck() {
    const defFile = positional[0];
    if (!defFile || !existsSync(defFile)) {
        console.error(`[plugin] defFile no encontrado: ${defFile}`);
        process.exit(1);
    }
    const def = await pickDef(defFile);
    const manifestPath = opt("--manifest") ??
        join(dirname(resolve(defFile)), "elur.plugin.json");
    if (!existsSync(manifestPath)) {
        console.error(`[plugin] manifest ausente: ${manifestPath} — generar con 'gen'`);
        process.exit(1);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const shapeErrs = checkPluginManifestShape(manifest);
    const drift = shapeErrs.length ? shapeErrs : verifyPluginManifest(manifest, def);
    if (drift.length) {
        console.error(`[plugin] DERIVA en ${manifestPath}:`);
        for (const d of drift) console.error(`  - ${d}`);
        process.exit(1);
    }
    console.log(`[plugin] ${manifestPath} en sync con ${def.name}@${def.version}`);
}

async function findManifests(dir, out) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory() && e.name !== "node_modules" && e.name[0] !== ".") {
            await findManifests(p, out);
        } else if (e.isFile() && e.name === "elur.plugin.json") {
            out.push(p);
        }
    }
    return out;
}

async function cmdSync() {
    const dirs = positional;
    if (!dirs.length) {
        console.error("[plugin] sync requiere al menos un directorio");
        process.exit(1);
    }
    const manifests = await Promise.all(
        dirs.map((d) => findManifests(resolve(d), [])),
    ).then((r) => r.flat());
    if (!manifests.length) {
        console.error(`[plugin] sin elur.plugin.json en ${dirs.join(", ")}`);
        process.exit(1);
    }
    const parsed = [];
    let bad = 0;
    for (const mPath of manifests) {
        const manifest = JSON.parse(readFileSync(mPath, "utf8"));
        parsed.push(manifest);
        const errs = checkPluginManifestShape(manifest);
        if (errs.length) {
            bad++;
            console.error(`[plugin] ${mPath} mal formado:`);
            for (const e of errs) console.error(`  - ${e}`);
            continue;
        }
        // Def del paquete: el .ts bajo el dir del manifest que exporte
        // un def cuyo name coincida con moduleName — el manifest vive
        // en la raíz del paquete, el def típicamente en src/.
        const dir = dirname(mPath);
        const candidates = [];
        (function walk(d) {
            for (const e of readdirSync(d, { withFileTypes: true })) {
                if (e.isDirectory() && e.name !== "node_modules" &&
                    e.name[0] !== ".") walk(join(d, e.name));
                else if (e.isFile() && e.name.endsWith(".ts") &&
                    !e.name.endsWith(".d.ts")) candidates.push(join(d, e.name));
            }
        })(dir);
        let hit = null;
        for (const f of candidates) {
            for (const d of await loadDefs(f)) {
                if (d.def.name === manifest.moduleName) hit = d.def;
            }
        }
        if (!hit) {
            bad++;
            console.error(
                `[plugin] ${mPath}: ningún .ts del dir exporta def '${manifest.moduleName}'`);
            continue;
        }
        const drift = verifyPluginManifest(manifest, hit);
        if (drift.length) {
            bad++;
            console.error(`[plugin] DERIVA ${mPath} ↔ ${hit.name}:`);
            for (const d of drift) console.error(`  - ${d}`);
        }
        // §14.1 + ADR-0082: plataforma declarada → binding presente en
        // el paquete. Nativas = carpeta <pkg>/<platform>; "web" =
        // fichero `fallback.web` auto-registrable. Módulos internos del
        // framework tienen el binding en targets/<p>/ — warning, no
        // fallo, hasta que viajen empaquetados.
        for (const p of manifest.platforms) {
            if (p === "web") {
                const web = manifest.fallback?.web;
                if (!web) {
                    bad++;
                    console.error(
                        `[plugin] ${mPath}: 'web' en platforms sin ` +
                        `fallback.web — declarar la variante en el def`);
                } else if (!existsSync(join(dir, web))) {
                    bad++;
                    console.error(
                        `[plugin] ${mPath}: fallback.web '${web}' ` +
                        `no existe en ${dir}`);
                }
                continue;
            }
            // ADR-0103: plataforma nativa declarada → binding para el
            // registrant generado (gen-host-integration lo emitiría
            // roto sin la clase). ctor ⊆ {activity, context,
            // application} — otros receivers son deuda futura.
            const cls = manifest.bindings?.[p]?.class;
            if (p === "android") {
                if (!cls) {
                    bad++;
                    console.error(
                        `[plugin] ${mPath}: platform 'android' sin ` +
                        `bindings.android.class — el registrant ` +
                        `generado no puede instanciarlo`);
                } else {
                    const ctor = manifest.bindings.android.ctor ?? [];
                    for (const a of ctor) {
                        if (!["activity", "context", "application"].includes(a)) {
                            bad++;
                            console.error(
                                `[plugin] ${mPath}: bindings.android.ctor ` +
                                `'${a}' fuera de {activity,context,application}`);
                        }
                    }
                }
            }
            if (!existsSync(join(dir, p))) {
                console.warn(
                    `[plugin] ${mPath}: plataforma '${p}' sin carpeta ` +
                    `${p}/ (binding externo o pendiente de empaquetar)`);
            }
        }
    }
    const dups = checkDuplicateCapabilities(parsed);
    for (const cap in dups) {
        bad++;
        console.error(
            `[plugin] capability duplicada '${cap}': ${dups[cap].join(", ")}`);
    }
    if (bad) process.exit(1);
    console.log(`[plugin] ${manifests.length} manifest(s) en sync, sin capabilities duplicadas`);
}

async function cmdCodegen() {
    const defFile = positional[0];
    if (!defFile || !existsSync(defFile)) {
        console.error(`[plugin] defFile no encontrado: ${defFile}`);
        process.exit(1);
    }
    const lang = opt("--lang");
    if (lang !== "ts" && lang !== "kotlin") {
        console.error("[plugin] codegen requiere --lang ts|kotlin " +
            "(el mock es createModuleMock(def) — runtime, no artefacto)");
        process.exit(1);
    }
    const def = await pickDef(defFile);
    const out = lang === "ts"
        ? generateTsApi(def)
        : generateKotlinModule(def, { pkg: opt("--pkg") });
    const f = opt("--out");
    if (f) {
        writeFileSync(f, out);
        console.log(`[plugin] ${f} ← ${defFile} (${def.name}@${def.version}, ${lang})`);
    } else {
        process.stdout.write(out);
    }
}

if (cmd === "manifest") await cmdManifest();
else if (cmd === "check") await cmdCheck();
else if (cmd === "codegen") await cmdCodegen();
else await cmdSync();
