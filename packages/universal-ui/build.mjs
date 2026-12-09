import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "dist");
mkdirSync(outDir, { recursive: true });

const entries = [
    ["index", "src/index.ts"],
    ["tokens", "src/tokens/index.ts"],
    ["icons", "src/icons/index.ts"],
    ["components", "src/components/index.ts"],
    ["a2ui", "src/a2ui/index.ts"],
];

for (const [name, rel] of entries) {
    await build({
        entryPoints: [join(__dirname, rel)],
        bundle: true,
        format: "esm",
        platform: "neutral",
        target: "es2022",
        outfile: join(outDir, `${name}.mjs`),
        external: ["@elurjs/universal", "@elurjs/universal/*"],
        sourcemap: true,
    });
}

console.log("[universal-ui] built dist/{index,tokens,icons,components,a2ui}.mjs");
