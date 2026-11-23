// cli/build-ssr.mjs — build SSR universal (ADR-0142).
//
//   bun cli/build-ssr.mjs --app <appDir> [--out <dir>] [--config elur.app.json]
//          [--shells <module.ts>] [--title <t>] [--lang <l>] [--port 8080]
//          [--scheme-cookie <name>]
//
// Emite un servidor autocontenido y reubicable (Node 20+ / Bun):
//   outDir/server.js        — node:http con el handler universal +
//                              rutas/acciones embebidas + importer
//                              estático (los módulos viajan en chunks
//                              del propio bundle)
//   outDir/_elur/client.js  — cliente de hidratación (gen-ssr-client)
//   outDir/fonts/*          — fuentes declaradas (servidas en
//                              /_elur/fonts/<file>)
//   outDir/public/* → raíz  — assets estáticos de la app
//
// Uso: `node outDir/server.js` (PORT=… para otro puerto).

import { spawnSync } from "node:child_process";
import {
    cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
    readdirSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { scanRoutes, scanActions } from "@elurjs/kit";
import { bundleToDir, bundleToString } from "./bundler.mjs";
import { copyFontLicenses } from "./font-license.mjs";
import { resolveJsRuntime } from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const project = process.cwd();
const args = process.argv.slice(2);
const arg = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};

const appDir = resolve(project, arg("--app") ?? "src/app");
const appRoot = dirname(appDir);
const configPath = resolve(arg("--config") ?? join(appRoot, "elur.app.json"));
const config = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf8"))
    : {};
const configDir = dirname(configPath);
const outDir = resolve(project, arg("--out") ?? join(appRoot, "dist", "ssr"));
const port = Number(arg("--port") ?? "8080");
const schemeCookie = arg("--scheme-cookie") ?? config.schemeCookie;

// Tabla de rutas + acciones en build: paths cwd-relative como claves
// opacas — el importer generado las mapea a imports estáticos.
const scanned = await scanRoutes(appDir);
const actions = await scanActions(appDir);

const modulePaths = new Set();
const collect = (p) => {
    for (const k of ["pagePath", "dataPath", "actionPath", "loadingPath"]) {
        if (p[k]) modulePaths.add(p[k]);
    }
    for (const l of p.layouts ?? []) modulePaths.add(l);
    for (const s of Object.values(p.slots ?? {})) modulePaths.add(s);
};
for (const p of scanned.pages) collect(p);
for (const p of [scanned.error404, scanned.error500]) {
    if (p) collect(p);
}
for (const a of scanned.api ?? []) modulePaths.add(a.routePath);
for (const perPage of Object.values(actions)) {
    for (const f of Object.values(perPage)) modulePaths.add(f);
}

// Shells (--shells → módulo con `export const shells` — routes.gen.ts
// de la app vale). Embebido como import estático del server.
const shellsPath = arg("--shells");
const shellsKey = shellsPath
    ? relative(project, resolve(project, shellsPath)).replaceAll(sep, "/")
    : null;
if (shellsKey) modulePaths.add(shellsKey);

// Head extra (ADR-0142): convención <appRoot>/head.ts exportando
// headLinks/headScripts/htmlAttributes — --head lo sobreescribe. Se
// embebe como otro módulo del bundle.
const headPath = arg("--head")
    ? resolve(project, arg("--head"))
    : join(appRoot, "head.ts");
const headKey = existsSync(headPath)
    ? relative(project, headPath).replaceAll(sep, "/")
    : null;
if (headKey) modulePaths.add(headKey);

const tmpDir = join(appRoot, ".ssr-build");
mkdirSync(tmpDir, { recursive: true });
const toSpec = (p) => {
    const rel = relative(tmpDir, resolve(project, p)).replaceAll(sep, "/");
    return (rel.startsWith(".") ? rel : "./" + rel).replace(/\.ts$/, "");
};

