// NavDemo — app con router universal: tabs + stack, params, hw back.
// Mismo source en web (history adapter) y Android (shell nativo).

import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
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

const CHIP_ENTER = {
    keyframes: [{ opacity: 0, scaleX: 0.6, scaleY: 0.6 }, { opacity: 1, scaleX: 1, scaleY: 1 }],
    duration: 200,
    easing: "ease-out",
};
const CHIP_EXIT = {
    keyframes: [{ opacity: 1, scaleX: 1, scaleY: 1 }, { opacity: 0, scaleX: 0.5, scaleY: 0.5 }],
    duration: 350,
    easing: "ease-in",
};

function detailScreen(ctx: ScreenCtx) {
    const id = String(ctx.params.id ?? "?");
    const goBack = () => void ctx.router.pop();
    // ADR-0023: quitar un chip emite delete-node → el host corre el
    // spec animate-exit antes de remover la vista (deferred remove).
    const chips = signal<number[]>([1]);
    let next = 2;
    const addChip = () => { chips.value = [...chips.value, next++]; };
    const dropChip = () => { chips.value = chips.value.slice(0, -1); };
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Detalle ${id}</text>
            ${repeat({
        items: chips,
        key: (n) => String(n),
        render: (n) => ui`
            <row animate=${CHIP_ENTER} animate-exit=${CHIP_EXIT}
                 style=${{ padding: 8, marginBottom: 6, backgroundColor: 0xffe3f2fd }}>
                <text>Chip ${n}</text>
            </row>`,
    })}
            <row style=${{ gap: 8 }}>
                <button @press=${addChip} label="Añadir chip"><text>+ Chip</text></button>
                <button @press=${dropChip} label="Quitar chip"><text>− Chip</text></button>
                <button @press=${goBack} label="Volver"><text>← Back</text></button>
            </row>
        </column>
    `;
}

export function createNavApp() {
    const router = createRouter({ routes, shells });
    const handlers: Record<string, (e?: unknown) => void> = {};
    return { router, routes, shells, handlers };
}
