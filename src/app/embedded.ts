// mountEmbeddedApp — composition root DOM-free para targets embebidos
// (U16, ADR-0070). Reemplaza el wiring a mano de targets/*/entry.ts:
// la app entrega su AppDefinition, el mount crea el EmbeddedHost,
// monta ScreenHost (routed) o reconciler (documento) e instala los
// handlers reservados __elur_* del contrato embebido.

import { effect } from "@elurjs/core/signals";
import { createReconciler } from "../reconciler/reconciler";
import { createEmbeddedHost, type EmbeddedHost } from "../backends/native";
import { createScreenHost } from "../router/screen-host";
import { mergeDeclaredModules, moduleError } from "../native/module";
import type { ModuleEntry } from "../native/module";
import {
    loadRestoreSnapshot,
    persistSnapshot,
    restoreNavStack,
    snapshotState,
    stateModuleDef,
} from "./state";
import { defaultEmbeddedLoadData } from "./load-data";
import {
    setReducedMotion, setViewport, setWindowInsets,
} from "../runtime/environment";
import type { AppDefinition, HostServices, MountHandle } from "./types";

/** Payload de un canal reservado: objeto ya parseado o JSON string. */
function envPayload(raw: unknown): Record<string, unknown> | null {
    if (typeof raw === "string") {
        try {
            const v = JSON.parse(raw) as unknown;
            return v !== null && typeof v === "object"
                ? v as Record<string, unknown> : null;
        } catch {
            return null;
        }
    }
    return raw !== null && typeof raw === "object"
        ? raw as Record<string, unknown> : null;
}

function installEnvironmentHandlers(
    handlers: Record<string, (e?: unknown) => void>,
): void {
    handlers["__elur_viewport"] = (raw) => {
        const p = envPayload(raw);
        if (!p) return;
        const num = (v: unknown): number | undefined =>
            typeof v === "number" && Number.isFinite(v) ? v : undefined;
        setViewport({
            width: num(p.width),
            height: num(p.height),
            fontScale: num(p.fontScale),
        });
    };
    handlers["__elur_insets"] = (raw) => {
        const p = envPayload(raw);
        if (!p) return;
        const num = (v: unknown): number | undefined =>
            typeof v === "number" && Number.isFinite(v) ? v : undefined;
        setWindowInsets({
            top: num(p.top), right: num(p.right),
            bottom: num(p.bottom), left: num(p.left),
            imeBottom: num(p.imeBottom),
        });
    };
    handlers["__elur_reduced_motion"] = (raw) => {
        const v = typeof raw === "string" ? raw : String(raw);
        setReducedMotion(v === "1" || v === "true");
    };
}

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
    // ADR-0197 — canales de entorno del host (viewports/insets/motion).
    // Aditivos: un host que no los emite conserva los defaults.
    installEnvironmentHandlers(handlers);
    // R4.1: los contadores del mundo vivo (nodos/effects/worklets) los
    // produce el reconciler que aún no existe — la fuente se cablea
    // tras crearlo y los snapshots del host la leen en diferido.
    let liveMetrics: (() => Record<string, number>) | null = null;
    const host = createEmbeddedHost(handlers, {
        gauges: () => (liveMetrics ? liveMetrics() : {}),
    });
    const caps = host.versions().caps;
    const nativeList = caps.nativeList;
    const skia = caps.skia;
    // Negociación de módulos declarados (ADR-0076 §8.3): handshake contra
    // __elur_module_ctl — abre el epoch de sesión en el host y prueba la
    // presencia de cada def. required ausente → aborto transaccional:
    // ready rechaza y la sesión se cierra antes de commitear nada.
    const moduleHandles: Record<string, ModuleEntry> = {};
    // ADR-0100: se negocian los defs explícitos (services.modules) MÁS
    // los auto-declarados por import (declareModule) como optional —
    // el import ya es la declaración; required explícito sigue siendo
    // override para abort-at-mount.
    const declaredModules = mergeDeclaredModules(services.modules);
    const moduleGate: Promise<void> = declaredModules
        ? host.modules.negotiate(declaredModules).then((n) => {
            for (const k in n.handles) moduleHandles[k] = n.handles[k];
            if (!n.ok) {
                host.close();
                throw moduleError(
                    "module_not_found",
                    "[native] módulos requeridos ausentes en el host: " +
                    n.missing.join(","));
            }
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
            skia,
            openUrl: host.openUrl,
            onBackInterceptChange: host.setBackIntercept,
            loadData: services.loadData ?? defaultEmbeddedLoadData,
            importer: services.importer,
            onError: services.onError,
            onDelegate: services.onDelegate,
            data: services.data,
            dataUrl: services.dataUrl,
        });
        liveMetrics = () => screenHost.screenMetrics();
        // __elur_back: el host nativo lo invoca para hw back. Los
        // overlays/guards consumen primero (ADR-0200).
        handlers["__elur_back"] = () => {
            if (screenHost.handleBack()) return;
            void app.router.back();
        };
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
        // Restauración de proceso (U21/ADR-0075): el host retiene el
        // último snapshot emitido y lo devuelve vía state.getRestore
        // tras una recreación. La negociación corre ANTES del push
        // inicial y de deeplinks en vuelo (restoreGate): un intent que
        // aterriza durante el restore se encola tras él — nunca se
        // intercala push a push con la reconstrucción del stack.
        const restoreGate = moduleGate.then(() => loadRestoreSnapshot(host.modules));
        // Deep link (ADR-0022): el host envía path+query; el synthetic
        // stack del router construye parent→top para rutas anidadas.
        handlers["__elur_deeplink"] = (url) => {
            void restoreGate.then(() => app.router.push(
                typeof url === "string" && url ? url : "/"));
        };
        let persistInstalled = false;
        const installPersist = () => {
            if (persistInstalled) return;
            persistInstalled = true;
            // Persistencia reactiva: cada commit de nav empuja
            // {nav,app} al host — la muerte en background pierde como
            // mucho el commit en vuelo.
            effect(() => {
                app.router.stack.value;
                persistSnapshot(host.modules, snapshotState(app.router, services.state));
            });
        };
        const ready = restoreGate.then((snapshot) => {
            const afterRestore = () => {
                installPersist();
                return screenHost.settled();
            };
            if (snapshot) {
                return restoreNavStack(app.router, snapshot.nav).then(() => {
                    if (services.state && snapshot.app !== undefined) {
                        services.state.restore(snapshot.app);
                    }
                    return afterRestore();
                });
            }
            return app.router.push(services.initialUrl ?? "/").then(afterRestore);
        });
        return { host, screenHost, ready, modules: moduleHandles };
    }

    const rec = createReconciler({
        ir: app.document,
        signals: app.signals,
        emit: host.emit,
        handlers,
        keyFns: app.keyFns,
        factories: app.factories,
        nativeList,
        skia,
    });
    liveMetrics = () => rec.metrics();
    // La raíz documental rinde sin parentId (no emite insert-child
    // propio — ese attach lo hace quien la invoca). En modo documento
    // puro (sin router → sin ScreenHost) nadie lo hacía: el root quedaba
    // huérfano en el host (ventana vacía). parentId=0 = sentinel del
    // container del host — mismo contrato que el insert del shell.
    if (rec.rootId >= 0) {
        host.emit({
            op: "insert-child",
            parentId: 0,
            childId: rec.rootId,
            index: 0,
        });
    }
    return {
        host,
        screenHost: null,
        ready: moduleGate,
        modules: moduleHandles,
    };
}
