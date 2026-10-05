// Mareas en web con SSR: bun examples/mareas/serve.ts [PORT=3418]
// HTML semántico renderizado en servidor por las páginas de app/ (las
// mismas pantallas ui`` que la app Android) + bundle cliente que hidrata.
/// <reference types="bun-types" />

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createUniversalSsrHandler } from "../../src/adapters/kit-ssr";
import { platformResolvePlugin, platformDefines } from "../../cli/platform-plugin";
import { LIGHT_DAY, PAPER_DAY } from "./theme";

const __dirname = dirname(fileURLToPath(import.meta.url));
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

const css = [
    "*,*::before,*::after{box-sizing:border-box}",
    `html,body{margin:0;height:100%;background:${PAPER_DAY}}`,
    "#app,#app>[data-elur-type=\"shell\"]{height:100%}",
    "[data-elur-type=\"shell\"]{display:flex;flex-direction:column}",
    "h1,h2,h3{margin:0;font-weight:normal}",
    "button{cursor:pointer;margin:0}",
    `a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid ${LIGHT_DAY};outline-offset:2px}`,
    "input::placeholder{color:currentColor;opacity:.6}",
    "@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}",
].join("");

const handler = await createUniversalSsrHandler({
    appDir,
    lang: "es",
    title: "Mareas",
    clientEntry: "/_elur/client.js",
    headLinks: [
        `<meta name="theme-color" content="${PAPER_DAY}" />`,
        `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${PAPER_DAY}"/><rect x="3" y="7" width="2" height="6" fill="#1F6F8B"/><rect x="7" y="4" width="2" height="9" fill="${LIGHT_DAY}"/><rect x="11" y="6" width="2" height="7" fill="#1F6F8B"/></svg>`)}" />`,
        `<style>${css}</style>`,
    ],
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
