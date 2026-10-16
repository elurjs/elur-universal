// Hydration cliente — Capa 4 web, lado browser.
// Adopta el DOM servido por SSR por data-elur-id (ADR-0019): el reconciler
// re-corre el MISMO IR con el MISMO idMap/idPrefix → cada create-node con
// id N adopta `[data-elur-id="N"]` en vez de crear. Mismatch → create
// (degrada, no rompe). update-* se aplican igual (idempotentes).
//
// Router: `elur-nav-state` lleva el stack del servidor; el replay vía
// router.push regenera entry-1..N (mismo counter reset) → cada pantalla
// recupera su idPrefix. El history adapter nace en modo hydrate:
// los commits del replay hacen replaceState (el navegador ya está en
// la URL — no hay entradas que añadir).

import type { Signal } from "@elurjs/core/signals";
import { createDisplayListBatcher } from "./batcher";
import { applyDomOp, attachSwipeBack, installWebThemeEnvironment } from "./index";
import type { DomApplyCtx } from "./index";
import { createScreenHost } from "../../router/screen-host";
import { createRouter, defineRoutes, resetEntryCounter } from "../../router";
import { NAV_STATE_MIN_VERSION, NAV_STATE_VERSION } from "../../router/types";
import { createWebHistoryAdapter } from "../../adapters/web-history";
import type { SSRNavPayload } from "../../adapters/ssr-resolver";
import type { RouteRecord, ShellDef } from "../../router/types";
import { injectBaseCss } from "./base-css";
import { negotiateWebModules } from "../../native/webModule";
import type { NativeModuleDef } from "../../native/module";
import { setDebugNow } from "../../app/clock";
import { installInspector, inspectRequested } from "./inspect";
import { installWorkerRunner } from "./workerRunner";

export type HydrateOptions = {
    container: HTMLElement;
    routes: RouteRecord[];
    shells?: ShellDef[];
    shellId?: string;
    handlers?: Record<string, (e?: unknown) => void>;
    /**
     * Importer para `meta.layouts` de las rutas — debe resolver las
     * mismas rutas que el servidor (en bundles: mapa path→import()).
     */
    importer?: (path: string) => Promise<unknown>;
    /** ADR-0134 — módulos explícitos; los auto-declarados por import se
     *  negocian igual que en `mountWebApp`, siempre TRAS el replay (los
     *  servicios que reaccionan a la negociación no alteran la adopción). */
    modules?: { required?: NativeModuleDef[]; optional?: NativeModuleDef[] };
    /** ADR-0137 — build estático (SSG): no existe `/__elur-js/data` — una
     *  navegación SPA a una página con loader se resuelve como navegación
     *  de documento al HTML pre-renderizado (`location.assign`). */
    staticSite?: boolean;
    /** Tras hidratar y negociar módulos (`app/client.ts` → `onReady`). */
    onReady?: () => void;
};


/**
 * Hidrata el DOM servido por `renderUniversalBody` (ADR-0019).
 * - Lee `elur-nav-state` y `elur-data` del documento.
 * - Re-siembra el router (entry-1..N → mismos idPrefix que el servidor).
 * - Crea el ScreenHost: su reconciler re-corre el MISMO IR → cada
 *   create-node con id N adopta `[data-elur-id="N"]` (nunca recrea).
 * - El history adapter nace en modo hydrate: los commits del replay
 *   inicial hacen replaceState (la URL ya es la correcta).
 */
