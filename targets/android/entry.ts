// Entry Android — corre dentro de QuickJS-ng vía elurApp.js.
// App routed → router + ScreenHost (emit→ElurBridge); app simple → reconciler.
// "__elur_back" es el handler reservado que el host nativo invoca para hw back.

import { createReconciler } from "../../src/reconciler/reconciler";
import { createEmbeddedHost } from "../../src/backends/android";
import { createScreenHost, type AppResult } from "../../src/router/screen-host";
import { createApp } from "../../examples/app";

const app: AppResult = createApp();
const handlers: Record<string, (e?: unknown) => void> =
    "handlers" in app ? app.handlers : {};
const host = createEmbeddedHost(handlers);
// ADR-0054: la cap "native-list" la DECLARA el host en versions() —
// nunca se asume por plataforma (un build viejo sin ElurListView cae
// al path JS automáticamente).
const nativeList = host.versions().caps.nativeList;

if ("router" in app) {
    const screenHost = createScreenHost({
        router: app.router,
        routes: app.routes,
        shells: app.shells,
        emit: host.emit,
        handlers,
        nativeList,
    });
    handlers["__elur_back"] = () => { void app.router.back(); };
    // Swipe-back nativo (ADR-0013): ElurShellView detecta el edge-drag y
    // conduce translationX directo en Kotlin; JS solo monta el preview
    // (popPreview → insert-child) y resuelve commit/cancel al soltar.
    handlers["__elur_swipe_begin"] = () => { screenHost.popPreview(); };
    handlers["__elur_swipe_commit"] = () => {
        // Las pantallas ya están colocadas por el gesto — la transición
        // nav-pop sería redundante. Si canPop veta, la previa quedó
        // montada por popPreview: cancelarla para re-detach.
        void app.router.back({ transition: { kind: "none" } }).then((ok) => {
            if (!ok) screenHost.cancelPopPreview();
        });
    };
    handlers["__elur_swipe_cancel"] = () => { screenHost.cancelPopPreview(); };
    // Deep link (ADR-0022): el host envía path+query; el synthetic
    // stack del router construye parent→top para rutas anidadas.
    handlers["__elur_deeplink"] = (url) => {
        void app.router.push(typeof url === "string" && url ? url : "/");
    };
    void app.router.push("/");
} else {
    createReconciler({
        ir: app.document,
        signals: app.signals,
        emit: host.emit,
        handlers,
        keyFns: app.keyFns,
        factories: app.factories,
        nativeList,
    });
}

host.flush();
