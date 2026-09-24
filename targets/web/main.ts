// Entry web — si la app expone router (routed), monta el ScreenHost +
// el history adapter (Contrato A); si no, renderIR directo.

import { renderIR, createWebApplier, attachSwipeBack } from "../../src/backends/web";
import { createWebHistoryAdapter } from "../../src/adapters/web-history";
import { createScreenHost, type AppResult } from "../../src/router/screen-host";
import { createApp } from "../../examples/app";

const app: AppResult = createApp();
const container = document.getElementById("root")!;
// Registry compartido: los handlers de nivel app (feedRow, etc.) viven
// en app.handlers — un registry nuevo aquí los descartaría y los taps
// no despacharían (U04). Mismo patrón que targets/android/entry.ts.
const handlers: Record<string, (e?: unknown) => void> =
    "handlers" in app ? app.handlers : {};

if ("router" in app) {
    const applier = createWebApplier(container, handlers);
    const host = createScreenHost({
        router: app.router,
        routes: app.routes,
        shells: app.shells,
        emit: applier.emit,
        handlers,
        // SPA sin SSR: rutas con page.data.ts fetchean su loader por
        // entry (R3.6) — el endpoint lo sirve createUniversalSsrHandler.
        loadData: async ({ url }) => {
            const res = await fetch(
                `/__elur-js/data?url=${encodeURIComponent(url)}`);
            if (!res.ok) return undefined;
            return ((await res.json()) as { data?: unknown }).data;
        },
    });
    app.router.connect(createWebHistoryAdapter());
    void app.router.push(location.pathname).then(() => {
        // Swipe-back (ADR-0013): el shell existe tras el primer render.
        const shellEl = container.querySelector<HTMLElement>("[data-elur-type='shell']");
        if (shellEl) {
            attachSwipeBack(shellEl, {
                begin: () => host.popPreview(),
                commit: () => { void app.router.back({ transition: { kind: "none" } }); },
                cancel: () => host.cancelPopPreview(),
            }, applier.elementMap);
        }
    });
} else {
    renderIR({
        container,
        ir: app.document,
        signals: app.signals,
        handlers,
        keyFns: app.keyFns,
        factories: app.factories,
    });
}
