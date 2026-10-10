// examples/navtrans — probe ADR-0165: transición declarativa custom
// zoom-push (entrante desde la derecha escalando+fadeando) y
// fade-pop (saliente fundido). Auto: push a 1.2s, pop a 3.5s.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";
import {
    createRouter, defineRoutes, registerTransition,
} from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";

registerTransition("zoom-push", {
    duration: 600,
    easing: "ease-out",
    incoming: { from: { x: "100%", scale: 0.5, opacity: 0.4 }, to: { x: 0, scale: 1, opacity: 1 } },
});

registerTransition("fade-pop", {
    duration: 500,
    easing: "spring",
    incoming: { from: { opacity: 0.2 }, to: { opacity: 1 } },
    outgoing: { from: { x: 0 }, to: { x: "60%" } },
});

export const routes = defineRoutes([
    { path: "/", component: async () => ({ default: homeScreen }) },
    { path: "/b", component: async () => ({ default: bScreen }) },
]);

function homeScreen(ctx: ScreenCtx) {
    const go = () => void ctx.router.push("/b", { transition: { kind: "custom", name: "zoom-push" } });
    return ui`
        <column id="root" style=${{ padding: 24, gap: 12, backgroundColor: "#202a36" }}>
            <text style=${{ color: "#8fd" }}>HOME — pantalla verde oscura</text>
            <button @press=${go} label="Ir a B"><text>push zoom</text></button>
        </column>
    `;
}

function bScreen(ctx: ScreenCtx) {
    const back = () => void ctx.router.pop({ transition: { kind: "custom", name: "fade-pop" } });
    return ui`
        <column id="root" style=${{ padding: 24, gap: 12, backgroundColor: "#4a2a52" }}>
            <text style=${{ color: "#f8d" }}>B — pantalla morada</text>
            <button @press=${back} label="Volver"><text>pop fade</text></button>
        </column>
    `;
}

const router = createRouter({ routes });
const handlers: Record<string, (e?: unknown) => void> = {};
void mountApp({ router, routes, handlers });
setTimeout(() => void router.push("/b", { transition: { kind: "custom", name: "zoom-push" } }), 1200);
setTimeout(() => void router.pop({ transition: { kind: "custom", name: "fade-pop" } }), 3600);