// Fuentes (ADR-0135): se copian a <out>/fonts/<basename> y el src
// embebido apunta ahí — fontsDir del server es ./fonts.
const fonts = (config.fonts ?? [])
    .filter((f) => f.family && f.src)
    .map((f) => ({ ...f, src: basename(f.src) }));

const impEntries = [...modulePaths]
    .map((p) => `    ${JSON.stringify(p)}: () => import(${JSON.stringify(toSpec(p))}),`)
    .join("\n");

const serverGen = `// Generado por elur build --ssr — no editar.
import { createUniversalSsrHandler } from ${JSON.stringify(toSpec(resolve(root, "src/adapters/kit-ssr.ts")))};
import { incomingMessageToRequest, sendWebResponse } from "@elurjs/kit/runtime";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCANNED = ${JSON.stringify(scanned)};
const ACTIONS = ${JSON.stringify(actions)};
const MODULES = {
${impEntries}
};
const dir = fileURLToPath(new URL(".", import.meta.url));
const MIME = {
    js: "text/javascript; charset=utf-8",
    css: "text/css; charset=utf-8",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    webp: "image/webp",
    ico: "image/x-icon",
    json: "application/json",
    ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
    txt: "text/plain; charset=utf-8",
    xml: "application/xml",
    html: "text/html; charset=utf-8",
};
const mime = (p) => MIME[p.split(".").pop().toLowerCase()] ?? "application/octet-stream";

const PUBLIC = ${JSON.stringify(existsSync(join(appRoot, "public"))
    ? (function walk(d, base) {
        const out = [];
        for (const e of readdirSync(d, { withFileTypes: true })) {
            const p = join(d, e.name);
            if (e.isDirectory()) out.push(...walk(p, base));
            else out.push("/" + relative(base, p).replaceAll(sep, "/"));
        }
        return out;
    })(join(appRoot, "public"), join(appRoot, "public"))
    : [])};

const handler = await createUniversalSsrHandler({
    prescanned: { routes: SCANNED, actions: ACTIONS },
    importer: (p) => {
        const load = MODULES[p];
        if (!load) return Promise.reject(new Error("módulo no empaquetado: " + p));
        return load();
    },
    lang: ${JSON.stringify(arg("--lang") ?? config.lang)},
    title: ${JSON.stringify(arg("--title") ?? config.name)},
    clientEntry: "/_elur/client.js",
    fonts: ${JSON.stringify(fonts)},
    fontsDir: join(dir, "fonts"),${shellsKey ? `
    shells: (await MODULES[${JSON.stringify(shellsKey)}]()).shells,` : ""}${schemeCookie ? `
    schemeCookie: ${JSON.stringify(schemeCookie)},` : ""}${headKey ? `
    ...(await MODULES[${JSON.stringify(headKey)}]()),` : ""}
});

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

const listenPort = Number(process.env.PORT ?? ${port});
createServer(async (req, res) => {
    try {
        const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
        if (url.pathname === "/_elur/client.js") {
            const buf = await readFile(join(dir, "_elur/client.js"));
            res.writeHead(200, { "Content-Type": mime("js") });
            res.end(buf);
            return;
        }
        if (PUBLIC.includes(url.pathname)) {
            try {
                const buf = await readFile(join(dir, "public" + url.pathname));
                res.writeHead(200, { "Content-Type": mime(url.pathname) });
                res.end(buf);
            } catch {
                res.writeHead(404);
                res.end("Not Found");
            }
            return;
        }
        const body = req.method !== "GET" && req.method !== "HEAD"
            ? await readBody(req)
            : undefined;
        const webReq = incomingMessageToRequest(req, body);
        const webRes = await handler(webReq);
        await sendWebResponse(res, webRes);
    } catch (e) {
        console.error("[elur:ssr]", e);
        res.writeHead(500);
        res.end("Internal Server Error");
    }
}).listen(listenPort, () => {
    console.log("[elur:ssr] http://localhost:" + listenPort);
});
`;

