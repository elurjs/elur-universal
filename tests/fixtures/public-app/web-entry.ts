// Entry web del fixture (U16): verifica que el subpath
// `@elurjs/universal/web` resuelve por el exports map y expone el
// composition root + la superficie DOM-bound.
import {
    mountWebApp, hydrateUniversal, createWebHistoryAdapter,
    renderIR, attachSwipeBack,
    type WebAppServices,
} from "@elurjs/universal/web";
import { createApp, services } from "./app";

export async function boot(): Promise<void> {
    const container = document.getElementById("root");
    if (!container) return;
    const extra: WebAppServices = {
        loadData: services.loadData,
    };
    void await mountWebApp(createApp(), container, extra);
    void hydrateUniversal;
    void createWebHistoryAdapter;
    void renderIR;
    void attachSwipeBack;
}
