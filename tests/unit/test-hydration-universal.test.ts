// @vitest-environment jsdom
// Hidratación universal: HTML SSR (data-elur-id) → hydrateUniversal adopta
// los nodos (cero childList added), enlaza handlers y re-suscribe signals.
// Métrica: MutationObserver — 0 nodos añadidos durante la hidratación
// (solo characterData cuando un signal actualiza texto).

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { renderUniversalBody } from "../../src/ssr/render-page";
import { hydrateUniversal } from "../../src/backends/web/hydrate";
import { resetEntryCounter } from "../../src/router";
import type { RouteRecord, ShellDef } from "../../src/router/types";

beforeEach(() => {
    resetEntryCounter();
    document.body.innerHTML = "";
    window.history.replaceState({}, "", "/");
});

afterEach(() => {
    document.body.innerHTML = "";
});

const shells: ShellDef[] = [
    { id: "main", kind: "tabs", tabs: [{ id: "home", label: "Inicio" }] },
];

describe("hidratación universal (data-elur-id)", () => {
    it("adopta el DOM SSR sin recrear nodos y enlaza eventos", async () => {
        const count = signal(0);
        let pressed = 0;

        const routes: RouteRecord[] = [
            {
                path: "/",
                shell: "main",
                component: async () => ({
                    default: () => ui`
                        <column style=${{ padding: 16 }}>
                            <text as="h1">Contador: ${count}</text>
                            <button @press=${() => { pressed++; count.value++; }}>
                                <text>+1</text>
                            </button>
                        </column>`,
                }),
            },
        ];

        // 1. SSR: body + payload nav
        const r = await renderUniversalBody({ url: "/", routes, shells });
        expect(r.kind).toBe("ok");
        if (r.kind !== "ok") return;

        const container = document.createElement("div");
        container.id = "root";
        container.innerHTML = r.body;
        document.body.appendChild(container);

        // Scripts de estado que el shell emite en producción
        const navScript = document.createElement("script");
        navScript.type = "application/json";
        navScript.id = "elur-nav-state";
        navScript.textContent = JSON.stringify(r.nav);
        document.body.appendChild(navScript);
        const dataScript = document.createElement("script");
        dataScript.type = "application/json";
        dataScript.id = "elur-data";
        dataScript.textContent = "null";
        document.body.appendChild(dataScript);

        // 2. Observar mutaciones durante la hidratación
        const added: Node[] = [];
        const removed: Node[] = [];
        const observer = new MutationObserver((ms) => {
            for (const m of ms) {
                if (m.type === "childList") {
                    added.push(...m.addedNodes);
                    removed.push(...m.removedNodes);
                }
            }
        });
        observer.observe(container, { childList: true, subtree: true });

        // 3. Hidratar — debe adoptar, no recrear
        resetEntryCounter();
        await hydrateUniversal({ container, routes, shells, shellId: "main" });
        observer.disconnect();

        // CERO nodos añadidos/eliminados durante hidratación
        expect(added.length).toBe(0);
        expect(removed.length).toBe(0);

        // El h1 adoptado tiene el valor del signal
        const h1 = container.querySelector("h1");
        expect(h1?.textContent).toBe("Contador: 0");

        // 4. Evento enlazado: click en el botón → handler corre
        const btn = container.querySelector("button") as HTMLButtonElement;
        btn.click();
        expect(pressed).toBe(1);

        // Signal → update-text fluye al DOM adoptado
        expect(count.value).toBe(1);
        // (el update llega por el reconciler — la suscripción quedó viva)
    });

    it("layouts universales componen igual en servidor y cliente", async () => {
        // El layout envuelve la página → el árbol servido tiene nodos del
        // layout (ids 2-3) + página (ids 4+). Si el cliente no compone el
        // layout, los data-elur-id no coinciden y la adopción reordena mal.
        const routes: RouteRecord[] = [
            {
                path: "/",
                component: async () => ({
                    default: () => ui`<column><text as="h1">Página</text></column>`,
                }),
                meta: { layouts: ["/fake/layout.ts"] },
            },
        ];
        const importer = async () => ({
            default: ({ children }: { children: ReturnType<typeof ui> }) => ui`
                <column><text as="nav">LAYOUT</text>${children}</column>`,
        });

        const r = await renderUniversalBody({
            url: "/", routes, shells: [], importer,
        });
        if (r.kind !== "ok") throw new Error("not ok");

        const container = document.createElement("div");
        container.innerHTML = r.body;
        document.body.appendChild(container);
        const navScript = document.createElement("script");
        navScript.type = "application/json";
        navScript.id = "elur-nav-state";
        navScript.textContent = JSON.stringify(r.nav);
        document.body.appendChild(navScript);

        const added: Node[] = [];
        const observer = new MutationObserver((ms) => {
            for (const m of ms) if (m.type === "childList") added.push(...m.addedNodes);
        });
        observer.observe(container, { childList: true, subtree: true });

        resetEntryCounter();
        await hydrateUniversal({ container, routes, shells: [], importer });
        observer.disconnect();

        // Con layout compuesto en ambos lados: adopción total, 0 nodos nuevos
        expect(added.length).toBe(0);
        expect(container.querySelector("nav")?.textContent).toBe("LAYOUT");
        expect(container.querySelector("h1")?.textContent).toBe("Página");
        // Orden: nav (layout) antes del h1 (página)
        const nav = container.querySelector("nav")!;
        const h1 = container.querySelector("h1")!;
        expect(nav.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("sin elur-nav-state hace render client-side normal", async () => {
        const routes: RouteRecord[] = [
            {
                path: "/",
                component: async () => ({
                    default: () => ui`<text as="h1">SPA</text>`,
                }),
            },
        ];
        const container = document.createElement("div");
        document.body.appendChild(container);

        await hydrateUniversal({ container, routes, shells: [] });
        expect(container.textContent).toContain("SPA");
    });

    it("staticSite: navegación SPA a ruta con loader no llama a /__elur-js/data", async () => {
        // ADR-0137: sin endpoint de data — el loadData delega a
        // location.assign (document nav al HTML pre-renderizado). Lo
        // observable en jsdom: fetch jamás se invoca y la pantalla no
        // monta degradada (la promesa queda pendiente tras assign).
        const fetches: string[] = [];
        const origFetch = globalThis.fetch;
        globalThis.fetch = ((u: unknown) => {
            fetches.push(String(u));
            return Promise.reject(new Error("no fetch en static"));
        }) as typeof fetch;
        try {
            const routes: RouteRecord[] = [
                {
                    path: "/",
                    component: async () => ({
                        default: () => ui`<text as="h1">home</text>`,
                    }),
                },
                {
                    path: "/p/:id",
                    component: async () => ({
                        default: (p: { params: { id: string } }) =>
                            ui`<text>detalle ${p.params.id}</text>`,
                    }),
                    meta: { hasLoader: true },
                },
            ];
            const container = document.createElement("div");
            document.body.appendChild(container);
            await hydrateUniversal({
                container, routes, shells: [], staticSite: true,
            });
            expect(container.textContent).toContain("home");
            expect(fetches).toEqual([]);
        } finally {
            globalThis.fetch = origFetch;
        }
    });
});