const genPath = join(tmpDir, "server.ts");
writeFileSync(genPath, serverGen);

// Cliente de hidratación (endpoint vivo — NO --static).
const tmpClient = join(tmpDir, "client.gen.ts");
const jsRt = resolveJsRuntime(root);
const gen = spawnSync(jsRt.cmd, [
    ...jsRt.prefixArgs,
    join(__dirname, "gen-ssr-client.mjs"),
    "--app", appDir, "--out", tmpClient,
    "--framework",
    arg("--framework") ??
    relative(tmpDir, join(root, "src/backends/web/hydrate.ts"))
        .replaceAll(sep, "/").replace(/\.ts$/, ""),
], { stdio: ["ignore", "inherit", "pipe"] });
if (gen.status !== 0) {
    if (gen.stderr?.length) console.error(gen.stderr.toString("utf8"));
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "_elur"), { recursive: true });

const platform = await import("./platform-plugin.mjs");

// Stub para peers opcionales de build/test re-exportados en el barrel de
// @elurjs/kit (vite/playwright/vitest): en ESM de Node un `external`
// dejaría `import ... from "vite"` estático en server.js y fallaría al
// desplegar dist/ssr/ sin node_modules.
const optionalDevPeersPlugin = {
    name: "elur-optional-dev-peers",
    setup(build) {
        build.onResolve(
            { filter: /^(vite|@vitejs\/.*|playwright|@playwright\/.*|vitest|@vitest\/.*)$/ },
            (args) => ({ path: args.path, namespace: "elur-optional-peer" }),
        );
        build.onLoad({ filter: /.*/, namespace: "elur-optional-peer" }, () => ({
            contents: "module.exports = {};",
            loader: "js",
        }));
    },
};

// Server: target node ESM, splitting — las páginas quedan en chunks cargables
// bajo demanda (importer perezoso igual que en dev).
const serverOut = join(tmpDir, "out");
try {
    await bundleToDir({
        entrypoints: [genPath],
        outdir: serverOut,
        platform: "node",
        format: "esm",
        splitting: true,
        minify: true,
        plugins: [optionalDevPeersPlugin, platform.platformResolvePlugin("web")],
        define: platform.platformDefines("web"),
        logPrefix: "[ssr]",
    });
} catch {
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
}
cpSync(serverOut, outDir, { recursive: true });

// Cliente: target browser, archivo único.
let clientCode;
try {
    clientCode = await bundleToString({
        entrypoint: tmpClient,
        platform: "browser",
        format: "esm",
        minify: true,
        plugins: [platform.platformResolvePlugin("web")],
        define: platform.platformDefines("web"),
        logPrefix: "[ssr]",
    });
} catch {
    process.exit(1);
} finally {
    rmSync(tmpDir, { recursive: true, force: true });
}
writeFileSync(join(outDir, "_elur/client.js"), clientCode);

for (const f of config.fonts ?? []) {
    if (!f.family || !f.src) continue;
    const src = resolve(configDir, f.src);
    if (!existsSync(src)) {
        console.warn(`[ssr] fuente no encontrada: ${f.src}`);
        continue;
    }
    mkdirSync(join(outDir, "fonts"), { recursive: true });
    cpSync(src, join(outDir, "fonts", basename(f.src)));
}
copyFontLicenses((config.fonts ?? [])
    .filter((f) => f.family && f.src)
    .map((f) => resolve(configDir, f.src)), join(outDir, "fonts"));
if (existsSync(join(appRoot, "public"))) {
    cpSync(join(appRoot, "public"), join(outDir, "public"), { recursive: true });
}

console.log(
    `[elur] ssr → ${outDir}  (node ${join(outDir, "server.js")}` +
    `${existsSync(join(outDir, "public")) ? " +public" : ""}` +
    `${fonts.length ? " +fuentes" : ""})`,
);
