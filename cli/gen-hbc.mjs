// cli/gen-hbc.mjs
// ES5 → bytecode Hermes (.hbc) via hermesc (paquete hermes-compiler).
//
// HBC esperado: 99 (hermes-compiler@latest-v1 = "Hermes 1.0.0").
// OJO: el runtime exige MATCH EXACTO de versión — BCProvider.cpp rechaza
// cualquier header->version != BYTECODE_VERSION. libhermes.so en
// targets/android debe ser HBC 99 (RN más reciente o build propio del
// clone ../hermes). Cambio de versión = cambio de ABI → ADR obligatorio.
//
// Uso:
//   bun cli/gen-hbc.mjs generated/elurSignals.es5.js
//   bun cli/gen-hbc.mjs --dir generated/            (compila todos los .es5.js)

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname, basename, extname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const HERMESC = join(root, "node_modules", "hermes-compiler", "hermesc", "linux64-bin", "hermesc");
const EXPECTED_HBC = parseInt(process.env.ELUR_HBC_VERSION ?? "99", 10);

if (!existsSync(HERMESC)) {
    console.error(`[gen-hbc] hermesc no encontrado en ${HERMESC}`);
    process.exit(1);
}

// Verificar versión HBC del hermesc instalado
const versionOutput = execFileSync(HERMESC, ["-version"], { encoding: "utf8" });
const hbcMatch = versionOutput.match(/HBC bytecode version: (\d+)/);
const hbcVersion = hbcMatch ? parseInt(hbcMatch[1], 10) : null;
console.log(`[gen-hbc] hermesc HBC bytecode version: ${hbcVersion ?? "desconocida"}`);
if (hbcVersion !== EXPECTED_HBC) {
    // Match exacto exigido por el runtime (BCProvider.cpp) — mismatch = artefactos rotos
    console.error(`[gen-hbc] ERROR: se esperaba HBC v${EXPECTED_HBC}, got v${hbcVersion}`);
    console.error(`[gen-hbc] El runtime rechaza versiones != (match exacto). ¿libhermes.so de targets/ es v${hbcVersion}?`);
    process.exit(1);
}

function compile(jsPath) {
    const hbcPath = jsPath.replace(/\.js$/, ".hbc");
    const jsSize = statSync(jsPath).size;
    execFileSync(HERMESC, ["-emit-binary", "-O", "-out", hbcPath, jsPath], {
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    const hbcSize = statSync(hbcPath).size;
    console.log(`[gen-hbc] OK ${basename(jsPath)} → ${basename(hbcPath)} (${jsSize} → ${hbcSize} B, ${(hbcSize / jsSize * 100).toFixed(1)}%)`);
}

const [, , input, ...rest] = process.argv;
let failed = 0, compiled = 0;

if (input === "--dir") {
    const dir = resolve(root, rest[0] ?? "generated");
    for (const f of readdirSync(dir)) {
        if (f.endsWith(".es5.js")) {
            try { compile(join(dir, f)); compiled++; }
            catch (e) { console.error(`[gen-hbc] FAIL ${f}: ${e.message}`); failed++; }
        }
    }
} else if (input) {
    const p = resolve(root, input);
    try { compile(p); compiled++; }
    catch (e) { console.error(`[gen-hbc] FAIL ${basename(p)}: ${e.message}`); failed++; }
} else {
    console.error("uso: bun cli/gen-hbc.mjs <file.es5.js>  |  --dir generated/");
    process.exit(1);
}

console.log(`[gen-hbc] ${compiled} compilados, ${failed} fallidos`);
if (failed > 0) process.exit(1);
