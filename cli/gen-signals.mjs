// cli/gen-signals.mjs
// Genera elurSignals.js — runtime compartido de @elurjs/core (v4+):
// signals + context. Ambos subpaths tienen estado de módulo singleton
// (el stack de DI de context.js: provide/inject/_pushComponentContext);
// bundlearlos por artefacto duplicaría ese estado entre IIFEs, así que
// viven aquí y el resto de bundles los resuelven vía globalThis
// (ver externals en cli/gen-bundle.mjs).
//
// Bundle IIFE con Bun.build + lowering Babel a ES5 para compatibilidad
// uniforme en QuickJS-ng y Hermes (tanto en source-eval como en
// bytecode HBC/QJSC).
//
// Uso: bun cli/gen-signals.mjs
// Salida: generated/elurSignals.js

import { existsSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { bundleToString } from "./bundler.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const project = process.cwd();

function resolveCoreSubpath(subpath, distFile) {
    try {
        return createRequire(import.meta.url)
            .resolve(`@elurjs/core/${subpath}`)
            .replace(/\.cjs$/, ".js");
    } catch {
        return [
            join(root, `node_modules/@elurjs/core/dist/lib/${distFile}`),
            join(project, `node_modules/@elurjs/core/dist/lib/${distFile}`),
        ].find((p) => existsSync(p));
    }
}

const srcPath = resolveCoreSubpath("signals", "signals.js");
const ctxPath = resolveCoreSubpath("context", "context.js");
if (!srcPath || !ctxPath) {
    console.error("[gen-signals] @elurjs/core no resolvible — ¿'npm install' hecho?");
    process.exit(1);
}

const outDir = resolve(project, "generated");
const outPath = resolve(outDir, "elurSignals.js");

const publicApi = [
    "Signal", "Computed", "Owner", "ReactiveCycleError",
    "signal", "effect", "computed", "constSignal",
    "batch", "untrack", "watch", "nextTick",
    "createRoot", "getOwner", "runWithOwner", "onCleanup",
    "createInjectionKey", "provide", "inject",
    "_pushComponentContext", "_popComponentContext",
    "_captureContextSnapshot", "_withContextSnapshot", "_withComponentContext",
    "_pushContextScopeResolver", "_setContextScopeResolver",
];

// Entry virtual: re-exporta los subpaths con estado singleton. Named
// exports (no export *) — si core renombra/quita uno el build falla
// aquí y no en el dispositivo.
const entryTmp = join(outDir, ".elur-core-entry.ts");
mkdirSync(outDir, { recursive: true });
writeFileSync(entryTmp,
    `export {\n    Signal, Computed, Owner, ReactiveCycleError,\n` +
    `    signal, effect, computed, constSignal,\n` +
    `    batch, untrack, watch, nextTick,\n` +
    `    createRoot, getOwner, runWithOwner, onCleanup,\n` +
    `} from ${JSON.stringify(srcPath)};\n` +
    `export {\n    createInjectionKey, provide, inject,\n` +
    `    _pushComponentContext, _popComponentContext,\n` +
    `    _captureContextSnapshot, _withContextSnapshot, _withComponentContext,\n` +
    `    _pushContextScopeResolver, _setContextScopeResolver,\n` +
    `} from ${JSON.stringify(ctxPath)};\n`);

let bundledSrc;
try {
    bundledSrc = await bundleToString({
        entrypoint: entryTmp,
        format: "esm",
        platform: "browser",
        logPrefix: "[gen-signals]",
    });
} catch {
    process.exit(1);
} finally {
    rmSync(entryTmp, { force: true });
}

const exportMatch = bundledSrc.match(/^export\s*\{([^}]+)\};\s*$/m);
if (!exportMatch) {
    throw new Error("[gen-signals] Could not find export line in bundled signals.js");
}

const mappings = {};
for (const part of exportMatch[1].split(",")) {
    const trimmed = part.trim();
    const m = trimmed.match(/^([$\w]+)\s+as\s+([$\w]+)$/);
    if (m) {
        mappings[m[2]] = m[1];
    } else if (/^[$\w]+$/.test(trimmed)) {
        mappings[trimmed] = trimmed;
    }
}

const missing = publicApi.filter((name) => !mappings[name]);
if (missing.length > 0) {
    throw new Error(`[gen-signals] Missing exports in signals.js: ${missing.join(", ")}`);
}

const stripped = bundledSrc.replace(/^export\s*\{[^}]+\};\s*$/m, "");

const assignments = publicApi
    .map((name) => `globalThis.${name} = ${mappings[name]};`)
    .join("\n");

const rawGlobalScript = `if (typeof globalThis.queueMicrotask !== "function") {
    globalThis.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
}
${stripped.trimEnd()}
${assignments}
globalThis.getCurrentOwner = globalThis.getOwner;
globalThis.createScope = function createScope(parent) {
    var owner = parent !== undefined
        ? globalThis.runWithOwner(parent, function () { return new globalThis.Owner(); })
        : new globalThis.Owner();
    return {
        owner: owner,
        run: function (fn) { return globalThis.runWithOwner(owner, fn); },
        dispose: function () { owner.dispose(); }
    };
};
`;

const { importToolchainModule } = await import("./lib-platforms.mjs");
const babel = await importToolchainModule("@babel/core", process.cwd(), root);
const presetMod = await importToolchainModule("@babel/preset-env", process.cwd(), root);
const presetEnv = presetMod.default ?? presetMod;
const transpiled = babel.transformSync(rawGlobalScript, {
    configFile: false,
    babelrc: false,
    presets: [[presetEnv, { targets: "ie 11", modules: false }]],
    filename: "elurSignals.js",
});

let finalCode = "(function () {\n" + transpiled.code + "\n})();\n" +
    "// Generated by cli/gen-signals.mjs — do not edit.\n";
finalCode = finalCode.replace(/var\s+(\w+)\s*=\s*class\s*\{/g, "class $1 {");
finalCode = finalCode.replace(/\/\* @__PURE__ \*\/\s*/g, "");

mkdirSync(outDir, { recursive: true });
writeFileSync(outPath, finalCode, "utf-8");
console.log(`[gen-signals] ${srcPath} → ${outPath} (${bundledSrc.length} → ${finalCode.length} bytes)`);
