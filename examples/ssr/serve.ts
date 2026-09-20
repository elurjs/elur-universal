// Dev server SSR universal — bun run examples/ssr/serve.ts
// Sirve: HTML por createUniversalSsrHandler + bundle cliente hidratante.
/// <reference types="bun-types" />

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createUniversalSsrHandler } from "../../src/adapters/kit-ssr";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const outDir = resolve(root, "generated/ssr");
const appDir = resolve(__dirname, "app");
const clientEntry = resolve(__dirname, "client.gen.ts");

// Entry cliente regenerado desde scanRoutes — no hay tabla manual.
await Bun.spawn({
    cmd: ["bun", "cli/elur.mjs", "gen-ssr-client", "--app", appDir,
        "--out", clientEntry],
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
}).exited;

const built = await Bun.build({
    entrypoints: [clientEntry],
    outdir: outDir,
    target: "browser",
    naming: "client.js",
});
if (!built.success) {
    console.error(built.logs);
    process.exit(1);
}

const handler = await createUniversalSsrHandler({
    appDir,
    lang: "es",
    clientEntry: "/_elur/client.js",
});

const server = Bun.serve({
    port: 3417,
    async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/_elur/client.js") {
            return new Response(Bun.file(resolve(outDir, "client.js")), {
                headers: { "Content-Type": "text/javascript; charset=utf-8" },
            });
        }
        return handler(req);
    },
});

console.log(`[ssr-demo] http://localhost:${server.port}  (Ctrl+C para parar)`);
