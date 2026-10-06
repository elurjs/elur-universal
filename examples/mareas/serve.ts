// Mareas en web con SSR: bun examples/mareas/serve.ts [PORT=3418]
// HTML semántico renderizado en servidor por las páginas de app/ (las
// mismas pantallas ui`` que la app Android) + bundle cliente que hidrata.
/// <reference types="bun-types" />

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createUniversalSsrHandler } from "../../src/adapters/kit-ssr";
import type { AppFontDecl } from "../../src/native/hostArtifacts";
import { platformResolvePlugin, platformDefines } from "../../cli/platform-plugin";
import { headLinks } from "./head";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appConfig = JSON.parse(readFileSync(resolve(__dirname, "elur.app.json"), "utf8")) as {
    name?: string; lang?: string; schemeCookie?: string; fonts?: AppFontDecl[];
};

const root = resolve(__dirname, "../..");
const outDir = resolve(root, "generated/mareas-web");
const appDir = resolve(__dirname, "app");
const clientEntry = resolve(__dirname, "client.gen.ts");

await Bun.spawn({
    cmd: ["bun", "cli/elur.mjs", "gen-ssr-client", "--app", appDir, "--out", clientEntry],
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
}).exited;

const built = await Bun.build({
    entrypoints: [clientEntry],
    outdir: outDir,
    target: "browser",
    naming: "client.js",
    minify: true,
    plugins: [platformResolvePlugin("web")],
    define: platformDefines("web"),
});
if (!built.success) {
    console.error(built.logs);
    process.exit(1);
}

const handler = await createUniversalSsrHandler({
    appDir,
    lang: appConfig.lang,
    title: appConfig.name,
    clientEntry: "/_elur/client.js",
    fonts: appConfig.fonts,
    fontsDir: __dirname,
    // ADR-0142: cookie/Sec-CH del esquema elegido → primera pintada sin flash
    schemeCookie: appConfig.schemeCookie,
    headLinks,
});

const port = Number(process.env.PORT ?? 3418);
const server = Bun.serve({
    port,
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

console.log(`[mareas] http://localhost:${server.port}`);
