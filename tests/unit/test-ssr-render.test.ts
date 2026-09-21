// SSR render universal — ui`` → IR → reconciler → ops → HTML semántico.
// Verifica el invariante de adopción: data-elur-id deterministas y la
// misma secuencia de ops que el screen-host cliente (ADR-0019).

import { describe, it, expect, beforeEach } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { renderUniversalBody } from "../../src/ssr/render-page";
import { resetEntryCounter } from "../../src/router";
import type { RouteRecord, ShellDef } from "../../src/router/types";

beforeEach(() => {
    resetEntryCounter();
});

const shells: ShellDef[] = [
    { id: "main", kind: "tabs", tabs: [{ id: "home", label: "Inicio" }, { id: "done", label: "Hechas" }] },
];

function routes(): RouteRecord[] {
    return [
        {
            path: "/",
            shell: "main",
            component: async () => ({
                default: () => ui`
                    <column style=${{ gap: 8, padding: 16 }}>
                        <text as="h1">Tareas</text>
                        <button @press=${() => { }}><text>Añadir</text></button>
                    </column>`,
            }),
        },
        {
            path: "/items/:id",
            parent: "/",
            component: async () => ({
                default: ({ params }: { params: Record<string, string> }) => ui`
                    <column><text>${signal(`detalle ${params.id}`)}</text></column>`,
            }),
        },
    ];
}

describe("SSR universal render", () => {
    it("serializa la página top con tags semánticos y data-elur-id", async () => {
        const r = await renderUniversalBody({ url: "/", routes: routes(), shells });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;

        // Shell + contenido: el body incluye el shell con tabbar nav
        expect(r.body).toContain('data-elur-type="shell"');
        expect(r.body).toContain('data-elur-tabbar');
        expect(r.body).toContain('data-elur-tab="home"');
        expect(r.body).toContain('data-elur-tab="done"');
        // text as="h1" → tag semántico
        expect(r.body).toContain("<h1");
        expect(r.body).toContain("Tareas");
        // button → <button> con marcador de evento
        expect(r.body).toContain("<button");
        expect(r.body).toContain("data-elur-on-press");
        // data-elur-id presente y determinista
        expect(r.body).toMatch(/data-elur-id="\d+"/);
        // estilos → CSS inline kebab-case
        expect(r.body).toContain("flex-direction:column");
        expect(r.body).toContain("gap:8px");
    });

    it("resuelve rutas dinámicas y emite el stack sintético", async () => {
        const r = await renderUniversalBody({ url: "/items/42", routes: routes(), shells });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;

        expect(r.nav.stack.length).toBe(2);
        expect(r.nav.stack[1].path).toBe("/items/:id");
        expect(r.nav.current?.params.id).toBe("42");
        expect(r.body).toContain("detalle 42");
    });

    it("data del loader llega al factory (page.data.ts)", async () => {
        const withLoader: RouteRecord[] = [
            {
                path: "/",
                component: async () => ({
                    default: ({ data }: { data?: { title?: string } }) => ui`
                        <text as="h1">${signal(data?.title ?? "?")}</text>`,
                }),
                meta: { dataPath: "/fake/page.data.ts" },
            },
        ];
        const r = await renderUniversalBody({
            url: "/", routes: withLoader, shells: [],
            importer: async () => ({ load: async () => ({ title: "Hola SSR" }) }),
        });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;
        expect(r.body).toContain("Hola SSR");
        expect((r.data as { title: string }).title).toBe("Hola SSR");
    });

    it("layout universal compone via children: UIResult", async () => {
        const withLayout: RouteRecord[] = [
            {
                path: "/",
                component: async () => ({
                    default: () => ui`<text as="h1">Contenido</text>`,
                }),
                meta: { layouts: ["/fake/layout.ts"] },
            },
        ];
        const r = await renderUniversalBody({
            url: "/", routes: withLayout, shells: [],
            importer: async () => ({
                default: ({ children }: { children: ReturnType<typeof ui> }) => ui`
                    <column style=${{ padding: 32 }}>
                        <text as="nav">NAV</text>
                        ${children}
                    </column>`,
            }),
        });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;
        // El layout envuelve el contenido de la página
        expect(r.body).toContain("<nav");
        expect(r.body).toContain("NAV");
        expect(r.body).toContain("<h1");
        expect(r.body).toContain("Contenido");
        expect(r.body).toContain("padding:32px");
    });

    it("lista keyed (repeat) serializa items iniciales", async () => {
        const items = signal([{ id: 1, t: "uno" }, { id: 2, t: "dos" }]);
        const withList: RouteRecord[] = [
            {
                path: "/",
                component: async () => ({
                    default: () => ui`
                        <scroll-view>${repeat({
                        items, key: (i) => String((i as { id: number }).id),
                        render: (i) => ui`<row><text>${(i as { t: string }).t}</text></row>`,
                    })}</scroll-view>`,
                }),
            },
        ];
        const r = await renderUniversalBody({ url: "/", routes: withList, shells: [] });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;
        expect(r.body).toContain("data-elur-scroll");
        expect(r.body).toContain("uno");
        expect(r.body).toContain("dos");
        // cada item es un vnode propio con data-elur-id
        expect(r.body.match(/data-elur-type="row"/g)?.length).toBe(2);
    });

    it("request abortada → not-found sin invocar la factory (R3.6)", async () => {
        let called = 0;
        const abortRoutes: RouteRecord[] = [{
            path: "/",
            shell: "main",
            component: async () => ({
                default: () => { called++; return ui`<column />`; },
            }),
        }];
        const res = await renderUniversalBody({
            url: "/", routes: abortRoutes, shells,
            request: { signal: { aborted: true } },
        });
        expect(res.kind).toBe("not-found");
        expect(called).toBe(0);
    });

    it("factory que lanza no contamina la siguiente request (R3.6 try/finally)", async () => {
        const boomRoutes: RouteRecord[] = [{
            path: "/boom", shell: "main",
            component: async () => ({
                default: () => { throw new Error("boom"); },
            }),
        }];
        await expect(renderUniversalBody({
            url: "/boom", routes: boomRoutes, shells,
        })).rejects.toThrow("boom");
        // La request siguiente renderiza limpio — el router de la
        // request fallida quedó dispuesto en el finally.
        const res = await renderUniversalBody({
            url: "/", routes: routes(), shells,
        });
        expect(res.kind).toBe("ok");
    });

    it("redirect → 302 y not-found sin match", async () => {
        const guarded: RouteRecord[] = [
            { path: "/", component: async () => ({ default: () => ui`<text>x</text>` }) },
            { path: "/private", beforeEnter: () => ({ redirect: "/" }) },
        ];
        const r = await renderUniversalBody({ url: "/private", routes: guarded, shells: [] });
        expect(r.kind).toBe("redirect");

        const nf = await renderUniversalBody({ url: "/nada", routes: guarded, shells: [] });
        expect(nf.kind).toBe("not-found");
    });
});
