// elur.plugin.json — generación y verificación anti-deriva
// (§6.2.7/§6.2.9, ADR-0077). DOM-free: funciones puras sobre def +
// manifest — el I/O de archivos vive en cli/plugin-manifest.mjs.

import { NATIVE_ABI_VERSION, PLATFORM_NAMES } from "./manifest";
import type { PermissionDecl, PluginManifest } from "./manifest";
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
 * todas las conocidas. `opts.preserve` (manifest existente) mantiene
 * los campos autorables que no derivan del def: `bindings` (ADR-0103).
 */
export function defToPluginManifest(
    def: NativeModuleDef,
    opts: { name: string; preserve?: Partial<PluginManifest> },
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
    const decls = normalizedPermDecls(def);
    if (decls.length) manifest.permissions = decls;
    if (def.fallback) manifest.fallback = def.fallback;
    if (opts.preserve?.bindings) manifest.bindings = opts.preserve.bindings;
    return manifest;
}

/** PermissionDecls del def normalizados: solo campos declarados,
 *  ordenados por id — diff def↔manifest mecánico (ADR-0102). */
function normalizedPermDecls(def: NativeModuleDef): PermissionDecl[] {
    const PERM_FIELDS = [
        "id", "required", "ios", "android", "windows", "macos",
        "linux", "web",
    ] as const;
    return (def.permissions ?? [])
        .map((p) => {
            const n: Record<string, unknown> = {};
            for (const f of PERM_FIELDS) {
                if (p[f] !== undefined) n[f] = p[f];
            }
            return n as unknown as PermissionDecl;
        })
        .sort((a, b) => a.id.localeCompare(b.id));
}

function samePermDecls(a: PermissionDecl[], b: PermissionDecl[]): boolean {
    if (a.length !== b.length) return false;
    const norm = (p: PermissionDecl) =>
        JSON.stringify(Object.keys(p).sort()
            .map((k) => [k, (p as Record<string, unknown>)[k]]));
    for (let i = 0; i < a.length; i++) {
        if (norm(a[i]) !== norm(b[i])) return false;
    }
    return true;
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
    const gotPerms = manifest.permissions ?? [];
    const wantPerms = expect.permissions ?? [];
    if (!samePermDecls(gotPerms, wantPerms)) {
        drift.push(
            `permissions ${JSON.stringify(gotPerms)} != ` +
            `${JSON.stringify(wantPerms)}`);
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
    // ADR-0102: permissions son PermissionDecl completos (objetos con
    // id + identificadores por plataforma) — no ids sueltos.
    if (m.permissions !== undefined) {
        if (!Array.isArray(m.permissions)) {
            errs.push("permissions[] debe ser array de PermissionDecl");
        } else {
            for (const p of m.permissions) {
                if (!p || typeof p !== "object" ||
                    typeof (p as PermissionDecl).id !== "string" ||
                    typeof (p as PermissionDecl).required !== "boolean") {
                    errs.push(
                        "permissions[] requiere {id:string, required:boolean}");
                    break;
                }
            }
        }
    }
    // ADR-0103: bindings es autorable — forma mínima si presente; la
    // presencia por plataforma declarada la exige cmdSync.
    if (m.bindings !== undefined) {
        const b = m.bindings;
        if (!b || typeof b !== "object") {
            errs.push("bindings debe ser objeto por plataforma");
        } else {
            if (b.android !== undefined &&
                (typeof b.android !== "object" ||
                    typeof b.android?.class !== "string" ||
                    !b.android.class)) {
                errs.push("bindings.android.class requerido (FQN Kotlin)");
            }
            if (b.ios !== undefined &&
                (typeof b.ios !== "object" ||
                    typeof b.ios?.class !== "string" || !b.ios.class)) {
                errs.push("bindings.ios.class requerido (clase Swift)");
            }
        }
    }
    return errs;
}

/**
 * Forma canónica de nombre de módulo (§14.2 — linter): minúsculas,
 *  separadores `.` `_` `-`. El prefijo `__elur` está reservado a los
 *  nombres internos del wire (MODULE_CTL) — un plugin no puede
 *  reclamarlo.
 */
export const MODULE_NAME_RE = /^[a-z][a-z0-9]*([._-][a-z0-9]+)*$/;

export function lintModuleName(name: unknown, ctx: string): string[] {
    if (typeof name !== "string" || !name) return [ctx + " requerido"];
    if (name.indexOf("__elur") === 0) {
        return [ctx + " '" + name + "' usa el prefijo reservado __elur_*"];
    }
    if (!MODULE_NAME_RE.test(name)) {
        return [ctx + " '" + name + "' fuera de la forma canónica " +
            "(minúsculas; separadores . _ -)"];
    }
    return [];
}

/** Linter del def (§14.2): nombre canónico + la validación contractual
 *  completa de defineNativeModule (eventos sin clase, props fuera del
 *  DSL, targets fuera del vocabulario, def no serializable). */
export function lintNativeModuleDef(def: unknown): string[] {
    const d = def as NativeModuleDef | null;
    const errs = lintModuleName(d && d.name, "def.name");
    try {
        defineNativeModule(d as NativeModuleDef);
    } catch (e) {
        errs.push((e as Error).message);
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
