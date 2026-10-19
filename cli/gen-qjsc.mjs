// cli/gen-qjsc.mjs
// ES5 → bytecode QuickJS-ng (.qjsc) via qjsc del clone de referencia.
//
// BC esperado: 28 (QuickJS-ng 0.17.0+@60984dc — ADR-0156). OJO: el
// runtime exige MATCH EXACTO — JS_ReadObject rechaza cualquier header
// version != BC_VERSION con "invalid version". El vendored de
// targets/android (FetchContent al mismo commit) es BC 28.
// Cambio de versión = cambio de ABI → ADR obligatorio.
//
// Flags: -b (blob crudo, no C array), -C (script clásico — como módulo
// los errores top-level caen en una promise y JS_EvalFunction no los
// vería como excepción; el host evalúa como GLOBAL), -s único (ADR-0192:
// -s quita el source embebido pero CONSERVA el debug info — pc2line +
// nombres → los stacks de producción llegan como file.es5.js:L:C y
// simbolizan offline por el .map del paso es5. Doble -s ahorraba otro
// ~12% pero dejaba stacks sin líneas — irrecuperable offline porque el
// blob stripped no lleva posiciones que mapear).
//
// Uso:
//   bun cli/gen-qjsc.mjs generated/elurSignals.es5.js
//   bun cli/gen-qjsc.mjs --dir generated/            (compila todos los .es5.js)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const project = process.cwd();

const QJSC = process.env.QJSC_BIN ?? resolve(root, "../quickjs-ng/build/qjsc");
const EXPECTED_BC = parseInt(process.env.ELUR_QJS_BC_VERSION ?? "28", 10);

if (!existsSync(QJSC)) {
    console.error(`[gen-qjsc] qjsc no encontrado en ${QJSC} — compilar ../quickjs-ng (target qjsc) o setear QJSC_BIN`);
    process.exit(1);
}

function compile(jsPath) {
    const qjscPath = jsPath.replace(/\.js$/, ".qjsc");
    const jsSize = statSync(jsPath).size;
    execFileSync(QJSC, ["-b", "-C", "-s", "-o", qjscPath, jsPath], {
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    // Byte 0 del blob = BC_VERSION (bc_put_u8(s, BC_VERSION) en
    // JS_WriteObject2) — gate de ABI igual que EXPECTED_HBC.
    const bc = readFileSync(qjscPath)[0];
    if (bc !== EXPECTED_BC) {
        throw new Error(`BC v${bc} != esperado v${EXPECTED_BC} — el runtime rechaza versiones != (match exacto)`);
    }
    const qjscSize = statSync(qjscPath).size;
    console.log(`[gen-qjsc] OK ${basename(jsPath)} → ${basename(qjscPath)} (${jsSize} → ${qjscSize} B, ${(qjscSize / jsSize * 100).toFixed(1)}%, BC ${bc})`);
}

const [, , input, ...rest] = process.argv;
let failed = 0, compiled = 0;

if (input === "--dir") {
    const dir = resolve(project, rest[0] ?? "generated");
    for (const f of readdirSync(dir)) {
        if (f.endsWith(".es5.js")) {
            try { compile(join(dir, f)); compiled++; }
            catch (e) { console.error(`[gen-qjsc] FAIL ${f}: ${e.message}`); failed++; }
        }
    }
} else if (input) {
    const p = resolve(project, input);
    try { compile(p); compiled++; }
    catch (e) { console.error(`[gen-qjsc] FAIL ${basename(p)}: ${e.message}`); failed++; }
} else {
    console.error("uso: bun cli/gen-qjsc.mjs <file.es5.js>  |  --dir generated/");
    process.exit(1);
}

console.log(`[gen-qjsc] ${compiled} compilados, ${failed} fallidos`);
if (failed > 0) process.exit(1);
