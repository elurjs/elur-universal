// mountWebApp — composition root web (DOM) para SPA frescas
// (U16, ADR-0070). Reemplaza el wiring a mano de targets/web/main.ts:
// applier + ScreenHost + history adapter + swipe-back se componen
// aquí; el caller entrega container + AppDefinition + HostServices.
// La adopción SSR es otro modo: hydrateUniversal (backends/web/hydrate).

import {
    renderIR, createWebApplier, attachSwipeBack,
} from "../backends/web";
import { createWebHistoryAdapter } from "../adapters/web-history";
import { createScreenHost } from "../router/screen-host";
import { setAppState } from "../router/lifecycle";
import { effect } from "@elurjs/core/signals";
import type { ModuleEntry, ModuleRuntime } from "../native/module";
import {
    createWebModuleRuntime,
    negotiateWebModules,
    registeredWebModules,
    registerWebModule,
} from "../native/webModule";
import type { WebModule } from "../native/webModule";
import {
    loadRestoreSnapshot,
    persistSnapshot,
    restoreNavStack,
    snapshotState,
} from "./state";
import type { AppDefinition, HostServices, MountHandle } from "./types";
import { setDebugNow } from "./clock";
import { installInspector, inspectRequested } from "../backends/web/inspect";
import { installWorkerRunner } from "../backends/web/workerRunner";
import { setReducedMotion, setViewport } from "../runtime/environment";

/** ADR-0197 — viewport/reducedMotion del navegador. Devuelve el dispose
 *  de listeners; en SSR/no-DOM es no-op. */
function installWebEnvironment(): () => void {
    if (typeof window === "undefined" || !window.addEventListener) {
        return () => { };
    }
    const onResize = (): void => {
        setViewport({
            width: window.innerWidth,
            height: window.innerHeight,
            fontScale: 1,
        });
    };
    onResize();
    window.addEventListener("resize", onResize);
    let mq: MediaQueryList | null = null;
    const onMotion = (e: MediaQueryListEvent): void => {
        setReducedMotion(e.matches);
    };
    if (typeof window.matchMedia === "function") {
        mq = window.matchMedia("(prefers-reduced-motion: reduce)");
        setReducedMotion(mq.matches);
        mq.addEventListener?.("change", onMotion);
    }
    return () => {
        window.removeEventListener("resize", onResize);
        mq?.removeEventListener?.("change", onMotion);
    };
}

/** Servicios web: HostServices + ganchos específicos del target DOM. */
export interface WebAppServices extends HostServices {
    /** Override del loader SPA; el default fetchea
     *  `/__elur-js/data?url=` (endpoint de createUniversalSsrHandler)
     *  y LANZA en !ok — el error llega a onError y la entry monta
     *  degradada (V08). Tragar !ok→undefined ocultaba el fallo. */
    loadData?: HostServices["loadData"];
}

export interface WebMountHandle extends MountHandle {
    /** Cierra el ScreenHost y desinstala el history adapter. */
    dispose(): void;
}

