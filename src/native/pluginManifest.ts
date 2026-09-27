// elur.plugin.json — generación y verificación anti-deriva
// (§6.2.7/§6.2.9, ADR-0077). DOM-free: funciones puras sobre def +
// manifest — el I/O de archivos vive en cli/plugin-manifest.mjs.

import { NATIVE_ABI_VERSION, PLATFORM_NAMES } from "./manifest";
import type { PluginManifest } from "./manifest";
import { defineNativeModule } from "./module";
import type { NativeModuleDef } from "./module";

export type { PluginManifest };

function sortedKeys(m: Record<string, unknown> | undefined): string[] {
    return m ? Object.keys(m).sort() : [];
}

function sortedCopy(a: string[]): string[] {
    return a.slice().sort();
}

function sameList(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/**
 * Genera el manifest del def (D-A: el literal TS es la fuente — el JSON
 * es consumo de tooling). `opts.name` es el paquete ("@elurjs/camera");
 * `platforms`/`fallback` salen del def — `platforms` por defecto es
 * todas las conocidas.
 */
export function defToPluginManifest(
    def: NativeModuleDef,
    opts: { name: string },
): PluginManifest {
    defineNativeModule(def); // fail-loud — un def inválido no se emite
    const manifest: PluginManifest = {
        name: opts.name,
        moduleName: def.name,
        abiVersion: def.abiVersion,
        version: def.version,
        platforms: sortedCopy(def.platforms ?? PLATFORM_NAMES),
        capabilities: sortedCopy(def.capabilities),
        exports: {
            commands: sortedKeys(def.commands),
            hostObjects: sortedKeys(def.hostObjects),
            platformViews: sortedKeys(def.platformViews),
            sharedMemory: sortedKeys(def.sharedMemory),
            types: sortedKeys(def.types),
        },
    };
    const perms = (def.permissions ?? []).map((p) => p.id).sort();
    if (perms.length) manifest.permissions = perms;
    if (def.fallback) manifest.fallback = def.fallback;
    return manifest;
}

/**
 * Verificación anti-deriva (§8.4/P8): compara el manifest publicado con
 * lo que el def dice hoy. Devuelve la lista de derivas — vacía = sync.
 * `name` (paquete) no existe en el def — solo se exige presente.
 */
export function verifyPluginManifest(
    manifest: PluginManifest,
    def: NativeModuleDef,
): string[] {
    const drift: string[] = [];
    const expect = defToPluginManifest(def, { name: manifest.name });
    if (!manifest.name) drift.push("name ausente (paquete requerido)");
    if (manifest.moduleName !== expect.moduleName) {
        drift.push(`moduleName ${manifest.moduleName} != ${expect.moduleName}`);
    }
    if (manifest.abiVersion !== expect.abiVersion) {
        drift.push(`abiVersion ${manifest.abiVersion} != ${expect.abiVersion}`);
    }
    if (manifest.version !== expect.version) {
        drift.push(`version ${manifest.version} != ${expect.version}`);
    }
    for (const field of ["commands", "hostObjects", "platformViews", "sharedMemory", "types"] as const) {
        const got = sortedCopy(manifest.exports?.[field] ?? []);
        const want = expect.exports[field];
        if (!sameList(got, want)) {
            drift.push(
                `exports.${field} [${got.join(",")}] != [${want.join(",")}]`);
        }
    }
    const gotCaps = sortedCopy(manifest.capabilities ?? []);
    if (!sameList(gotCaps, expect.capabilities)) {
        drift.push(
            `capabilities [${gotCaps.join(",")}] != [${expect.capabilities.join(",")}]`);
    }
    const gotPerms = sortedCopy(manifest.permissions ?? []);
    const wantPerms = expect.permissions ?? [];
    if (!sameList(gotPerms, wantPerms)) {
        drift.push(
            `permissions [${gotPerms.join(",")}] != [${wantPerms.join(",")}]`);
    }
    if ((manifest.fallback?.web ?? null) !== (expect.fallback?.web ?? null)) {
        drift.push(
            `fallback.web ${manifest.fallback?.web ?? "(ausente)"} != ` +
            `${expect.fallback?.web ?? "(ausente)"}`);
    }
    return drift;
}

/** Well-formedness mínima del JSON consumido (la forma del manifest —
 *  no su verdad; eso es verifyPluginManifest). */
export function checkPluginManifestShape(manifest: unknown): string[] {
    const m = manifest as Partial<PluginManifest> | null;
    const errs: string[] = [];
    if (!m || typeof m !== "object") return ["manifest no es un objeto"];
    if (typeof m.name !== "string" || !m.name) errs.push("name requerido");
    if (typeof m.moduleName !== "string" || !m.moduleName) {
        errs.push("moduleName requerido");
    }
    if (typeof m.abiVersion !== "number") errs.push("abiVersion requerido");
    if (typeof m.version !== "string" || !m.version) errs.push("version requerido");
    if (!Array.isArray(m.platforms) || m.platforms.length === 0) {
        errs.push("platforms[] vacío");
    } else {
        for (const p of m.platforms) {
            if (PLATFORM_NAMES.indexOf(p) < 0) {
                errs.push(`platform '${p}' fuera del vocabulario canónico`);
            }
        }
    }
    if (!Array.isArray(m.capabilities) || m.capabilities.length === 0) {
        errs.push("capabilities[] vacío");
    }
    const ex = m.exports;
    if (!ex || typeof ex !== "object") {
        errs.push("exports requerido");
    } else {
        for (const f of ["commands", "hostObjects", "platformViews", "sharedMemory", "types"] as const) {
            if (!Array.isArray(ex[f])) errs.push(`exports.${f}[] requerido`);
        }
    }
    if (m.fallback !== undefined) {
        const fb = m.fallback;
        if (!fb || typeof fb !== "object" ||
            typeof fb.web !== "string" || !fb.web) {
            errs.push("fallback.web debe ser ruta de entrada no vacía");
        }
    }
    return errs;
}

/**
 * Capabilities duplicadas entre manifests de un workspace (§8.4 —
 *  el linter del contrato). {capability → paquetes} donde >1 reclaman.
 */
export function checkDuplicateCapabilities(
    manifests: Array<Pick<PluginManifest, "name" | "capabilities">>,
): Record<string, string[]> {
    const byCap: Record<string, string[]> = {};
    for (const m of manifests) {
        for (const c of m.capabilities ?? []) {
            (byCap[c] = byCap[c] || []).push(m.name);
        }
    }
    const dup: Record<string, string[]> = {};
    for (const c in byCap) {
        if (byCap[c].length > 1) dup[c] = byCap[c].slice().sort();
    }
    return dup;
}
