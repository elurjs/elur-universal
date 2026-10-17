// cli/symbolicate.mjs — simbolización offline de stacks de producción
// (ADR-0192). Reescribe frames `file:L:C` de logcat/stderr a posiciones
// del source original usando los .map que emiten gen-es5 + gen-hbc:
//
//   X.es5.js:L:C   → X.es5.js.map  (carriles .qjsc y source-es5)
//   X.es5.js:L:C   → X.es5.hbc.map (carriles .hbc — mapa de posiciones
//                   de debug HBC; si una posición no mapea — el mapa de
//                   hermesc solo cubre líneas con debug info — se cae al
//                   map del paso es5, que es denso)
//
// La resolución encadena saltos hasta punto fijo (máx 4): un hit puede
// aterrizar en otro archivo con mapa propio. Un hit identidad (mapa
// que devuelve la misma posición) se descarta y se prueba el siguiente
// candidato — evita bucles con mapas degenerados.
//
// Uso:
//   adb logcat -d | bun cli/symbolicate.mjs            (stdin → stdout)
//   bun cli/symbolicate.mjs stack.txt [--maps generated/]

import { readFileSync, existsSync } from "node:fs";
import { join, basename, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMap, lookup } from "./lib-vlq.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

// Frames JS: "at fn (path:L:C)", "at path:L:C", "fn@path:L:C"
const FRAME = /(at\s+(?:[^()\s]+\s+\()?|@)([^\s()@]+?):(\d+):(\d+)(\)?)/g;

/** Crea un resolvedor sobre un dir de mapas (cache por archivo). */
export function makeResolver(mapDir) {
    const cache = new Map();
    const mapsFor = (file) => {
        if (cache.has(file)) return cache.get(file);
        const base = basename(file);
        const maps = [];
        for (const cand of [
            join(mapDir, base.replace(/\.js$/, ".hbc.map")),
            join(mapDir, base + ".map"),
        ]) {
            if (existsSync(cand)) {
                try { maps.push(loadMap(readFileSync, cand)); } catch { /* roto → siguiente */ }
            }
        }
        cache.set(file, maps);
        return maps;
    };
    return function resolveFrame(file, line, col) {
        let f = file, l = line, c = col;
        for (let hop = 0; hop < 4; hop++) {
            let moved = null;
            for (const m of mapsFor(f)) {
                try {
                    const hit = lookup(m, l, c);
                    if (hit?.source &&
                        (hit.source !== f || hit.line !== l || hit.col !== c)) {
                        moved = hit;
                        break;
                    }
                } catch { /* mapa incompatible → siguiente candidato */ }
            }
            if (!moved) break;
            f = moved.source; l = moved.line; c = moved.col;
        }
        return { file: f, line: l, col: c };
    };
}

/** Reescribe los frames JS de un texto (stack/logcat completo). */
export function symbolicateText(text, mapDir) {
    const resolveFrame = makeResolver(mapDir);
    return text.replace(FRAME, (all, pre, file, line, col, close) => {
        if (!/\.(es5\.)?js$/.test(file)) return all;
        const r = resolveFrame(file, +line, +col);
        if (r.file === file) return all;
        return `${pre}${r.file}:${r.line}:${r.col}${close}`;
    });
}

const isMain = resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
if (isMain) {
    const args = process.argv.slice(2);
    const mapIdx = args.indexOf("--maps");
    const mapDir = resolve(root, mapIdx >= 0 ? args[mapIdx + 1] : "generated");
    const input = args.find((a, i) => !a.startsWith("--") && (mapIdx < 0 || i < mapIdx));
    const text = input ? readFileSync(resolve(input), "utf8")
        : readFileSync(0, "utf8"); // stdin
    process.stdout.write(symbolicateText(text, mapDir));
}
