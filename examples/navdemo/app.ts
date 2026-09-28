// NavDemo — app con router universal: tabs + stack, params, hw back.
// Mismo source en web (history adapter) y Android (shell nativo).

import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";

export const routes = defineRoutes([
    { path: "/", redirect: "/inbox" },
    { path: "/inbox", shell: "main", component: async () => ({ default: inboxScreen }) },
    { path: "/sent", shell: "main", component: async () => ({ default: sentScreen }) },
    {
        path: "/detail/:id",
        shell: "main",
        parent: "/",
        component: async () => ({ default: detailScreen }),
    },
]);

export const shells = defineShells([
    {
        id: "main",
        kind: "tabs",
        tabs: [
            { id: "inbox", label: "Inbox", icon: "inbox" },
            { id: "sent", label: "Enviados", icon: "sent" },
        ],
    },
]);

function counterBlock(label: string) {
    const n = signal(0);
    const inc = () => { n.value = (n.value as number) + 1; };
    return { n, inc, label };
}

function inboxScreen(ctx: ScreenCtx) {
    const { n, inc } = counterBlock("Inbox");
    const goDetail = () => void ctx.router.push("/detail/42");
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Inbox</text>
            <text>Mensajes leídos: ${n}</text>
            <row style=${{ gap: 8 }}>
                <button @press=${inc} label="Sumar mensaje"><text>+1</text></button>
                <button @press=${goDetail} label="Abrir detalle"><text>Detalle →</text></button>
            </row>
        </column>
    `;
}

function sentScreen(ctx: ScreenCtx) {
    const { n, inc } = counterBlock("Enviados");
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Enviados</text>
            <text>Enviados hoy: ${n}</text>
            <button @press=${inc}><text>+1</text></button>
        </column>
    `;
}

function detailScreen(ctx: ScreenCtx) {
    const id = String(ctx.params.id ?? "?");
    const goBack = () => void ctx.router.pop();
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Detalle ${id}</text>
            <button @press=${goBack} label="Volver"><text>← Back</text></button>
        </column>
    `;
}

export function createNavApp() {
    const router = createRouter({ routes, shells });
    const handlers: Record<string, (e?: unknown) => void> = {};
    return { router, routes, shells, handlers };
}
