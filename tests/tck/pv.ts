// tests/tck/pv.ts — TCK de platform-view (ADR-0181): el host crea el
// widget vía la factory declarada por el módulo (ElurPlatformViewSource
// → tck:probe = GtkButton), aplica props del framework por el canal
// update-platform-view-props, enruta eventos del vocabulario propio por
// attach-event → pvEmit (gate de suscriptor) y destruye el widget al
// pop de la shell (delete-node → fuera del árbol AT). La vista
// "missing" no está declarada por el módulo: el host avisa y el nodo
// nunca existe — el harness lo afirma como ausencia en AT-SPI.

import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import type { AppDefinition } from "../../src/app/types";

export const tapStatus = signal("tap:0");
export const actStatus = signal("act:");
export const pvDisabled = signal(false);
let taps = 0;

export function createPvTckApp(): AppDefinition {
    const onTap = () => { tapStatus.value = `tap:${++taps}`; };
    const toggleDisabled = () => { pvDisabled.value = !pvDisabled.value; };

    const home = (ctx: ScreenCtx) =>
        ui`<column style=${{ padding: 40, gap: 24 }}>
            <text style=${{ height: 60 }}>pv-home</text>
            <button style=${{ height: 80 }} @press=${() => { void ctx.router.push("/pv"); }}>
                <text>pv →</text>
            </button>
            <column role="group" label="tck-actions" actions=${["archivar"]}
                @action=${(e: { data: { action: string } }) => {
                actStatus.value = `act:${e.data.action}`;
            }}
                style=${{ width: 40, height: 30 }} />
            <text style=${{ height: 30 }}>${actStatus}</text>
            <column role="group" shell=${"main"}
                style=${{ width: 40, height: 30 }} />
        </column>`;

    const pv = (ctx: ScreenCtx) =>
        ui`<column style=${{ padding: 40, gap: 16 }}>
            <platform-view module="elur.tck" view="probe" @probeTap=${onTap}
                style=${{ width: 280, height: 90 }} />
            <platform-view module="elur.tck" view="probe" disabled=${pvDisabled}
                style=${{ width: 280, height: 60 }} />
            <platform-view module="elur.tck" view="missing"
                style=${{ width: 200, height: 40 }} />
            <text style=${{ height: 50 }}>${tapStatus}</text>
            <button style=${{ height: 80 }} @press=${toggleDisabled}>
                <text>toggle pv</text>
            </button>
            <button style=${{ height: 80 }} @press=${() => { void ctx.router.back(); }}>
                <text>← atrás</text>
            </button>
        </column>`;

    const routes = defineRoutes([
        { path: "/", component: async () => ({ default: home }) },
        { path: "/pv", component: async () => ({ default: pv }) },
    ]);
    const router = createRouter({ routes });
    return { router, routes, handlers: {} };
}
