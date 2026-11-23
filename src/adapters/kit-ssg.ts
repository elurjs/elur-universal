// SSG universal (ADR-0137) — pre-render de páginas `ui`` a HTML estático
// sobre el mismo pipeline que createUniversalSsrHandler (streaming off):
// scanRoutes (kit) → expandStaticPaths (generateStaticParams) →
// renderUniversalBody → documentShell. El resultado es un mapa
// url → documento completo que el caller escribe a disco
// (outDir/<ruta>/index.html).
//
// Contrato de página estática: default factory `ui`` + opcionalmente
// generateMetadata / generateStaticParams (solo rutas con :params).
// Las páginas con dataPath reciben su loader en build — el data viaja
// embebido en `elur-data` igual que en SSR. En navegación SPA posterior
// no hay endpoint `/__elur-js/data`: el cliente generado con
// `staticSite` (hydrateUniversal) delega a navegación de documento.
// Server actions y streaming quedan fuera — requieren SSR.

import { documentShell } from "@elurjs/kit";
import type { PageMetadata } from "@elurjs/kit";
import type { PageRoute } from "./kit-types";
import { kitRoutesToUniversal } from "./kit-bridge";
import {
    renderUniversalBody,
    type UniversalPageModule,
} from "../ssr/render-page";
import { serializeNavPayload } from "./ssr-resolver";
import type { ShellDef } from "../router/types";
import { BASE_STYLE_TAG } from "../backends/web/base-css";
import { generateFontFaceCss } from "../native/hostArtifacts";
import type { AppFontDecl } from "../native/hostArtifacts";

export type StaticPageOut = {
    /** URL concreta servida ("/ports/coruna"). */
    url: string;
    /** Path relativo dentro de outDir ("ports/coruna/index.html"). */
    file: string;
    html: string;
};

export type StaticSkipped = {
    path: string;
    reason:
    | "no-static-params"   // dinámica sin generateStaticParams
    | "params-missing"     // un param no vino en el set generado
    | "kit"                // factory html`` — pipeline kit
    | "redirect"           // redirect() en render
    | "not-found";         // sin match tras expandir
};

export type UniversalStaticResult = {
    pages: StaticPageOut[];
    skipped: StaticSkipped[];
    /** URLs concretas generadas — alimentan sitemap extraUrls. */
    urls: string[];
};

export type BuildUniversalStaticOpts = {
    /** Páginas de scanRoutes (appDir). */
    pages: PageRoute[];
    shells?: ShellDef[];
    shellId?: string;
    importer?: (path: string) => Promise<unknown>;
    /** `<title>` por defecto y base de metadata. */
    title?: string;
    lang?: string;
    htmlAttributes?: Record<string, string>;
    headLinks?: string[];
    headScripts?: string[];
    /** Default true — la hoja base viaja inline en cada documento. */
    baseStyles?: boolean;
    /** Fuentes declaradas (ADR-0135) — @font-face en <head>. */
    fonts?: AppFontDecl[];
    /** Entry cliente de hidratación, ej. "/_elur/hydrate.js". */
    clientEntry?: string;
};

/** Sustituye los segmentos `:name` / `:name*` de la ruta patrón con los
 * params generados. `:name*` (catch-all) toma string[] → segmentos;
 * en optionalCatchAll un param ausente omite el segmento. Devuelve
 * null si un param requerido falta o es array en segmento simple. */
export function expandStaticPath(
    pattern: string,
    params: Record<string, string | string[]>,
): string | null {
    const segs = pattern.split("/").filter((s) => s.length > 0);
    const out: string[] = [];
    for (const seg of segs) {
        if (!seg.startsWith(":")) {
            out.push(seg);
            continue;
        }
        const catchAll = seg.endsWith("*");
        const name = catchAll ? seg.slice(1, -1) : seg.slice(1);
        const v = params[name];
        if (v === undefined) {
            // Ausente solo es legal en catch-all opcional.
            if (catchAll) continue;
            return null;
        }
        if (catchAll) {
            const parts = Array.isArray(v) ? v : [v];
            out.push(...parts.map((p) => encodeURIComponent(p)));
        } else {
            if (Array.isArray(v)) return null;
            out.push(encodeURIComponent(v));
        }
    }
    return "/" + out.join("/");
}

