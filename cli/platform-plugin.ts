// cli/platform-plugin.ts — resolución de archivos por plataforma
// (ADR-0101). Plugin Bun.build: para cada specifier resuelto a un
// archivo, prefiere el sibling `<base>.<plataforma>.<ext>` si existe —
// Metro-style: el archivo ajeno nunca entra al grafo del bundle.
//
// Orden por plataforma (espejo de PLATFORM_FILE_ORDER en
// src/platform.ts):
//   android → .android. → .native. → (resolución normal)
//   ios     → .ios.     → .native. → …
//   linux   → .linux.   → .native. → …
//   windows → .windows. → .native. → …
//   desktop → .desktop. → .native. → …   (alias genérico desktop)
//   web     → .web.     → …
//   node    → .node.    → …
//
// Casos:
//   import "./mount"        → las variantes resuelven por PLATFORM_FILE_ORDER — ./mount gana mount.<plat>.ts, luego mount.native.ts
//   import "@scope/pkg/x"   → resuelto por exports; sibling check igual
//   import "./a.android"    → specifier explícito: resolución directa,
//                            el plugin no lo re-sufija

import { existsSync } from "node:fs";
import { dirname, resolve, extname } from "node:path";
import type { BunPlugin } from "bun";

const RESOLVABLE_EXTS = [".ts", ".tsx", ".js", ".mjs", ".jsx"];

export const PLATFORM_FILE_ORDER: Record<string, string[]> = {
    android: ["android", "native"],
    ios: ["ios", "native"],
    linux: ["linux", "native"],
    windows: ["windows", "native"],
    desktop: ["desktop", "native"],
    web: ["web"],
    node: ["node"],
};

/** Devuelve el path absoluto de la variante de plataforma para
 *  `spec` importada desde `importer`, o null si no hay variante.
 *  `spec` puede ser relativo o bare — la resolución base es la de Bun;
 *  el plugin solo comprueba siblings del archivo resultante. */
export function resolvePlatformFile(
    spec: string, importerDir: string, platform: string,
): string | null {
    const suffixes = PLATFORM_FILE_ORDER[platform];
    if (!suffixes || !suffixes.length) return null;
    // Extensión explícita = escape literal ("./index.js" desde
    // index.web.ts — sin ella el sibling se auto-redirigiría).
    if (extname(spec)) return null;

    let abs = null;
    try {
        abs = Bun.resolveSync(spec, importerDir);
    } catch {
        // Specifier sin extensión que Bun no resuelve directo — probar
        // la variante de plataforma sobre la ruta literal.
        const base = resolve(importerDir, spec);
        for (const s of suffixes) {
            for (const ext of RESOLVABLE_EXTS) {
                const cand = `${base}.${s}${ext}`;
                if (existsSync(cand)) return cand;
            }
        }
        return null;
    }

    // abs resolvió a un archivo — comprobar siblings con sufijo.
    const ext = extname(abs);
    if (!RESOLVABLE_EXTS.includes(ext)) return null;
    const base = abs.slice(0, -ext.length);
    for (const s of suffixes) {
        const cand = `${base}.${s}${ext}`;
        if (cand !== abs && existsSync(cand)) return cand;
    }
    return null;
}

/** Plugin Bun.build para `elur build` / gen-bundle. */
export function platformResolvePlugin(platform: string): BunPlugin {
    const plugin: BunPlugin = {
        name: "elur-platform-resolve",
        setup(build) {
            build.onResolve({ filter: /[\s\S]*/ }, (args) => {
                if (!args.importer) return undefined; // entrypoints
                const hit = resolvePlatformFile(
                    args.path, dirname(args.importer), platform);
                return hit ? { path: hit } : undefined;
            });
        },
    };
    return plugin;
}

/** Define map para Bun.build: el literal viaja al artefacto. */
export function platformDefines(platform: string): Record<string, string> {
    return { "__ELUR_PLATFORM__": JSON.stringify(platform) };
}
