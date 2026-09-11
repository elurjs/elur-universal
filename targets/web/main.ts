// Entry web — si la app expone router (routed), monta el ScreenHost +
// el history adapter (Contrato A); si no, renderIR directo.

import { renderIR, createWebApplier } from "../../src/backends/web";
import { createWebHistoryAdapter } from "../../src/adapters/web-history";
import { createScreenHost } from "../../src/router/screen-host";
import { createApp } from "../../examples/app";

const app = createApp();
const container = document.getElementById("root")!;

if ("router" in app) {
    const handlers: Record<string, (e?: unknown) => void> = {};
    const applier = createWebApplier(container, handlers);
    createScreenHost({
        router: app.router,
        routes: app.routes,
        shells: app.shells,
        emit: applier.emit,
        handlers,
    });
    app.router.connect(createWebHistoryAdapter());
    void app.router.push(location.pathname);
} else {
    renderIR({
        container,
        ir: app.document,
        signals: app.signals,
        handlers: app.handlers,
    });
}