export async function hydrateUniversal(opts: HydrateOptions): Promise<void> {
    const { container, routes, shells = [] } = opts;
    const handlers = opts.handlers ?? {};
    // Reloj determinista (docs §3.16): `?__now=<ms>` fija clock() — el
    // runner de paridad usa la misma hora en web y Android (-e now).
    const nowQ = typeof location !== "undefined"
        ? new URLSearchParams(location.search).get("__now") : null;
    if (nowQ !== null) setDebugNow(Number(nowQ));
    if (typeof location !== "undefined" && inspectRequested(location)) {
        installInspector(document);
    }
    // ADR-0189: misma política que mountWebApp — worklets literales al
    // Worker dedicado con watchdog; el resto al fallback declarado.
    installWorkerRunner();
    injectBaseCss(document);
    container.setAttribute("data-elur-root", "");
    // ADR-0132/0141: el path de hidratación no pasa por createWebApplier —
    // sin esta llamada prefers-color-scheme y la cookie de tema jamás se
    // leían en páginas SSR (el carril `dark` de la matriz lo expuso).
    installWebThemeEnvironment(document);

    const navEl = document.getElementById("elur-nav-state");
    const dataEl = document.getElementById("elur-data");
    let nav: SSRNavPayload | null = navEl?.textContent
        ? JSON.parse(navEl.textContent)
        : null;
    // V10/ADR-0151 — nav-state canónico versionado: un payload fuera de
    // la ventana [NAV_STATE_MIN_VERSION, NAV_STATE_VERSION] no puede
    // re-sembrar el stack — degrada a mount fresco con log.
    if (nav && (typeof nav.v !== "number" || nav.v < NAV_STATE_MIN_VERSION || nav.v > NAV_STATE_VERSION)) {
        console.warn(
            `[elur] nav-state v${nav.v} != runtime v${NAV_STATE_VERSION} — cold mount`,
        );
        nav = null;
    }
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : undefined;

    const router = createRouter({
        routes: defineRoutes(routes),
        shells,
    });

    const elementMap = new Map<number, HTMLElement>();
    // Página no-universal (html`` de kit): en cliente equivale a
    // navegación de documento. Durante el replay inicial es no-op —
    // kit ya sirvió esa página renderizada. El mismo flag gatea las
    // transiciones nav-*: durante el replay el DOM ya está servido.
    let hydrated = false;
    const isHydrated = () => hydrated;
    const onDelegate = (entry: { match: { url: string } }) => {
        if (hydrated && typeof location !== "undefined") {
            location.assign(entry.match.url);
        }
    };
    // V09 — aplicador DOM ÚNICO compartido con mount (applyDomOp):
    // adopt=true → create-node busca el nodo SSR en el índice una vez;
    // hydrated() gatea las transiciones nav durante el replay.
    const applyCtx: DomApplyCtx = {
        elementMap,
        handlers,
        container,
        listeners: new Map(),
        adopt: true,
        hydrated: isHydrated,
    };
    const batcher = createDisplayListBatcher((op) => applyDomOp(op, applyCtx));

    const host = createScreenHost({
        router,
        routes,
        emit: (op) => batcher.emit(op),
        handlers,
        shells,
        shellId: opts.shellId,
        data,
        // La data SSR pertenece al top servido (R3.6) — el resto de
        // entries con loader fetchea la suya al montar (navegación SPA).
        dataUrl: nav?.current?.url,
        loadData: opts.staticSite
            // ADR-0137: sin endpoint de data — document nav al HTML
            // pre-renderizado. La promesa nunca resuelve: la descarga
            // del documento desmonta esta página antes de que una
            // mount degradada sin data pueda pintar.
            ? ({ url }) => {
                location.assign(url);
                return new Promise<never>(() => { });
            }
            : async ({ url }) => {
                // V08 — semántica explícita: un !ok es un error público con
                // status, no un "sin data" silencioso (screen-host lo enruta
                // a opts.onError; la pantalla monta degradada, no muda).
                const res = await fetch(
                    `/__elur-js/data?url=${encodeURIComponent(url)}`);
                if (!res.ok) {
                    const err = new Error(
                        `data load failed: ${res.status} ${url}`,
                    ) as Error & { status?: number };
                    err.status = res.status;
                    throw err;
                }
                return ((await res.json()) as { data?: unknown }).data;
            },
        importer: opts.importer,
        onDelegate,
    });

    // Swipe-back interactivo (ADR-0013): el recognizer vive en el shell
    // (adoptado del HTML SSR); begin/cancel son preview ops del host,
    // commit = router.back con transition none (el gesto ya colocó las
    // pantallas). Se ata al final de hydrate: el shell existe ya en el
    // elementMap y el gesto no puede dispararse antes.
    const wireSwipeBack = () => {
        const shellEl = container.querySelector<HTMLElement>("[data-elur-type='shell']");
        if (shellEl) {
            attachSwipeBack(shellEl, {
                begin: () => host.popPreview(),
                commit: () => { void router.back({ transition: { kind: "none" } }); },
                cancel: () => host.cancelPopPreview(),
            }, elementMap);
        }
    };

    if (!nav || !nav.current) {
        // Sin payload SSR → render normal client-side (degradado):
        // el push a la URL actual monta la pantalla fresca.
        const history = createWebHistoryAdapter();
        router.connect(history);
        await router.push(location.pathname + location.search);
        await host.settled();
        batcher.flushSync();
        hydrated = true;
        wireSwipeBack();
        await negotiateWebModules(opts.modules);
        opts.onReady?.();
        return;
    }

    // History adapter: modo hydrate durante el replay del stack SSR,
    // luego normal. `data` (loader) llega al factory via ctx en
    // screen-host (el script elur-data lo serializó el servidor).
    // deferRestore (V10): el scroll se restaura cuando el host terminó
    // de montar/aplicar (settled + un frame) — no un rAF tras el commit
    // del router, que con loader/importer lento buscaría scrollers
    // aún ausentes.
    const history = createWebHistoryAdapter({
        hydrate: true,
        deferRestore: (cb) => {
            void host.settled().then(() => requestAnimationFrame(cb));
        },
    });
    router.connect(history);

    // Replay del stack SSR → entry-1..N (mismo orden → mismos idPrefix).
    resetEntryCounter();
    for (const entry of nav.stack) {
        await router.push(entry.url);
    }
    await host.settled();
    history.endHydration();
    batcher.flushSync();
    hydrated = true;
    wireSwipeBack();
    await negotiateWebModules(opts.modules);
    opts.onReady?.();
}