/** url "/a/b" → "a/b/index.html"; "/" → "index.html". */
export function urlToFile(url: string): string {
    const clean = url.split("?")[0].replace(/^\/+|\/+$/g, "");
    return clean === "" ? "index.html" : `${clean}/index.html`;
}

async function staticUrlsForPage(
    page: PageRoute,
    importer: (p: string) => Promise<unknown>,
): Promise<{ urls: string[]; skipped?: StaticSkipped }> {
    if (page.params.length === 0) return { urls: [page.path] };
    const mod = (await importer(page.pagePath)) as UniversalPageModule & {
        generateStaticParams?: () =>
            | Promise<Record<string, string | string[]>[]>
            | Record<string, string | string[]>[];
    };
    if (typeof mod.generateStaticParams !== "function") {
        return {
            urls: [],
            skipped: { path: page.path, reason: "no-static-params" },
        };
    }
    const sets = await mod.generateStaticParams();
    const urls: string[] = [];
    let bad = false;
    for (const params of sets) {
        const url = expandStaticPath(page.path, params);
        if (url === null) {
            bad = true;
            continue;
        }
        urls.push(url);
    }
    return {
        urls,
        skipped: bad
            ? { path: page.path, reason: "params-missing" }
            : undefined,
    };
}

/** Renderiza todas las rutas estáticas a documentos HTML completos. */
export async function buildUniversalStatic(
    opts: BuildUniversalStaticOpts,
): Promise<UniversalStaticResult> {
    const importer = opts.importer ?? ((p: string) => import(/* @vite-ignore */ p));
    const routes = kitRoutesToUniversal(opts.pages, importer);
    const fontFaceTag = opts.fonts?.length
        ? `<style data-elur-fonts>${generateFontFaceCss(opts.fonts)}</style>`
        : null;

    const pages: StaticPageOut[] = [];
    const skipped: StaticSkipped[] = [];
    const urls: string[] = [];

    for (const page of opts.pages) {
        const { urls: pageUrls, skipped: skip } = await staticUrlsForPage(
            page, importer,
        );
        if (skip) skipped.push(skip);
        for (const url of pageUrls) {
            const r = await renderUniversalBody({
                url,
                routes,
                shells: opts.shells,
                shellId: opts.shellId,
                importer,
            });
            if (r.kind === "ok") {
                const headLinks = [
                    ...(opts.baseStyles === false ? [] : [BASE_STYLE_TAG]),
                    ...(fontFaceTag ? [fontFaceTag] : []),
                    ...(opts.headLinks ?? []),
                ];
                if (r.stateCss) {
                    headLinks.push(
                        `<style data-elur-states>${r.stateCss}</style>`);
                }
                const html = documentShell({
                    title: r.metadata?.title ?? opts.title ?? "Elur Universal",
                    metadata: r.metadata,
                    lang: opts.lang,
                    htmlAttributes: opts.htmlAttributes,
                    headLinks,
                    headScripts: opts.headScripts,
                    body: r.body + serializeNavPayload(r.nav),
                    data: r.data,
                    clientEntry: opts.clientEntry,
                    // Sitio estático: no hay endpoint de render — el meta
                    // "off" evita que el router cliente lo sondee.
                    renderEndpoint: false,
                });
                pages.push({ url, file: urlToFile(url), html });
                urls.push(url);
            } else if (r.kind === "kit") {
                skipped.push({ path: url, reason: "kit" });
            } else if (r.kind === "redirect") {
                skipped.push({ path: url, reason: "redirect" });
            } else {
                skipped.push({ path: url, reason: "not-found" });
            }
        }
    }
    return { pages, skipped, urls };
}

/** Documento de error 404 para hosts estáticos (opcional — la app
 *  puede servir una 404.page.ts renderizada igual). */
export function static404(title = "Not Found"): string {
    return documentShell({ title, body: "<h1>404</h1>" });
}
