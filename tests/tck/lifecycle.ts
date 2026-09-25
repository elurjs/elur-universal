// tests/tck/lifecycle.ts — app del carril U21 (ADR-0075): routed mínima
// para verificar on-device el protocolo de back (edge-drag reversible +
// callback del sistema) y la restauración tras muerte de proceso.
//
// Contrato de estado declarado: services.state.save() devuelve
// {origin:"saved-session"} — tras force-stop + relaunch, restore() lo
// vuelca a la señal restoredTag y el detalle muestra
// "estado:saved-session". En boot fresco nunca corre restore →
// "estado:none". Así el dump distingue restauración real de re-render.

import { computed, signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import type { AppDefinition } from "../../src/app/types";

export const restoredTag = signal("none");
const estadoText = computed(() => `estado:${restoredTag.value}`);

export function createLifecycleApp(): AppDefinition {
    const home = (ctx: ScreenCtx) =>
        ui`<column style=${{ padding: 40, gap: 24 }}>
            <text style=${{ height: 80 }}>lifecycle-home</text>
            <button style=${{ height: 120 }} @press=${() => { void ctx.router.push("/detail"); }}>
                <text>detalle →</text>
            </button>
        </column>`;

    const detail = (ctx: ScreenCtx) =>
        ui`<column style=${{ padding: 40, gap: 24 }}>
            <text style=${{ height: 80 }}>lifecycle-detail</text>
            <text style=${{ height: 60 }}>${estadoText}</text>
            <button style=${{ height: 120 }} @press=${() => { void ctx.router.back(); }}>
                <text>← atrás</text>
            </button>
        </column>`;

    const routes = defineRoutes([
        { path: "/", component: async () => ({ default: home }) },
        { path: "/detail", component: async () => ({ default: detail }) },
    ]);
    const router = createRouter({ routes });
    return { router, routes, handlers: {} };
}
