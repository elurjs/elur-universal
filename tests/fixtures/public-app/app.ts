// Fixture consumidora (U16, ADR-0070): solo puede tocar la superficie
// pública `@elurjs/universal` (resuelta por el exports map). Si una API
// que la app necesita no está exportada, typecheck rompe aquí — no en
// el entry de un target.
import {
    ui, repeat, defineApp, defineRoutes, defineShells, createRouter,
    signal, effect,
    type AppDefinition, type ScreenCtx, type HostServices,
} from "@elurjs/universal";

export function createApp(): AppDefinition {
    const count = signal(0);
    const items = signal<string[]>(["a", "b"]);
    effect(() => { void count.value; });

    const routes = defineRoutes([
        {
            path: "/", component: async () => ({
                default: (ctx: ScreenCtx) => ui`
                <column>
                    <text>count=${count}</text>
                    <list>${repeat({
                    items,
                    key: (i: string) => i,
                    render: (i: string) => ui`<text>${i}</text>`,
                })}</list>
                    <button @press=${() => void ctx.router.push("/about")}>
                        <text>go</text></button>
                </column>`,
            })
        },
        {
            path: "/about", component: async () => ({
                default: () => ui`<text>about</text>`
            })
        },
    ]);
    const shells = defineShells([{ id: "main", kind: "stack" }]);
    return defineApp({
        router: createRouter({ routes, shells }),
        routes,
        shells,
        handlers: {},
    });
}

export const services: HostServices = {
    loadData: async () => ({}),
};
