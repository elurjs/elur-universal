// cli/gen-manifest.mjs — manifiesto de assets embebidos (V16).
//
//   bun cli/gen-manifest.mjs --dir targets/android/app/src/main/assets
//
// Escribe elur-manifest.json en <dir>: versiones del contrato vigente
// (IR / DL ABI / NavState / HBC / QJS-BC) + sha256 y tamaño de cada
// asset declarado. La "combinación declarada" de un build queda así
// verificable: un checkout limpio debe producir los mismos hashes.
// Se ejecuta con bun — importa las constantes TS directamente.

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { IR_VERSION } from "../src/ir/schema.ts";
import { DL_ABI_VERSION } from "../src/transport/format.ts";
import { NAV_STATE_VERSION } from "../src/router/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);
const dir = resolve(process.cwd(), args[args.indexOf("--dir") + 1]);

if (!existsSync(dir)) {
    console.error(`[manifest] dir inexistente: ${dir}`);
    process.exit(1);
}

// Assets declarados: todo elur*.{js,hbc,qjsc} presente en el dir tras
// el staging. Lo que no se generó en ESTE build no entra al manifiesto.
const files = {};
for (const f of readdirSync(dir).sort()) {
    if (!/^elur.*\.(js|hbc|qjsc)$/.test(f)) continue;
    const bytes = readFileSync(join(dir, f));
    files[f] = {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
    };
}

// U13: fingerprint del conjunto — sha256 sobre los hashes declarados,
// determinista (mismo contenido → mismo build id). El host lo loggea
// por sesión: cada runtime queda atribuido a un artefacto verificable.
const build = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex");
let git = null;
try {
    git = execSync("git rev-parse --short HEAD", {
        cwd: process.cwd(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
} catch { /* checkout sin git — build id basta */ }

// ADR-0083: --engine <quickjs|hermes> declara el motor del perfil.
// Release exige la declaración (ElurManifest.verify con requireEngine);
// en debug el engine se elige por intent extra/prefs y el campo es
// informativo.
const engine = args.includes("--engine")
    ? args[args.indexOf("--engine") + 1]
    : null;
if (engine !== null && engine !== "quickjs" && engine !== "hermes") {
    console.error(`[manifest] engine desconocido: ${engine} (quickjs|hermes)`);
    process.exit(1);
}

// ADR-0194: superficie declarada del perfil — "native" (default,
// ausente) | "custom" (Skia-árbol opt-in) | "auto" (el framework
// decide; hoy ≡ native). En release el manifiesto fija el carril.
const surface = args.includes("--surface")
    ? args[args.indexOf("--surface") + 1]
    : null;
if (surface !== null && !["native", "custom", "auto"].includes(surface)) {
    console.error(`[manifest] surface desconocida: ${surface} (native|custom|auto)`);
    process.exit(1);
}

const manifest = {
    ir: IR_VERSION,
    dlAbi: DL_ABI_VERSION,
    nav: NAV_STATE_VERSION,
    hbc: 99,
    qjsBc: 28,
    ...(engine ? { engine } : {}),
    ...(surface ? { surface } : {}),
    build,
    git,
    files,
};

writeFileSync(join(dir, "elur-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`[manifest] ${Object.keys(files).length} assets → ${join(dir, "elur-manifest.json")}` +
    (engine ? ` (engine=${engine})` : ""));
