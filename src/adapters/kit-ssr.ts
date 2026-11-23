// Kit SSR adapter — handler HTTP para páginas universales (ui``).
// scanRoutes (kit) → kitRoutesToUniversal → renderUniversalBody →
// documentShell (kit) con elur-nav-state + elur-data para hidratación.
//
// Uso (app kit con páginas universales):
//   const handle = await createUniversalSsrHandler({ appDir, shells });
//   serve((req) => handle(req));   // node adapter / route.ts catch-all
//
// Server actions (kit 2.5): page.action.ts → POST /__elur-js/actions.
// Se reusa el pipeline de kit completo (handleActionRequest): CSRF
// verifyOrigin, body limit, JSON + form progressive enhancement,
// ActionFailure via cookie __elur_js_action_error, invalidación ISR.
// El resolver replica el de kit: page scope → matchRoute → actionPath.
//
// Coexistencia: `renderUniversalBody` detecta el tipo del factory —
// UIResult → pipeline universal; ElurTemplate (html``) u otro →
// {kind:"kit"} y el handler delega a `renderPage` de kit con sus
// loaders/layouts/metadata/status (sin entry universal). En cliente,
// screen-host llama `onDelegate` ante un factory no-UIResult →
// `location.assign` (navegación de documento al SSR de kit).

import {
    scanRoutes,
    scanActions,
    matchRoute,
    documentShell,
    buildHeadTags,
    handleActionRequest,
    renderPage,
    renderToString,
} from "@elurjs/kit";
import type { ActionResolver, ActionSecurityOptions } from "@elurjs/kit";
import type { ScannedRoutes } from "@elurjs/kit";
import { kitRoutesToUniversal } from "./kit-bridge";
import {
    isUIResult,
    renderUniversalBody,
    renderUIResultFragment,
} from "../ssr/render-page";
import { escapeJsonForScript, sanitizeRedirectUrl, serializeNavPayload } from "./ssr-resolver";
import type { SSRNavPayload } from "./ssr-resolver";
import { readFile } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import type { ShellDef } from "../router/types";
import { BASE_STYLE_TAG } from "../backends/web/base-css";
import { generateFontFaceCss } from "../native/hostArtifacts";
import type { AppFontDecl } from "../native/hostArtifacts";
import {
    setSystemColorScheme,
    systemColorScheme,
    type ColorScheme,
} from "../style/theme";

export type UniversalSsrOptions = {
    /** Directorio file-based de páginas (src/app). Innecesario si
     *  `prescanned` trae la tabla completa (server bundle reubicable). */
    appDir?: string;
    shells?: ShellDef[];
    shellId?: string;
    lang?: string;
    /** Entry cliente (hidratación), ej. "/_elur/hydrate.js". */
    clientEntry?: string;
    /** Entry cliente de kit para páginas `html`` (islands/router de kit).
     * Si se omite, las páginas kit se sirven SSR-only + progressive
     * enhancement de forms. */
    kitClientEntry?: string;
    importer?: (path: string) => Promise<unknown>;
    /** Seguridad del endpoint de actions (allowedOrigins, bodyLimit). */
    actionSecurity?: ActionSecurityOptions;
    /** Streaming SSR con loading boundary (`loading.ts`). Default true. */
    streaming?: boolean;
    /** `<title>` por defecto cuando la página no exporta generateMetadata. */
    title?: string;
    /** HTML crudo dentro de `<head>`: `<style>` global, `<link rel=icon>`,
     *  `<meta name=theme-color>`… */
    headLinks?: string[];
    /** Scripts síncronos en `<head>` (antes del primer pintado). */
    headScripts?: string[];
    /** Atributos extra de `<html>` (p.ej. `data-theme`). */
    htmlAttributes?: Record<string, string>;
    /** ADR-0127 — antepone la hoja base del framework a `headLinks`.
     *  Default true; `false` solo si la app sirve su propio reset. */
    baseStyles?: boolean;
    /** ADR-0135 — fuentes de la app: emite `@font-face` en el head y
     *  sirve los archivos bajo `/_elur/fonts/<file>`. `src` se resuelve
     *  contra `fontsDir` (raíz de la app por defecto). */
    fonts?: AppFontDecl[];
    /** Directorio base de los `src` de `fonts` — default dirname(appDir). */
    fontsDir?: string;
    /** ADR-0141 — nombre de cookie con el esquema elegido por el usuario
     *  (`createTheme({cookie})` lo escribe desde el cliente). Si se
     *  configura: la cookie o `Sec-CH-Prefers-Color-Scheme` fijan
     *  `systemColorScheme` durante el render (sin destello de tema) y
     *  las respuestas HTML piden el client hint (`Accept-CH` +
     *  `Critical-CH`) y declaran `Vary: Cookie, Sec-CH-…`. */
    schemeCookie?: string;
    /** ADR-0142 — tabla de rutas+acciones preescaneada en build
     *  (`elur build --target web --ssr`): sustituye scanRoutes/
     *  scanActions sobre el filesystem — el server bundle queda
     *  reubicable. Los paths internos son claves opacas para
     *  `importer` (el generador los mapea a módulos del bundle). */
    prescanned?: {
        routes: ScannedRoutes;
        actions?: Awaited<ReturnType<typeof scanActions>>;
    };
};

