// cli/gen-hbc.mjs
// ES5 → bytecode Hermes (.hbc) via hermesc (paquete hermes-compiler).
//
// HBC esperado: 99 (hermes-compiler@latest-v1 = "Hermes 1.0.0").
// OJO: el runtime exige MATCH EXACTO de versión — BCProvider.cpp rechaza
// cualquier header->version != BYTECODE_VERSION. libhermesvm.so en
// targets/android (hermes-android@260318099.0.2, ADR-0016) es HBC 99.
// Cambio de versión = cambio de ABI → ADR obligatorio.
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
const project = process.cwd();

// hermesc puede estar nested en el paquete o hoisted en el proyecto.
const HERMESC = [
    join(root, "node_modules", "hermes-compiler", "hermesc", "linux64-bin", "hermesc"),
    join(project, "node_modules", "hermes-compiler", "hermesc", "linux64-bin", "hermesc"),
].find((p) => existsSync(p));
const EXPECTED_HBC = parseInt(process.env.ELUR_HBC_VERSION ?? "99", 10);

if (!HERMESC) {
    console.error("[gen-hbc] hermesc no encontrado — instala hermes-compiler");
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
    // ADR-0192 — -output-source-map emite <out>.map: posiciones de debug
    // que el HBC reporta en stacks → posiciones del .es5.js de entrada
    // (los sources del map son el es5 — verificado: -source-map existe
    // pero no compone con el map del paso es5). El segundo salto
    // es5→source original lo hace cli/symbolicate.mjs por el
    // <es5>.js.map — cadena de dos saltos.
    // cwd + basename: el path del input se graba en el HBC como
    // sourceURL — un path absoluto del builder acabaría en los stacks
    // de producción y en los artefactos publicados.
    execFileSync(HERMESC, ["-emit-binary", "-O", "-output-source-map", "-out", hbcPath, basename(jsPath)], {
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], cwd: dirname(jsPath),
    });
    const hbcSize = statSync(hbcPath).size;
    console.log(`[gen-hbc] OK ${basename(jsPath)} → ${basename(hbcPath)} (${jsSize} → ${hbcSize} B, ${(hbcSize / jsSize * 100).toFixed(1)}%)`);
}

const [, , input, ...rest] = process.argv;
let failed = 0, compiled = 0;

if (input === "--dir") {
    const dir = resolve(project, rest[0] ?? "generated");
    for (const f of readdirSync(dir)) {
        if (f.endsWith(".es5.js")) {
            try { compile(join(dir, f)); compiled++; }
            catch (e) { console.error(`[gen-hbc] FAIL ${f}: ${e.message}`); failed++; }
        }
    }
} else if (input) {
    const p = resolve(project, input);
    try { compile(p); compiled++; }
    catch (e) { console.error(`[gen-hbc] FAIL ${basename(p)}: ${e.message}`); failed++; }
} else {
    console.error("uso: bun cli/gen-hbc.mjs <file.es5.js>  |  --dir generated/");
    process.exit(1);
}

console.log(`[gen-hbc] ${compiled} compilados, ${failed} fallidos`);
if (failed > 0) process.exit(1);
