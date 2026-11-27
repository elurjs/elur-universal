/**
 * Resolución de archivos por plataforma (ADR-0101), portable entre Node.js y Bun.
 * Para cada specifier resuelto a un archivo, prefiere el sibling `<base>.<plataforma>.<ext>`
 * si existe — Metro-style: el archivo ajeno nunca entra al grafo del bundle.
 */
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, extname, isAbsolute, join } from "node:path";

const RESOLVABLE_EXTS = [".ts", ".tsx", ".js", ".mjs", ".jsx"];

export const PLATFORM_FILE_ORDER = {
    android: ["android", "native"],
    ios: ["ios", "native"],
    linux: ["linux", "native"],
    windows: ["windows", "native"],
    desktop: ["desktop", "native"],
    web: ["web"],
    node: ["node"],
};

function isFile(p) {
    try {
        return existsSync(p) && statSync(p).isFile();
    } catch {
        return false;
    }
}

function resolveSpecSync(spec, importerDir) {
    if (spec.startsWith(".") || isAbsolute(spec)) {
        const raw = resolve(importerDir, spec);
        if (isFile(raw)) return raw;
        for (const ext of RESOLVABLE_EXTS) {
            if (isFile(raw + ext)) return raw + ext;
        }
        for (const ext of RESOLVABLE_EXTS) {
            const idx = join(raw, "index" + ext);
            if (isFile(idx)) return idx;
        }
        return null;
    }
    try {
        return createRequire(join(importerDir, "__elur_resolve__.cjs")).resolve(spec);
    } catch {
        const g = globalThis;
        if (typeof g.Bun?.resolveSync === "function") {
            try {
                return g.Bun.resolveSync(spec, importerDir);
            } catch {
                return null;
            }
        }
        return null;
    }
}

function findPlatformSibling(abs, suffixes) {
    const ext = extname(abs);
    if (!RESOLVABLE_EXTS.includes(ext)) return null;
    const base = abs.slice(0, -ext.length);
    for (const s of suffixes) {
        const cand = `${base}.${s}${ext}`;
        if (cand !== abs && existsSync(cand)) return cand;
    }
    return null;
}

export function resolvePlatformFile(spec, importerDir, platform) {
    const suffixes = PLATFORM_FILE_ORDER[platform];
    if (!suffixes || !suffixes.length) return null;
    if (extname(spec)) return null;

    const abs = resolveSpecSync(spec, importerDir);
    if (!abs) {
        if (spec.startsWith(".") || isAbsolute(spec)) {
            const base = resolve(importerDir, spec);
            for (const s of suffixes) {
                for (const ext of RESOLVABLE_EXTS) {
                    const cand = `${base}.${s}${ext}`;
                    if (existsSync(cand)) return cand;
                }
            }
        }
        return null;
    }

    return findPlatformSibling(abs, suffixes);
}

export function platformResolvePlugin(platform) {
    const suffixes = PLATFORM_FILE_ORDER[platform] ?? [];
    return {
        name: "elur-platform-resolve",
        setup(build) {
            build.onResolve({ filter: /[\s\S]*/ }, async (args) => {
                if (args.pluginData?.elurSkipPlatform) return undefined;
                if (!args.importer) return undefined;
                if (extname(args.path)) return undefined;
                const importerDir = args.resolveDir || dirname(args.importer);
                const hit = resolvePlatformFile(args.path, importerDir, platform);
                if (hit) return { path: hit };
                if (!args.path.startsWith(".") && !isAbsolute(args.path) &&
                    typeof build.resolve === "function" && suffixes.length > 0) {
                    // bun expone build.resolve pero lanza
                    // "not implemented yet" (oven-sh/bun#2771) — el
                    // typeof guard no basta, hace falta try/catch.
                    try {
                        const res = await build.resolve(args.path, {
                            resolveDir: importerDir,
                            importer: args.importer,
                            kind: args.kind ?? "import-statement",
                            pluginData: { elurSkipPlatform: true },
                        });
                        if (res?.path && !res.external) {
                            const sib = findPlatformSibling(res.path, suffixes);
                            if (sib) return { path: sib };
                        }
                    } catch { /* build.resolve no implementado — fallback normal */ }
                }
                return undefined;
            });
        },
    };
}

export function platformDefines(platform) {
    return { "__ELUR_PLATFORM__": JSON.stringify(platform) };
}
