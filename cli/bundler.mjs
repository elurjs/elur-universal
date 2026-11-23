/**
 * Bundler unificado sobre `esbuild` para que el toolchain `elur` corra en
 * Node.js 20+ estándar sin requerir Bun instalado (y produzca artefactos
 * idénticos tanto bajo Node como bajo Bun).
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importToolchainModule } from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

let cachedEsbuild = null;

async function getEsbuild() {
    if (!cachedEsbuild) {
        const mod = await importToolchainModule("esbuild", process.cwd(), root);
        cachedEsbuild = mod.default ?? mod;
    }
    return cachedEsbuild;
}

/**
 * Empaqueta un entrypoint en memoria y devuelve el código JS resultante.
 */
export async function bundleToString({
    entrypoint,
    format = "iife",
    platform = "browser",
    target = "es2020",
    minify = false,
    external = [],
    plugins = [],
    define = undefined,
    logPrefix = "[elur]",
}) {
    const esbuild = await getEsbuild();
    try {
        const res = await esbuild.build({
            entryPoints: [entrypoint],
            bundle: true,
            write: false,
            format,
            platform,
            target,
            minify,
            external,
            plugins,
            ...(define ? { define } : {}),
            logLevel: "silent",
        });
        return res.outputFiles[0].text;
    } catch (err) {
        if (err?.errors?.length) {
            const formatted = await esbuild.formatMessages(err.errors, {
                kind: "error",
                color: false,
            });
            for (const line of formatted) console.error(logPrefix, line.trimEnd());
        } else {
            console.error(logPrefix, err?.message ?? err);
        }
        throw err;
    }
}

/**
 * Empaqueta uno o varios entrypoints hacia un directorio en disco (con soporte
 * de code-splitting ESM para SSR).
 */
export async function bundleToDir({
    entrypoints,
    outdir,
    format = "esm",
    platform = "node",
    target = "es2022",
    splitting = false,
    minify = false,
    external = [],
    plugins = [],
    define = undefined,
    logPrefix = "[elur]",
}) {
    const esbuild = await getEsbuild();
    try {
        await esbuild.build({
            entryPoints: entrypoints,
            outdir,
            bundle: true,
            write: true,
            format,
            platform,
            target,
            splitting,
            minify,
            external,
            plugins,
            ...(define ? { define } : {}),
            logLevel: "silent",
        });
    } catch (err) {
        if (err?.errors?.length) {
            const formatted = await esbuild.formatMessages(err.errors, {
                kind: "error",
                color: false,
            });
            for (const line of formatted) console.error(logPrefix, line.trimEnd());
        } else {
            console.error(logPrefix, err?.message ?? err);
        }
        throw err;
    }
}
