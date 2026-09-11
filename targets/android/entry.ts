// Entry Android — corre dentro de QuickJS-ng vía elurApp.js.
// App routed → router + ScreenHost (emit→ElurBridge); app simple → reconciler.
// "__elur_back" es el handler reservado que el host nativo invoca para hw back.

import { createReconciler } from "../../src/reconciler/reconciler";
import { createEmbeddedHost } from "../../src/backends/android";
import { createScreenHost } from "../../src/router/screen-host";
import { createApp } from "../../examples/app";

const app = createApp();
const handlers: Record<string, (e?: unknown) => void> =
    "handlers" in app ? app.handlers : {};
const host = createEmbeddedHost(handlers);

if ("router" in app) {
    createScreenHost({
        router: app.router,
        routes: app.routes,
        shells: app.shells,
        emit: host.emit,
        handlers,
    });
    handlers["__elur_back"] = () => { void app.router.back(); };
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
    });
}

host.flush();