const STREAM_HEADERS = {
    "Content-Type": "text/html; charset=utf-8",
    "X-Accel-Buffering": "no",
    "Cache-Control": "no-store",
};

/** Chunk resuelto: mismo contrato que buildResolvedChunk de kit —
 * template + script que swapea el boundary y dispara elur:rendered.
 * `headTags` (ADR-0129 §3.15): metadata de la página llega DESPUÉS del
 * primer chunk — el script reemplaza los tags data-elur-head del shell
 * inicial (igual que hace el router cliente en cada navegación). */
function buildResolvedChunk(
    boundaryId: string, resolvedHtml: string, headTags?: string,
): string {
    const headSync = headTags
        ? `document.head.querySelectorAll("[data-elur-head]").forEach(function(e){e.remove()});` +
        `document.head.insertAdjacentHTML("beforeend",${escapeJsonForScript(JSON.stringify(headTags))});`
        : "";
    return `<template id="${boundaryId}-tpl">${resolvedHtml}</template><script>(function(){var t=document.getElementById(${escapeJsonForScript(JSON.stringify(boundaryId + "-tpl"))});var f=document.getElementById(${escapeJsonForScript(JSON.stringify(boundaryId))});if(t&&f){f.replaceWith(t.content.cloneNode(true));}${headSync}document.dispatchEvent(new CustomEvent("elur:rendered"));})();<\/script>`;
}

function buildErrorNotice(): string {
    return '<div role="alert" style="margin:2rem auto;max-width:32rem;padding:1rem 1.25rem;border:1px solid #e5484d;border-radius:8px;color:#b3373c;font-family:system-ui,sans-serif"><strong style="display:block;margin-bottom:.25rem">No se pudo cargar el contenido.</strong><span>Recarga la página para intentarlo de nuevo.</span></div>';
}

/** Contenido entre los markers <!--elur:app:start/end--> del shell. */
function extractAppBody(html: string): string | undefined {
    const start = html.indexOf("<!--elur:app:start-->");
    const end = html.indexOf("<!--elur:app:end-->");
    if (start < 0 || end < 0) return undefined;
    return html.slice(start + "<!--elur:app:start-->".length, end).trim();
}

function navScripts(nav: SSRNavPayload, data: unknown): string {
    let out = serializeNavPayload(nav);
    if (data !== undefined) {
        out += `<script type="application/json" id="elur-data">${escapeJsonForScript(JSON.stringify(data))}</script>`;
    }
    return out;
}

