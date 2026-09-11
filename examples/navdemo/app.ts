// NavDemo — app con router universal: stack, push/pop, params.
// Mismo source en web (history adapter) y Android (shell stack).

import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";

export const routes = defineRoutes([
    {
        path: "/",
        shell: "main",
        component: async () => ({ default: homeScreen }),
    },
    {
        path: "/detail/:id",
        shell: "main",
        parent: "/",
        component: async () => ({ default: detailScreen }),
    },
]);

export const shells = defineShells([
    { id: "main", kind: "stack" },
]);

function homeScreen(ctx: ScreenCtx) {
    const goDetail = () => void ctx.router.push("/detail/42");
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Home</text>
            <button @press=${goDetail}><text>Ir a detalle →</text></button>
        </column>
    `;
}

function detailScreen(ctx: ScreenCtx) {
    const id = String(ctx.params.id ?? "?");
    const count = signal(0);
    const goBack = () => void ctx.router.pop();
    const inc = () => { count.value = (count.value as number) + 1; };
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Detalle ${id}</text>
            <text>Local: ${count}</text>
            <row style=${{ gap: 8 }}>
                <button @press=${goBack}><text>← Back</text></button>
                <button @press=${inc}><text>+1</text></button>
            </row>
        </column>
    `;
}

export function createNavApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells };
}
