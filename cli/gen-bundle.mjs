// cli/gen-bundle.mjs
// Bundle genérico TS → JS plano (IIFE) para motores embebidos.
//
// - bun build --format=iife (strip types + bundle)
// - externals → lookups en globalThis (QuickJS no resuelve paquetes)
// - --expose X,Y → globalThis.X = X (inyectado antes del cierre del IIFE)
// - fixes Hermes: class expr anónimas → declaraciones; strip @__PURE__
//
// Uso:
//   bun cli/gen-bundle.mjs src/router/index.ts generated/elurRouter.js \
//       --expose createRouter,defineRoutes,defineShells,matchUrl,compileRoutes,resolve,resetEntryCounter
//
// Externals por defecto: @elurjs/core/signals → globalThis.{signal,computed,effect,batch,untrack,watch,nextTick,Signal}

import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { bundleToString } from "./bundler.mjs";
import { injectWorkletSrc } from "./gen-worklet-src.mjs";
import { platformDefines, platformResolvePlugin } from "./platform-plugin.mjs";

// entry/out son rutas del invocador (la app) → cwd; recursos del
// toolchain (platform-plugin, helpers) resuelven por import/relative.
const project = process.cwd();

const [, , entry, out, ...rest] = process.argv;
if (!entry || !out) {
    console.error("uso: bun cli/gen-bundle.mjs <entry.ts> <out.js> --expose a,b,c [--platform android|web|ios|desktop]");
    process.exit(1);
}

const exposeIdx = rest.findIndex((a) => a === "--expose" || a.startsWith("--expose="));
const exposes = exposeIdx === -1
    ? []
    : (rest[exposeIdx] === "--expose" ? rest[exposeIdx + 1] : rest[exposeIdx].slice(9))
        .split(",").filter(Boolean);

// ADR-0101: --platform <name> activa la resolución X.<plataforma>.ts y
// el define __ELUR_PLATFORM__ — el artefacto lleva solo la rama del
// target.
const platformIdx = rest.indexOf("--platform");
const platform = platformIdx === -1 ? null : rest[platformIdx + 1];

const entryPath = resolve(project, entry);
const outPath = resolve(project, out);
const tmpOut = outPath + ".tmp.js";

// APIs de core que los bundles toman de globalThis (instaladas por
// elurSignals.js — cualquier subpath con estado de módulo singleton
// debe resolverse aquí: bundlearlo duplicaría el estado entre IIFEs)
const SIGNAL_API = [
    "Signal", "Computed", "Owner", "ReactiveCycleError",
    "signal", "computed", "constSignal", "effect",
    "batch", "untrack", "watch", "nextTick",
    "createRoot", "getOwner", "getCurrentOwner", "createScope",
    "runWithOwner", "onCleanup",
];
const CONTEXT_API = [
    "createInjectionKey", "provide", "inject",
    "_pushComponentContext", "_popComponentContext",
    "_captureContextSnapshot", "_withContextSnapshot", "_withComponentContext",
    "_pushContextScopeResolver", "_setContextScopeResolver",
];
const signalsShim = `{ ${SIGNAL_API.map((n) => `${n}: globalThis.${n}`).join(", ")} }`;
const contextShim = `{ ${CONTEXT_API.map((n) => `${n}: globalThis.${n}`).join(", ")} }`;

mkdirSync(dirname(outPath), { recursive: true });

// 1. esbuild → IIFE. Los subpaths de @elurjs/core con estado de módulo
//    singleton (/signals y /context — su stack de DI vive en
//    elurSignals.js) se resuelven a módulos virtuales que leen de
//    globalThis. El resto de subpaths DOM-free (form, store, plugins —
//    factories sin singleton) sí se bundlean en el artefacto, y sus
//    imports internos "./signals.js"/"./context.js" se redirigen igual.
const coreSingletonExternalPlugin = {
    name: "elur-core-singleton-external",
    setup(build) {
        build.onResolve(
            { filter: /^(@elurjs\/core(\/(signals|context))?|\.\/(signals|context)\.js)$/ },
            (args) => {
                if (args.path.startsWith("./") &&
                    !(args.importer && args.importer.includes("@elurjs"))) {
                    return undefined;
                }
                const kind = args.path.includes("context") ? "context" : "signals";
                return { path: kind, namespace: "elur-core-global" };
            },
        );
        build.onLoad({ filter: /.*/, namespace: "elur-core-global" }, (args) => {
            const api = args.path === "context" ? CONTEXT_API : SIGNAL_API;
            return {
                contents: api.map((n) => `export var ${n} = globalThis.${n};`).join("\n"),
                loader: "js",
            };
        });
    },
};