export async function createUniversalSsrHandler(
    opts: UniversalSsrOptions,
): Promise<(request: Request) => Promise<Response>> {
    // ADR-0141: esquema por request — cookie explícita (elección del
    // usuario) gana sobre el client hint del SO. La signal es global al
    // proceso: set/restore envuelve CADA render para acotar la ventana;
    // requests concurrentes con esquemas distintos pueden solaparse en
    // el mismo tick (limitación documentada — un pool por esquema
    // requeriría aislamiento de estado global).
    const schemeCookie = opts.schemeCookie;
    const schemeFromRequest = (req: Request): ColorScheme | null => {
        if (!schemeCookie) return null;
        const cookies = req.headers.get("cookie") ?? "";
        const m = cookies.match(
            new RegExp(`(?:^|;\\s*)${schemeCookie}=(light|dark)(?:;|$)`));
        if (m) return m[1] as ColorScheme;
        const ch = req.headers.get("sec-ch-prefers-color-scheme");
        return ch === "dark" || ch === "light" ? ch : null;
    };
    const schemeHeaders = (): Record<string, string> =>
        schemeCookie
            ? {
                "Accept-CH": "Sec-CH-Prefers-Color-Scheme",
                "Critical-CH": "Sec-CH-Prefers-Color-Scheme",
                Vary: "Cookie, Sec-CH-Prefers-Color-Scheme",
            }
            : {};
    const schemeAttrFor = (req: Request): Record<string, string> => {
        const want = schemeFromRequest(req);
        return want ? { "data-elur-scheme": want } : {};
    };
    const withScheme = <T>(req: Request, fn: () => Promise<T>): Promise<T> => {
        const want = schemeFromRequest(req);
        if (!want) return fn();
        const prev = systemColorScheme.value;
        setSystemColorScheme(want);
        return fn().finally(() => setSystemColorScheme(prev));
    };

    if (!opts.prescanned && !opts.appDir) {
        throw new Error("[elur:ssr] createUniversalSsrHandler requiere appDir o prescanned");
    }
    const importer = opts.importer ?? ((p: string) => import(/* @vite-ignore */ p));
    const scanned = opts.prescanned?.routes ?? await scanRoutes(opts.appDir!);
    const routes = kitRoutesToUniversal(scanned.pages, importer);
    const actions = opts.prescanned?.actions
        ?? await scanActions(opts.appDir!);
    // Solo nombres públicos por página (actionNames de kit no es export
    // público del paquete): paths nunca llegan al HTML.
    const publicActionNames: Record<string, string[]> = {};
    for (const [page, pageActions] of Object.entries(actions)) {
        publicActionNames[page] = Object.keys(pageActions);
    }

    // Réplica del createActionResolver de kit handler.ts: resuelve el
    // page scope a la ruta patrón ("/items/7" → "/items/:id") y busca
    // el actionPath registrado por scanActions.
    const actionResolver: ActionResolver = async (name, page) => {
        const pageKey = page
            ? scanned.pages.some((r) => r.path === page)
                ? page
                : (matchRoute(page, scanned.pages)?.route.path ?? page)
            : undefined;
        const pageActions = pageKey
            ? actions[pageKey]
            : Object.values(actions).find((p: Record<string, string>) => p[name]);
        const actionPath = pageActions?.[name];
        if (!actionPath) return undefined;
        const mod = (await importer(actionPath)) as Record<string, unknown>;
        const fn = mod[name];
        return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown) : undefined;
    };

    /** Streaming universal: shell con boundary + loading ahora, body real
     * (árbol data-elur + nav-state + data) como swap chunk al resolver. */
    async function streamingUniversal(
        loadingPath: string,
        request: Request,
    ): Promise<Response> {
        const url = new URL(request.url);
        const schemeAttr = schemeAttrFor(request);
        const boundaryId = `elur-stream-${crypto.randomUUID().slice(0, 8)}`;
        const lmod = (await importer(loadingPath)) as {
            default?: (p?: unknown) => unknown;
        };
        const lout =
            typeof lmod.default === "function"
                ? await lmod.default({})
                : lmod.default;
        const loadingHtml = isUIResult(lout)
            ? renderUIResultFragment(lout)
            : renderToString(
                lmod.default as Parameters<typeof renderToString>[0],
            );
        const shellHtml = documentShell({
            title: opts.title ?? "Loading...",
            lang: opts.lang,
            htmlAttributes: { ...opts.htmlAttributes, ...schemeAttr },
            headLinks: [
                ...(opts.baseStyles === false ? [] : [BASE_STYLE_TAG]),
                ...(fontFaceTag ? [fontFaceTag] : []),
                ...(opts.headLinks ?? []),
            ],
            headScripts: opts.headScripts,
            body: `<div id="${boundaryId}">${loadingHtml}</div>`,
            data: { __elur_js_streaming: true, page: url.pathname },
            actions: publicActionNames,
            clientEntry: opts.clientEntry,
        });
        let aborted = false;
        const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
                const encoder = new TextEncoder();
                const onAbort = () => {
                    aborted = true;
                    try {
                        controller.close();
                    } catch { }
                };
                request.signal?.addEventListener("abort", onAbort, {
                    once: true,
                });
                const send = (html: string) => {
                    if (!aborted) controller.enqueue(encoder.encode(html));
                };
                try {
                    send(shellHtml);
                    const r = await withScheme(request, () =>
                        renderUniversalBody({
                            url: url.pathname + url.search,
                            routes,
                            shells: opts.shells,
                            shellId: opts.shellId,
                            importer,
                            request,
                        }));
                    if (aborted) return;
                    if (r.kind === "ok") {
                        // §3.15: metadata por página llega tras el
                        // primer chunk — buildHeadTags emite tags
                        // data-elur-head y el script los swapea.
                        const headTags = r.metadata
                            ? buildHeadTags(
                                r.metadata,
                                opts.title ?? "Elur Universal",
                            )
                            : undefined;
                        send(
                            buildResolvedChunk(
                                boundaryId,
                                r.body + navScripts(r.nav, r.data),
                                headTags,
                            ),
                        );
                    } else if (r.kind === "redirect") {
                        const safe = sanitizeRedirectUrl(r.url);
                        send(safe
                            ? `<script>window.location.href=${escapeJsonForScript(JSON.stringify(safe))};<\/script>`
                            : buildResolvedChunk(boundaryId, buildErrorNotice()));
                    } else if (r.kind === "kit" && matchRoute(url.pathname, scanned.pages)) {
                        // La página resultó `html`` — render de kit entero
                        // como chunk (sus markers extraen el body real).
                        const m = matchRoute(url.pathname, scanned.pages)!;
                        const res = await withScheme(request, () =>
                            renderPage({
                                route: m.route,
                                params: m.params,
                                searchParams: url.searchParams,
                                config: {
                                    lang: opts.lang,
                                    clientEntry: opts.kitClientEntry,
                                    renderEndpoint: false,
                                    router: { enabled: false },
                                    js: "modern",
                                },
                                importer,
                                actions: publicActionNames,
                                request,
                            }));
                        if (res.response) {
                            const loc = res.response.headers.get("Location");
                            const safeLoc = loc ? sanitizeRedirectUrl(loc) : null;
                            if (safeLoc) {
                                send(
                                    `<script>window.location.href=${escapeJsonForScript(JSON.stringify(safeLoc))};<\/script>`,
                                );
                            } else {
                                send(buildResolvedChunk(boundaryId, buildErrorNotice()));
                            }
                        } else {
                            send(
                                buildResolvedChunk(
                                    boundaryId,
                                    extractAppBody(res.html) ?? res.html,
                                ),
                            );
                        }
                    } else {
                        send(buildResolvedChunk(boundaryId, buildErrorNotice()));
                    }
                } catch (err) {
                    // El detalle interno queda en el log del servidor —
                    // al cliente solo llega el aviso genérico (V08).
                    console.error("[elur:ssr] stream boundary failed:", err);
                    send(buildResolvedChunk(boundaryId, buildErrorNotice()));
                } finally {
                    request.signal?.removeEventListener("abort", onAbort);
                    if (!aborted) controller.close();
                }
            },
            cancel() {
                aborted = true;
            },
        });
        return new Response(stream, {
            headers: new Headers({ ...STREAM_HEADERS, ...schemeHeaders() }),
        });
    }

    const fonts = opts.fonts ?? [];
    const fontsDir = opts.fontsDir ?? resolvePath(opts.appDir ?? ".", "..");
    const fontByFile = new Map(
        fonts.filter((f) => f.family && f.src)
            .map((f) => [f.src.split("/").pop()!, f] as const));
    const FONT_MIME: Record<string, string> = {
        ttf: "font/ttf", otf: "font/otf",
        woff: "font/woff", woff2: "font/woff2",
    };
    const fontFaceTag = fonts.length
        ? `<style data-elur-fonts>${generateFontFaceCss(fonts)}</style>`
        : null;

    return async (request: Request): Promise<Response> => {
        const url = new URL(request.url);

        // ADR-0135: fuentes registradas servidas bajo /_elur/fonts/<file>.
        // Solo archivos declarados en fonts[] — basename, sin traversal.
        if (url.pathname.startsWith("/_elur/fonts/") && request.method === "GET") {
            const file = url.pathname.slice("/_elur/fonts/".length);
            const decl = fontByFile.get(file);
            if (!decl) return new Response("Not Found", { status: 404 });
            const ext = file.split(".").pop()?.toLowerCase() ?? "";
            try {
                const bytes = await readFile(join(fontsDir, decl.src));
                return new Response(bytes, {
                    headers: {
                        "Content-Type": FONT_MIME[ext] ?? "application/octet-stream",
                        "Cache-Control": "public, max-age=31536000, immutable",
                    },
                });
            } catch {
                return new Response("Not Found", { status: 404 });
            }
        }

        // Server actions — mismo endpoint y protocolo que kit.
        if (url.pathname === "/__elur-js/actions" && request.method === "POST") {
            return handleActionRequest(request, actionResolver, opts.actionSecurity);
        }

        // Data endpoint (R3.6/V08): en navegación SPA el cliente no puede
        // correr page.data.ts (es código de servidor) — lo fetchea aquí.
        // screen-host llama loadData por entry con meta.hasLoader.
        // Política: target same-origin únicamente (un URL absoluto a otro
        // origen no "resolve" su pathname contra nuestras rutas — 400),
        // el loader recibe un Request SINTÉTICO del destino (su request.url
        // es la página, no este endpoint) con los headers del cliente
        // (cookies/auth viajan), errores nunca filtran el mensaje interno
        // y toda respuesta es no-store (data potencialmente por usuario).
        if (url.pathname === "/__elur-js/data" && request.method === "GET") {
            const noStore = { "cache-control": "no-store" };
            const target = url.searchParams.get("url") ?? "";
            let targetUrl: URL;
            try {
                targetUrl = new URL(target, url.origin);
            } catch {
                return Response.json(
                    { error: "bad url" },
                    { status: 400, headers: noStore },
                );
            }
            if (targetUrl.origin !== url.origin) {
                return Response.json(
                    { error: "cross-origin target" },
                    { status: 400, headers: noStore },
                );
            }
            const m = matchRoute(targetUrl.pathname, scanned.pages);
            if (!m) {
                return Response.json(
                    { error: "not found" },
                    { status: 404, headers: noStore },
                );
            }
            const dataPath = m.route.dataPath;
            if (!dataPath) {
                return Response.json({ data: null }, { headers: noStore });
            }
            if (request.signal?.aborted) {
                return Response.json(
                    { error: "aborted" },
                    { status: 503, headers: noStore },
                );
            }
            try {
                const dmod = (await importer(dataPath)) as {
                    load?: (a: unknown) => Promise<unknown>;
                };
                const data = dmod.load
                    ? await dmod.load({
                        params: m.params,
                        searchParams: targetUrl.searchParams,
                        request: new Request(targetUrl, request),
                        signal: request.signal,
                    })
                    : null;
                return Response.json(
                    { data: data ?? null },
                    { headers: noStore },
                );
            } catch (e) {
                console.error("[elur:data] loader failed:", e);
                return Response.json(
                    { error: "loader failed" },
                    { status: 500, headers: noStore },
                );
            }
        }

        const pathname = url.pathname + url.search;
        const match = matchRoute(url.pathname, scanned.pages);
        const schemeAttr = schemeAttrFor(request);

        // Streaming: loading.ts existe → shell + fallback inmediatos,
        // el contenido real llega como swap chunk (boundary elur-stream-*).
        // El clientEntry es type="module" (diferido): hidrata DESPUÉS del
        // swap — los data-elur-id/nav-state viajan dentro del template.
        if (match?.route.loadingPath && opts.streaming !== false) {
            return streamingUniversal(match.route.loadingPath, request);
        }

        const r = await withScheme(request, () =>
            renderUniversalBody({
                url: pathname,
                routes,
                shells: opts.shells,
                shellId: opts.shellId,
                importer,
                request,
            }));

        if (r.kind === "kit") {
            // Página `html`` — delega al pipeline real de kit (loaders,
            // layouts, metadata, cachePolicy, islands markup). El entry
            // universal no se inyecta: hidrataría un DOM que no emitió.
            if (!match) return new Response("Not Found", { status: 404 });
            const res = await withScheme(request, () =>
                renderPage({
                    route: match.route,
                    params: match.params,
                    searchParams: url.searchParams,
                    config: {
                        lang: opts.lang,
                        clientEntry: opts.kitClientEntry,
                        renderEndpoint: false,
                        router: { enabled: false },
                        js: "modern",
                    },
                    importer,
                    actions: publicActionNames,
                    request,
                }));
            if (res.response) return res.response;
            const headers = new Headers({
                "Content-Type": "text/html; charset=utf-8",
                ...schemeHeaders(),
            });
            if (res.clearActionErrorCookie) {
                headers.append("Set-Cookie", res.clearActionErrorCookie);
            }
            return new Response(res.html, {
                status: res.status ?? 200,
                headers,
            });
        }
        if (r.kind === "redirect") {
            const safe = sanitizeRedirectUrl(r.url);
            if (!safe) return new Response("Bad redirect", { status: 400 });
            return new Response(null, {
                status: r.status,
                headers: { Location: safe },
            });
        }
        if (r.kind === "not-found") {
            return new Response("Not Found", { status: 404 });
        }

        // ADR-0131: las reglas stateStyle van en <head> — una pantalla
        // servida "seleccionada" ya debe pintarse así antes de hidratar.
        const headLinks = [
            ...(opts.baseStyles === false ? [] : [BASE_STYLE_TAG]),
            ...(fontFaceTag ? [fontFaceTag] : []),
            ...(opts.headLinks ?? [])];
        if (r.stateCss) {
            headLinks.push(`<style data-elur-states>${r.stateCss}</style>`);
        }
        const html = documentShell({
            title: r.metadata?.title ?? opts.title ?? "Elur Universal",
            metadata: r.metadata,
            lang: opts.lang,
            htmlAttributes: { ...opts.htmlAttributes, ...schemeAttr },
            headLinks,
            headScripts: opts.headScripts,
            body: r.body + serializeNavPayload(r.nav),
            data: r.data,
            actions: publicActionNames,
            clientEntry: opts.clientEntry,
        });

        return new Response(html, {
            status: 200,
            headers: {
                "Content-Type": "text/html; charset=utf-8",
                ...schemeHeaders(),
            },
        });
    };
}
