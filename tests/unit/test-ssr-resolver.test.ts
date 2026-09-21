// SSR resolver + kit bridge — tests
import { describe, it, expect, beforeEach } from "vitest";
import { resolveSSR, sanitizeRedirectUrl, serializeNavPayload, parseNavPayload } from "../../src/adapters/ssr-resolver";
import type { SSRNavPayload } from "../../src/adapters/ssr-resolver";
import { kitRoutesToUniversal } from "../../src/adapters/kit-bridge";
import { renderUniversalBody } from "../../src/ssr/render-page";
import { ui } from "../../src/ir/ui";
import { resetEntryCounter } from "../../src/router";
import { NAV_STATE_VERSION } from "../../src/router/types";
import type { RouteRecord, ShellDef } from "../../src/router/types";
import type { PageRoute } from "../../src/adapters/kit-types";

beforeEach(() => {
    resetEntryCounter();
});

const routes: RouteRecord[] = [
    { path: "/", shell: "main-tabs" },
    { path: "/items/:id", parent: "/" },
    { path: "/login" },
    { path: "*", redirect: "/" },
];

const shells: ShellDef[] = [
    {
        id: "main-tabs",
        kind: "tabs",
        tabs: [{ id: "home", label: "Inicio" }],
    },
];

describe("SSR resolver", () => {
    it("resuelve una ruta valida y retorna payload", async () => {
        const result = await resolveSSR("/items/42", routes, shells);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;

        expect(result.nav.current?.path).toBe("/items/:id");
        expect(result.nav.current?.params.id).toBe("42");
        // Stack sintetico: [/, /items/42]
        expect(result.nav.stack.length).toBe(2);
        expect(result.nav.stack[0].path).toBe("/");
        expect(result.nav.stack[1].path).toBe("/items/:id");
    });

    it("retorna not-found para ruta sin match", async () => {
        const noWildcard: RouteRecord[] = [
            { path: "/" },
            { path: "/items/:id" },
        ];
        const result = await resolveSSR("/nonexistent", noWildcard);
        expect(result.kind).toBe("not-found");
    });

    it("redirect declarativo retorna 302", async () => {
        const result = await resolveSSR("/nonexistent", routes, shells);
        expect(result.kind).toBe("redirect");
        if (result.kind !== "redirect") return;
        expect(result.status).toBe(302);
        expect(result.url).toBe("/");
    });

    it("guard con redirect retorna 302", async () => {
        const routesWithGuard: RouteRecord[] = [
            { path: "/", shell: "main-tabs" },
            {
                path: "/admin",
                beforeEnter: () => ({ redirect: "/login" }),
            },
            { path: "/login" },
        ];

        const result = await resolveSSR("/admin", routesWithGuard, shells);
        // En SSR, un guard redirect → 302 real (no flash de pantalla)
        expect(result.kind).toBe("redirect");
        if (result.kind !== "redirect") return;
        expect(result.status).toBe(302);
        expect(result.url).toBe("/login");
    });

    it("payload incluye activeShell", async () => {
        const result = await resolveSSR("/", routes, shells);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.nav.activeShell).toBe("main-tabs");
    });

    it("guard asíncrono lento resuelve la ruta — no cae a not-found (F11)", async () => {
        const guarded: RouteRecord[] = [
            {
                path: "/slow",
                beforeEnter: async () => {
                    // Guard real: resuelve varios ms DESPUÉS del primer
                    // macrotask — el resolver viejo solo esperaba
                    // setTimeout(0) y leía current=null → not-found falso.
                    await new Promise((r) => setTimeout(r, 30));
                    return true;
                },
            },
        ];
        const result = await resolveSSR("/slow", guarded);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.nav.current?.path).toBe("/slow");
    });

    it("requests concurrentes aíslan los ids de entry (F11)", async () => {
        // Contador global + resetEntryCounter por request: la request
        // lenta commitea DESPUÉS de que la rápida reinició el contador →
        // sus entries parten de entry-3 y ya no coinciden con los que el
        // cliente regenera al hidratar (ADR-0019 exige entry-1..N).
        const slow: RouteRecord[] = [
            { path: "/" },
            {
                path: "/items/:id",
                parent: "/",
                beforeEnter: async () => {
                    await new Promise((r) => setTimeout(r, 15));
                    return true;
                },
            },
        ];
        const fast: RouteRecord[] = [
            { path: "/" },
            { path: "/items/:id", parent: "/" },
        ];

        const [a, b] = await Promise.all([
            resolveSSR("/items/1", slow),
            resolveSSR("/items/2", fast),
        ]);

        for (const r of [a, b]) {
            expect(r.kind).toBe("ok");
            if (r.kind === "ok") {
                expect(r.nav.stack.map((e) => e.id)).toEqual(["entry-1", "entry-2"]);
            }
        }
    });

    it("factory universal se invoca una sola vez por render (F11)", async () => {
        let factoryCalls = 0;
        const counted: RouteRecord[] = [
            {
                path: "/feed",
                component: async () => ({
                    default: () => {
                        factoryCalls++;
                        return ui`<text>feed</text>`;
                    },
                }),
                meta: { dataPath: "/fake/page.data.ts" },
            },
        ];

        const r = await renderUniversalBody({
            url: "/feed",
            routes: counted,
            importer: async () => ({ load: async () => ({ items: [] }) }),
        });

        expect(r.kind).toBe("ok");
        // Antes: probe sin data + re-run con data = 2 invocaciones.
        expect(factoryCalls).toBe(1);
    });
});