const plugins = [
    coreSingletonExternalPlugin,
    ...(platform ? [platformResolvePlugin(platform)] : []),
];

const exposeTmp = exposes.length > 0 ? outPath + ".expose.ts" : null;
if (exposeTmp) {
    const assigns = exposes
        .map((n) => `if ((__elurExp as any)[${JSON.stringify(n)}] !== undefined) globalThis[${JSON.stringify(n)}] = (__elurExp as any)[${JSON.stringify(n)}];`)
        .join("\n");
    writeFileSync(
        exposeTmp,
        `import * as __elurExp from ${JSON.stringify(entryPath)};\n${assigns}\n`,
        "utf-8",
    );
}

let code;
try {
    code = await bundleToString({
        entrypoint: exposeTmp ?? entryPath,
        format: "iife",
        platform: "browser",
        plugins,
        define: platform ? platformDefines(platform) : undefined,
        logPrefix: "[gen-bundle]",
    });
} catch {
    process.exit(1);
} finally {
    if (exposeTmp) rmSync(exposeTmp, { force: true });
}

// 1.5 Worklets (ADR-0088): extrae el src literal de cada
// `worklet(fnLit, opts)` del bundle emitido → `__src` en opts, y
// valida las capturas declaradas en build. fn.toString() no existe
// bajo Hermes (→"[bytecode]") — este es el único camino que deja el
// spec serializable allí.
const wk = injectWorkletSrc(code, basename(out));
let output = wk.code;
if (wk.extracted || wk.skipped) {
    console.log(`[gen-bundle] worklet-src: ${wk.extracted} extraídos` +
        (wk.skipped ? `, ${wk.skipped} sin literal (skip)` : ""));
}
// ADR-0025 §Capa 7 — el linter de capturas rechaza el build: una
// captura no declarada evalúa a undefined en el contexto remoto y el
// fallo sería silencioso (NaN/no-op). El escape documentado es
// __mainCaptures para worklets main-thread-only.
if (wk.violations.length) {
    console.error(`[gen-bundle] ${entry}: capturas ilegales en ` +
        `worklets — el build se aborta:\n  - ${wk.violations.join("\n  - ")}`);
    process.exit(1);
}

// 2. Externals → globalThis
output = output
    .replace(
        /var __require = import\.meta\.require;/g,
        `var __require = function(name) { return ${signalsShim}; };`,
    )
    .replace(
        /__require\(["']@elurjs\/core\/context["']\)/g,
        `(${contextShim})`,
    )
    .replace(
        /__require\(["']@elurjs\/core(?:\/signals)?["']\)/g,
        `(${signalsShim})`,
    );

// 2.5 Fail-closed: un subpath de @elurjs/core que Bun no haya podido
// bundlear quedaría como __require(name) → el shim de signals y un
// TypeError en runtime (p.ej. _pushComponentContext). El build debe
// detectarlo, no el dispositivo.
const unresolved = [...output.matchAll(/__require\(["'](@elurjs\/core\/[^"']+)["']\)/g)]
    .map((m) => m[1]);
if (unresolved.length > 0) {
    console.error(`[gen-bundle] ${entry}: subpaths de @elurjs/core sin bundlear: ` +
        `${[...new Set(unresolved)].join(", ")} — el shim solo cubre signals`);
    process.exit(1);
}

// 3. Fallback expose para símbolos internos del IIFE no re-exportados en el entry
if (exposes.length > 0) {
    const fallbackCode =
        `\n` +
        exposes
            .map((n) => `if (globalThis.${n} === undefined && typeof ${n} !== "undefined") globalThis.${n} = ${n};`)
            .join("\n") +
        `\n`;
    const iifeClose = output.lastIndexOf("})();");
    const altClose = iifeClose === -1 ? output.lastIndexOf("})()") : iifeClose;
    if (altClose !== -1) {
        output = output.slice(0, altClose) + fallbackCode + output.slice(altClose);
    }
}

// 4. Fixes Hermes (ver gen-signals.mjs)
output = output.replace(/var\s+(\w+)\s*=\s*class\s*\{/g, "class $1 {");
output = output.replace(/\/\* @__PURE__ \*\/\s*/g, "");

writeFileSync(outPath, output, "utf-8");
rmSync(tmpOut, { force: true });    // el .tmp.js es intermedio de bun — no artefacto
console.log(`[gen-bundle] ${entry} → ${out} (${output.length} bytes, expose: ${exposes.join(",") || "—"})`);
