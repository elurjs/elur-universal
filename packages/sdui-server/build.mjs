import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "dist");
mkdirSync(outDir, { recursive: true });

await build({
    entryPoints: [join(__dirname, "src/index.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile: join(outDir, "index.mjs"),
    external: ["node:*", "bun:sqlite"],
    sourcemap: true,
});

console.log("[sdui-server] built dist/index.mjs");
