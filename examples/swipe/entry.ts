// examples/swipe — probe swipe-back (ADR-0013 §6): router con /b y
// contenido scrollable para verificar que el edge-drag lo intercepta
// el shell y que un drag interior sigue scrolleando. Auto: push /b a
// 1.2s; el gesto lo conduce la prueba (xtest).
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";

export const routes = defineRoutes([
    { path: "/", component: async () => ({ default: homeScreen }) },
    { path: "/b", component: async () => ({ default: bScreen }) },
]);

function homeScreen(ctx: ScreenCtx) {
    const go = () => void ctx.router.push("/b");
    return ui`
        <column id="root" style=${{ padding: 24, gap: 12, backgroundColor: "#202a36" }}>
            <text style=${{ color: "#8fd" }}>HOME</text>
            <button @press=${go} label="Ir a B"><text>push</text></button>
        </column>
    `;
}

function bScreen() {
    return ui`
        <column id="root" style=${{ backgroundColor: "#4a2a52", height: "100%" }}>
            <text style=${{ color: "#f8d", padding: 24 }}>B — pantalla morada</text>
            <column style=${{ flexGrow: 1, overflow: "scroll", gap: 8, padding: 24 }}>
                ${[...Array(40)].map((_, i) => ui`<text style=${{ color: "#eee" }}>fila ${i}</text>`)}
            </column>
        </column>
    `;
}

const router = createRouter({ routes });
const handlers: Record<string, (e?: unknown) => void> = {};
void mountApp({ router, routes, handlers });
setTimeout(() => void router.push("/b"), 1200);
