// mountEmbeddedApp — composition root DOM-free para targets embebidos
// (U16, ADR-0070). Reemplaza el wiring a mano de targets/*/entry.ts:
// la app entrega su AppDefinition, el mount crea el EmbeddedHost,
// monta ScreenHost (routed) o reconciler (documento) e instala los
// handlers reservados __elur_* del contrato embebido.

import { createReconciler } from "../reconciler/reconciler";
import { createEmbeddedHost, type EmbeddedHost } from "../backends/android";
import { createScreenHost } from "../router/screen-host";
import { createI18n } from "../i18n/index";
import { loadI18nHostInfo } from "../i18n/host";
import type { AppDefinition, HostServices, MountHandle } from "./types";

export interface EmbeddedMountHandle extends MountHandle {
    host: EmbeddedHost;
}

/**
 * Monta la app sobre el bridge nativo del entorno embebido.
 * Lee la cap native-list del propio host (ADR-0054) — nunca se asume
 * por plataforma. El caller hace host.flush() tras el mount.
 */
export function mountEmbeddedApp(
    app: AppDefinition,
    services: HostServices = {},
): EmbeddedMountHandle {
    const handlers: Record<string, (e?: unknown) => void> = app.handlers;
    const host = createEmbeddedHost(handlers);
    const nativeList = host.versions().caps.nativeList;
    const i18nDecl = services.i18n;
    const i18n = i18nDecl ? createI18n({
        messages: i18nDecl.messages,
        requested: i18nDecl.hostInfo?.locales ?? [],
        fallbackLocale: i18nDecl.fallbackLocale,
        tzOffsetMinutes: i18nDecl.hostInfo?.tzOffsetMinutes ?? 0,
    }) : null;
    // Negociación con el host (módulo nativo "i18n"): el caller puede
    // fijar hostInfo explícito; sin él se consulta al módulo. `ready`
    // cubre esta negociación — tras ready el locale/tz son los del
    // sistema o el fallback declarado.
    const i18nReady: Promise<void> = i18n && !i18nDecl!.hostInfo
        ? loadI18nHostInfo(host.modules).then((info) => {
            i18n.setHostInfo(info);
        })
        : Promise.resolve();

    if ("router" in app) {
        const screenHost = createScreenHost({
            router: app.router,
            routes: app.routes,
            shells: app.shells,
            emit: host.emit,
            handlers,
            nativeList,
            loadData: services.loadData,
            importer: services.importer,
            onError: services.onError,
            onDelegate: services.onDelegate,
            data: services.data,
            dataUrl: services.dataUrl,
        });
        // __elur_back: el host nativo lo invoca para hw back.
        handlers["__elur_back"] = () => { void app.router.back(); };
        // Swipe-back nativo (ADR-0013): ElurShellView conduce el
        // edge-drag en Kotlin; JS monta el preview y resuelve al soltar.
        handlers["__elur_swipe_begin"] = () => { screenHost.popPreview(); };
        handlers["__elur_swipe_commit"] = () => {
            void app.router.back({ transition: { kind: "none" } })
                .then((ok) => {
                    if (!ok) screenHost.cancelPopPreview();
                });
        };
        handlers["__elur_swipe_cancel"] = () => {
            screenHost.cancelPopPreview();
        };
        // Deep link (ADR-0022): el host envía path+query; el synthetic
        // stack del router construye parent→top para rutas anidadas.
        handlers["__elur_deeplink"] = (url) => {
            void app.router.push(
                typeof url === "string" && url ? url : "/");
        };
        const ready = app.router.push(services.initialUrl ?? "/")
            .then(() => screenHost.settled())
            .then(() => i18nReady);
        return { host, screenHost, ready, i18n };
    }

    createReconciler({
        ir: app.document,
        signals: app.signals,
        emit: host.emit,
        handlers,
        keyFns: app.keyFns,
        factories: app.factories,
        nativeList,
    });
    return { host, screenHost: null, ready: i18nReady, i18n };
}
