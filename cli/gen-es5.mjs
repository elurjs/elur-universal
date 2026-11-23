// cli/gen-es5.mjs
// JS moderno → ES5 via Babel preset-env (targets ie 11).
// Paso previo obligatorio antes de hermesc: el parser de Hermes acepta ES5.
//
// Uso: bun cli/gen-es5.mjs <in.js> <out.js>
//      bun cli/gen-es5.mjs --dir generated/    (todos los .js)

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { resolve, dirname, join, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { importToolchainModule } from "./lib-platforms.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// in/out son rutas del invocador → cwd (proyecto consumidor o repo).
const project = process.cwd();

const [, , input, output] = process.argv;

async function transform(inPath, outPath) {
    const babel = await importToolchainModule("@babel/core", project, root);
    const presetMod = await importToolchainModule("@babel/preset-env", project, root);
    const presetEnv = presetMod.default ?? presetMod;
    const src = readFileSync(inPath, "utf-8");
    const result = babel.transformSync(src, {
        configFile: false,
        babelrc: false,
        presets: [[presetEnv, { targets: "ie 11", modules: false }]],
        filename: inPath,
        sourceMaps: true,
        sourceFileName: basename(inPath),
    });
    // Babel inyecta sus helpers (var _excluded, _objectWithoutProperties,
    // regenerator) a nivel top del archivo — sin IIFE colisionan entre
    // bundles concatenados (caril Hermes: cada uno pisaba _excluded del
    // anterior). Envolver preserva la semántica: los exposes siguen
    // siendo globalThis.X explícitos.
    writeFileSync(outPath,
        "(function () {\n" + result.code + "\n})();\n//# sourceMappingURL=" + basename(outPath) + ".map\n", "utf-8");
    // ADR-0192 — mapa es5→source original. El wrapper IIFE desplaza el
    // código una línea: un ";" prefijo en mappings añade una línea
    // generada vacía al inicio — las posiciones del mapa quedan en las
    // coordenadas del archivo emitido (las que viajan en los stacks).
    if (result.map) {
        result.map.mappings = ";" + result.map.mappings;
        writeFileSync(outPath + ".map", JSON.stringify(result.map), "utf-8");
    }
    console.log(`[gen-es5] ${inPath} → ${outPath} (${src.length} → ${result.code.length + 25} bytes)`);
}

if (input === "--dir") {
    const dir = resolve(project, output);
    for (const f of readdirSync(dir)) {
        if (extname(f) === ".js" && !f.endsWith(".es5.js")) {
            await transform(join(dir, f), join(dir, f.replace(/\.js$/, ".es5.js")));
        }
    }
} else if (input && output) {
    await transform(resolve(project, input), resolve(project, output));
} else {
    console.error("uso: bun cli/gen-es5.mjs <in.js> <out.js>  |  --dir generated/");
    process.exit(1);
}