describe("SSR payload serialization", () => {
    it("serializa y parsea correctamente", async () => {
        const result = await resolveSSR("/items/42", routes, shells);
        if (result.kind !== "ok") return;

        const html = serializeNavPayload(result.nav);
        expect(html).toContain('id="elur-nav-state"');

        const parsed = parseNavPayload(html);
        expect(parsed?.current?.path).toBe("/items/:id");
        expect(parsed?.current?.params.id).toBe("42");
        expect(parsed?.stack.length).toBe(2);
    });

    it("parseNavPayload retorna null si no hay payload", () => {
        expect(parseNavPayload("<html>no payload</html>")).toBeNull();
    });

    it("sanitizeRedirectUrl: corpus hostil rechazado, destinos legítimos pasan", () => {
        const hostile = [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "java\tscript:alert(1)",
            " java\nscript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
            "blob:https://x/id",
            "http://ok.com/\r\nSet-Cookie: x=y",
        ];
        for (const u of hostile) {
            expect(sanitizeRedirectUrl(u), u).toBeNull();
        }
        const ok = [
            "/items/42",
            "/",
            "https://externo.es/path?q=1",
            "http://externo.es",
            "//cdn.ejemplo.com/ruta",
            "relative/path",
            "?solo=query",
        ];
        for (const u of ok) {
            expect(sanitizeRedirectUrl(u), u).toBe(u);
        }
    });

    it("escapa </script> dentro del payload (F10: sin breakout ni perdida de datos)", () => {
        const evil = "</script><script>alert(1)</script>";
        const payload: SSRNavPayload = {
            v: NAV_STATE_VERSION,
            stack: [{ id: "e1", path: "/x", url: `/x?a=${evil}` }],
            current: { path: "/x", url: `/x?a=${evil}`, params: {}, query: { a: evil } },
            activeShell: null,
            activeTab: null,
        };
        const html = serializeNavPayload(payload);
        const inner = html
            .replace(/^.*?id="elur-nav-state">/s, "")
            .replace(/<\/script>$/, "");
        expect(inner).not.toContain("</script>");
        expect(inner).not.toContain("<script");
        expect(parseNavPayload(html)).toEqual(payload);
    });
});

describe("Kit bridge — kitRoutesToUniversal", () => {
    it("convierte paths de Kit a universal", () => {
        const kitPages: PageRoute[] = [
            { path: "/", pagePath: "/app/page.ts", layouts: [], params: [] },
            { path: "/items/:id", pagePath: "/app/items/[id]/page.ts", layouts: [], params: ["id"] },
            { path: "/blog/:slug*", pagePath: "/app/blog/[...slug]/page.ts", layouts: [], params: ["slug"] },
        ];

        const universal = kitRoutesToUniversal(kitPages);

        expect(universal[0].path).toBe("/");
        expect(universal[1].path).toBe("/items/:id");
        // ':slug*' se preserva (compatibilidad con sintaxis de elur-kit)
        expect(universal[2].path).toBe("/blog/:slug*");
    });

    it("preserva meta de loader y layouts", () => {
        const kitPages: PageRoute[] = [
            {
                path: "/items/:id",
                pagePath: "/app/items/[id]/page.ts",
                dataPath: "/app/items/[id]/page.data.ts",
                layouts: ["/app/layout.ts"],
                params: ["id"],
            },
        ];

        const universal = kitRoutesToUniversal(kitPages);
        expect(universal[0].meta?.hasLoader).toBe(true);
        expect(universal[0].meta?.layouts).toEqual(["/app/layout.ts"]);
    });
});
