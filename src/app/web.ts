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
import { createI18n } from "../i18n/index";
import { defineNativeModule, moduleError } from "../native/module";
import type { ModuleEntry } from "../native/module";
import type { AppDefinition, HostServices, MountHandle } from "./types";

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
    // El host web aporta preferencia de locale y offset de zona desde
    // navigator/Date — el formateo sigue siendo JS puro del perfil.
    const i18nDecl = services.i18n;
    const i18nInfo = i18nDecl?.hostInfo ?? {
        locales: [...(navigator.languages ?? [navigator.language])],
        tzOffsetMinutes: -new Date().getTimezoneOffset(),
    };
    const i18n = createI18n({
        messages: i18nDecl?.messages,
        requested: i18nInfo.locales,
        fallbackLocale: i18nDecl?.fallbackLocale,
        tzOffsetMinutes: i18nInfo.tzOffsetMinutes,
    });

    // ADR-0076 §8.3: web no tiene registry de módulos — la negociación
    // aplica igual: required declarado aborta el mount (module_not_found)
    // y optional entrega el sentinel `unavailable`, nunca null implícito.
    const modules: Record<string, ModuleEntry> = {};
    if (services.modules) {
        const missing: string[] = [];
        for (const def of services.modules.required ?? []) {
            defineNativeModule(def);
            missing.push(def.name);
            modules[def.name] = { status: "unavailable", reason: "capability" };
        }
        for (const def of services.modules.optional ?? []) {
            defineNativeModule(def);
            modules[def.name] = { status: "unavailable", reason: "capability" };
        }
        if (missing.length) {
            throw moduleError(
                "module_not_found",
                "[native] módulos requeridos sin registry en web: " +
                missing.join(","));
        }
    }

    if ("router" in app) {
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
        app.router.connect(adapter);
        // La URL inicial incluye el query — droparlo rompe rutas que
        // leen params de query al arrancar.
        await app.router.push(
            services.initialUrl
            ?? location.pathname + location.search);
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
        return {
            screenHost: host,
            ready: Promise.resolve(),
            i18n,
            modules,
            dispose() { adapter.dispose(); host.dispose(); },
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
        i18n,
        modules,
        dispose() { },
    };
}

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
