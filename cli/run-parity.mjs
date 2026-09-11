// cli/run-parity.mjs
// Corre tests/parity/ y tests/stress/ bajo QuickJS-ng real.
// Mismos asserts que vitest — la invariante DOM-free + paridad V8/QJS.
//
// qjs: QJS_BIN env → ../quickjs-ng/build/qjs → ./quickjs/build/qjs
//
// Uso: bun cli/run-parity.mjs          (gen automático de bundles antes)
//      bun cli/run-parity.mjs --no-gen (salta gen, usa generated/ existente)

import { existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const GEN = join(root, "generated");

const QJS = process.env.QJS_BIN
    ?? ["../quickjs-ng/build/qjs", "./quickjs/build/qjs", "../PoC/quickjs/build/qjs"]
        .map((p) => resolve(root, p))
        .find(existsSync);

if (!QJS) {
    console.error("[parity] qjs no encontrado. Setear QJS_BIN o compilar ../quickjs-ng");
    process.exit(1);
}
console.log(`[parity] qjs: ${QJS}`);

// Bundles que todos los scripts ven en globalThis via -I
const INCLUDES = ["elurSignals.js", "elurRouter.js", "elurReconciler.js", "elurUi.js", "elurTransport.js"]
    .map((f) => join(GEN, f))
    .filter(existsSync)
    .flatMap((p) => ["-I", p]);

let passed = 0, failed = 0, files = 0;

for (const dir of ["tests/parity", "tests/stress"]) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs).filter((f) => f.endsWith(".js")).sort()) {
        files++;
        try {
            execFileSync(QJS, ["--std", ...INCLUDES, join(abs, f)], {
                encoding: "utf8", stdio: ["pipe", "inherit", "inherit"],
            });
            passed++;
        } catch {
            failed++;
            console.error(`[parity] FAIL ${dir}/${f}`);
        }
    }
}

console.log(`\n[parity] ${files} archivos: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