export async function mountWebApp(
    app: AppDefinition,
    container: HTMLElement,
    services: WebAppServices = {},
): Promise<WebMountHandle> {
    const handlers: Record<string, (e?: unknown) => void> = app.handlers;
    // ADR-0197 — entorno reactivo del navegador (resize/motion).
    const disposeEnvironment = installWebEnvironment();
    // Reloj determinista (docs §3.16): `?__now=<ms>` fija clock() — el
    // runner de paridad usa la misma hora en web y Android (-e now).
    const nowQ = typeof location !== "undefined"
        ? new URLSearchParams(location.search).get("__now") : null;
    if (nowQ !== null) setDebugNow(Number(nowQ));
    if (typeof location !== "undefined" && inspectRequested(location)) {
        installInspector(document);
    }
    // ADR-0189: los worklets elegibles (src literal, sin import())
    // corren en un Worker dedicado con watchdog de CPU — el default
    // lazy del runner caía al main-thread sin cuota. spring/sequence
    // y los worklets con capturas por closure quedan en el fallback
    // interno, declarado.
    installWorkerRunner();
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", () => {
            setAppState(document.visibilityState === "hidden" ? "background" : "active");
        });
    }

    // ADR-0076 §8.3 + ADR-0082: web tiene registry de variantes —
    // registerWebModule al importar `fallback.web` del paquete. La
    // negociación es la misma que en host embebido: required sin impl
    // registrada (o excluido por `platforms`) aborta con
    // module_not_found; optional entrega el sentinel `unavailable`,
    // nunca null implícito.
    const negotiated = await negotiateWebModules(services.modules);
    const modules: Record<string, ModuleEntry> = negotiated.modules;
    let moduleRuntime: ModuleRuntime | null = negotiated.runtime;

    if ("router" in app) {
        // ADR-0111: el módulo "state" web (sessionStorage) alimenta el
        // mismo contrato save/getRestore que el host Android — un
        // refresh preserva nav+app mientras la pestaña viva. Impl del
        // framework: solo se registra si la app no trae uno propio.
        if (registeredWebModules().indexOf("state") < 0) {
            registerWebModule(webStateModule);
        }
        if (!moduleRuntime) moduleRuntime = createWebModuleRuntime();
        const rt = moduleRuntime;
        const applier = createWebApplier(container, handlers);
        const host = createScreenHost({
            router: app.router,
            routes: app.routes,
            shells: app.shells,
            emit: applier.emit,
            handlers,
            loadData: services.loadData ?? defaultWebLoadData,
            importer: services.importer,
            onError: services.onError,
            onDelegate: services.onDelegate,
            data: services.data,
            dataUrl: services.dataUrl,
        });
        // Restauración de scroll settle-aware (V10): con montaje async
        // (importer/loader) restaurar antes de que la pantalla exista
        // buscaría scrollers ausentes — el adapter espera a settled().
        const adapter = createWebHistoryAdapter({
            deferRestore: (cb) => {
                void host.settled().then(() => {
                    requestAnimationFrame(cb);
                });
            },
        });
        // Restore gate (ADR-0111, espejo de embedded.ts): el snapshot
        // previo viaja ANTES del push inicial; los pushes de
        // restoreNavStack no tocan history — el adapter se conecta tras
        // el restore para no duplicar entradas con las que el browser
        // ya retiene de la sesión anterior. Solo aplica si el top del
        // snapshot coincide con la URL viva (un refresh aterriza donde
        // estaba) y la app no fuerza initialUrl — un mount en otra ruta
        // no es una recreación y no debe rescatar nav ajena.
        let snapshot = await loadRestoreSnapshot(rt);
        const topUrl = snapshot && snapshot.nav.stack.length
            ? snapshot.nav.stack[snapshot.nav.stack.length - 1].url
            : null;
        if (services.initialUrl !== undefined ||
            topUrl !== location.pathname + location.search) {
            snapshot = null;
        }
        if (snapshot) {
            await restoreNavStack(app.router, snapshot.nav);
            if (services.state && snapshot.app !== undefined) {
                services.state.restore(snapshot.app);
            }
            app.router.connect(adapter);
        } else {
            app.router.connect(adapter);
            // La URL inicial incluye el query — droparlo rompe rutas
            // que leen params de query al arrancar.
            await app.router.push(
                services.initialUrl
                ?? location.pathname + location.search);
        }
        // Persistencia reactiva: cada commit de nav empuja {nav,app} —
        // un refresh pierde como mucho el commit en vuelo.
        const stopPersist = effect(() => {
            app.router.stack.value;
            persistSnapshot(rt, snapshotState(app.router, services.state));
        });
        // El shell existe tras el primer render APLICADO: settled()
        // cubre factories/loaders async pero el applier commitea por
        // rAF — sin este frame el querySelector no encuentra el shell.
        await host.settled();
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        const shellEl = container.querySelector<HTMLElement>(
            "[data-elur-type='shell']");
        if (shellEl) {
            attachSwipeBack(shellEl, {
                begin: () => host.popPreview(),
                commit: () => {
                    void app.router.back({ transition: { kind: "none" } });
                },
                cancel: () => host.cancelPopPreview(),
            }, applier.elementMap);
        }
        // ADR-0200: Escape cierra el overlay/guard de la cima antes de
        // que el navegador haga cualquier otra cosa.
        const onEscape = (e: KeyboardEvent): void => {
            if (e.key === "Escape" && host.handleBack()) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener("keydown", onEscape);
        return {
            screenHost: host,
            ready: Promise.resolve(),
            modules,
            dispose() {
                stopPersist();
                disposeEnvironment();
                window.removeEventListener("keydown", onEscape);
                adapter.dispose();
                host.dispose();
                moduleRuntime?.reset();
            },
        };
    }

    renderIR({
        container,
        ir: app.document,
        signals: app.signals,
        handlers,
        keyFns: app.keyFns,
        factories: app.factories,
    });
    return {
        screenHost: null,
        ready: Promise.resolve(),
        modules,
        dispose() {
            disposeEnvironment();
            moduleRuntime?.reset();
        },
    };
}

const WEB_STATE_KEY = "elur:state";

/** Impl web del módulo "state" (ADR-0111): el snapshot NavState vive
 *  en sessionStorage — sobrevive refresh/hot-reload dentro de la
 *  pestaña, muere con ella (misma semántica que el proceso del host).
 *  El payload es opaco: el impl nunca lo inspecciona, igual que
 *  ElurStateModule en Android. */
const webStateModule: WebModule = {
    name: "state",
    onCommand(_callId, command, argsJson, reply) {
        if (command === "save") {
            try {
                sessionStorage.setItem(WEB_STATE_KEY, argsJson);
            } catch { /* storage lleno/denegado — persistencia best-effort */ }
            reply.ok("{}");
        } else if (command === "getRestore") {
            let snapshot: unknown = null;
            try {
                const raw = sessionStorage.getItem(WEB_STATE_KEY);
                // Consume-on-read: un segundo mount en la misma pestaña
                // no debe rescatar el snapshot del anterior; el effect
                // de persistencia lo re-escribe en el próximo commit.
                if (raw) {
                    sessionStorage.removeItem(WEB_STATE_KEY);
                    snapshot = JSON.parse(raw);
                }
            } catch { /* json corrupto → boot fresco */ }
            reply.ok(JSON.stringify({ snapshot }));
        } else {
            reply.err("unknown_command", "comando desconocido: " + command);
        }
    },
};

/** Loader SPA por defecto: GET /__elur-js/data; !ok → error a onError
 *  (V08) en vez de undefined silencioso. */
async function defaultWebLoadData(args: {
    url: string;
}): Promise<unknown> {
    const res = await fetch(
        `/__elur-js/data?url=${encodeURIComponent(args.url)}`);
    if (!res.ok) {
        throw new Error(
            `[elur] loadData ${args.url}: HTTP ${res.status}`);
    }
    return ((await res.json()) as { data?: unknown }).data;
}
