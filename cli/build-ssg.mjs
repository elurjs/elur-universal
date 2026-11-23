// cli/build-ssg.mjs — SSG universal (ADR-0137).
//
//   bun cli/build-ssg.mjs --app <appDir> [--out <dir>] [--config elur.app.json]
//          [--shells <module.ts>] [--site <url>] [--title <t>] [--lang <l>]
//
// Pre-renderiza las páginas `ui`` de <appDir> a HTML estático:
//   outDir/<ruta>/index.html   — documento completo (nav-state + data)
//   outDir/_elur/hydrate.js    — cliente generado (--static) + bundle
//   outDir/_elur/fonts/*       — fuentes declaradas en elur.app.json
//   outDir/public/* → raíz     — assets estáticos de la app
//   outDir/sitemap.xml         — si --site o config.site
//
// Rutas dinámicas sin `generateStaticParams` se reportan y no se emiten;
// páginas `html`` (kit) se saltan — para ellas existe `kit build`.
// Las server actions no existen en un host estático (documentado).

import { spawnSync } from "node:child_process";
import {
    cpSync, existsSync, mkdirSync, readFileSync,
    rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scanRoutes } from "@elurjs/kit";
import { generateSitemapFromRoutes } from "@elurjs/kit/seo";
import { buildUniversalStatic } from "../src/adapters/kit-ssg.ts";
import { bundleToString } from "./bundler.mjs";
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
const configPath = resolve(
    arg("--config") ?? join(appRoot, "elur.app.json"));
const config = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf8"))
    : {};
const outDir = resolve(project, arg("--out") ?? join(appRoot, "dist"));
const site = arg("--site") ?? config.site;
// ADR-0135: src relativo al dir del elur.app.json — mismo contrato que
// gen-host-integration. (Las fuentes aportadas por plugins se resuelven
// en el build Android; en web la app las lista en su propio fonts[].)
const configDir = dirname(configPath);
const fonts = (config.fonts ?? []).filter((f) => f.family && f.src);
const publicDir = join(appRoot, "public");

// Shells de la app (--shells apunta a un módulo con `export const shells`
// — routes.gen.ts vale). Sin él se usa el shell stack por defecto.
let shells;
const shellsPath = arg("--shells");
if (shellsPath) {
    const mod = await import(pathToFileURL(resolve(project, shellsPath)).href);
    shells = mod.shells;
}

const scanned = await scanRoutes(appDir);
const clientEntry = "/_elur/hydrate.js";

const result = await buildUniversalStatic({
    pages: scanned.pages,
    shells,
    importer: (p) => import(pathToFileURL(resolve(project, p)).href),
    title: arg("--title") ?? config.name,
    lang: arg("--lang") ?? config.lang,
    fonts,
    clientEntry,
});

rmSync(outDir, { recursive: true, force: true });
for (const page of result.pages) {
    const file = join(outDir, page.file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, page.html, "utf8");
}
for (const s of result.skipped) {
    console.warn(`[ssg] omitida ${s.path} (${s.reason})`);
}

// Cliente de hidratación en modo estático: gen-ssr-client --static →
// tmp → esbuild → _elur/hydrate.js (único JS que viaja).
const tmpClient = join(appRoot, ".ssg-client.gen.ts");
const jsRt = resolveJsRuntime(root);
const gen = spawnSync(jsRt.cmd, [
    ...jsRt.prefixArgs,
    join(__dirname, "gen-ssr-client.mjs"),
    "--app", appDir, "--out", tmpClient, "--static",
    "--framework",
    arg("--framework") ??
    relative(appRoot, join(root, "src/backends/web/hydrate.ts"))
        .replaceAll("\\", "/").replace(/\.ts$/, ""),
], { stdio: ["ignore", "inherit", "pipe"] });
if (gen.status !== 0) {
    if (gen.stderr?.length) console.error(gen.stderr.toString("utf8"));
    process.exit(1);
}
let clientCode;
try {
    clientCode = await bundleToString({
        entrypoint: tmpClient,
        platform: "browser",
        format: "esm",
        logPrefix: "[ssg]",
    });
} catch {
    process.exit(1);
} finally {
    rmSync(tmpClient, { force: true });
}
mkdirSync(join(outDir, "_elur"), { recursive: true });
writeFileSync(join(outDir, "_elur/hydrate.js"), clientCode);

// Fuentes (ADR-0135): mismos archivos que sirve /_elur/fonts/ en SSR.
for (const f of fonts) {
    const src = resolve(configDir, f.src);
    if (!existsSync(src)) {
        console.warn(`[ssg] fuente no encontrada: ${f.src}`);
        continue;
    }
    const dst = join(outDir, "_elur/fonts", f.src.split("/").pop());
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
}
copyFontLicenses(fonts.map((f) => resolve(configDir, f.src)),
    join(outDir, "_elur/fonts"));

// public/ de la app → raíz del sitio (convención kit/astro).
if (existsSync(publicDir)) {
    cpSync(publicDir, outDir, { recursive: true });
}

if (site) {
    const written = await generateSitemapFromRoutes({
        siteUrl: site,
        outDir,
        routes: scanned,
        extraUrls: result.urls,
    });
    console.log(`[ssg] sitemap → ${written.join(", ")}`);
}

console.log(
    `[elur] ssg → ${outDir} (${result.pages.length} páginas` +
    `${result.skipped.length ? `, ${result.skipped.length} omitidas` : ""})`,
);
