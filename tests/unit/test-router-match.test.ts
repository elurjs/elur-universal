// Router Universal — Tests del matcher (Capa 1, DOM-free)
import { describe, it, expect } from "vitest";
import { compileRoutes, matchUrl, parseQuery, splitUrl, stringifyQuery } from "../../src/router/match";
import type { RouteRecord } from "../../src/router/types";

const routes: RouteRecord[] = [
    { path: "/" },
    { path: "/items/:id" },
    { path: "/items" },
    { path: "/users/:userId/posts/:postId" },
    { path: "/settings" },
    { path: "*", redirect: "/" },
];

const compiled = compileRoutes(routes);

describe("Matcher — especificidad", () => {
    it("literal gana sobre param", () => {
        const match = matchUrl("/items", compiled);
        expect(match?.path).toBe("/items");
    });

    it("param gana sobre wildcard", () => {
        const match = matchUrl("/items/42", compiled);
        expect(match?.path).toBe("/items/:id");
        expect(match?.params.id).toBe("42");
    });

    it("wildcard captura el resto como string", () => {
        const match = matchUrl("/random/deep/path", compiled);
        expect(match?.path).toBe("*");
        expect(match?.params["*"]).toBe("random/deep/path");
    });
});

describe("Matcher — params", () => {
    it("extrae multiples params", () => {
        const match = matchUrl("/users/123/posts/456", compiled);
        expect(match?.path).toBe("/users/:userId/posts/:postId");
        expect(match?.params.userId).toBe("123");
        expect(match?.params.postId).toBe("456");
    });

    it("decodeURIComponent seguro (%ZZ no rompe)", () => {
        const match = matchUrl("/items/hello%20world", compiled);
        expect(match?.params.id).toBe("hello world");
    });

    it("fallback al raw si % invalido", () => {
        const match = matchUrl("/items/hello%ZZ", compiled);
        expect(match?.params.id).toBe("hello%ZZ");
    });
});

describe("Matcher — query string", () => {
    it("parsea query params", () => {
        const match = matchUrl("/items/42?page=3&sort=asc", compiled);
        expect(match?.params.id).toBe("42");
        expect(match?.query.page).toBe("3");
        expect(match?.query.sort).toBe("asc");
    });

    it("URL sin query → query vacio", () => {
        const match = matchUrl("/items/42", compiled);
        expect(match?.query).toEqual({});
    });
});

describe("Matcher — utilidades", () => {
    it("funciona sin URLSearchParams en el global (F08: QuickJS embebido)", () => {
        const g = globalThis as Record<string, unknown>;
        const saved = g.URLSearchParams;
        delete g.URLSearchParams;
        try {
            expect(parseQuery("a=1&b=hola+mundo&c=%2Fdeep%2Fx")).toEqual({
                a: "1", b: "hola mundo", c: "/deep/x",
            });
            const match = matchUrl("/items/42?page=3&sort=asc", compiled);
            expect(match?.params.id).toBe("42");
            expect(match?.query.page).toBe("3");
        } finally {
            g.URLSearchParams = saved;
        }
    });

    it("stringifyQuery serializa sin URLSearchParams (F08)", () => {
        const g = globalThis as Record<string, unknown>;
        const saved = g.URLSearchParams;
        delete g.URLSearchParams;
        try {
            expect(stringifyQuery({ q: "hola mundo", page: "2" }))
                .toBe("q=hola%20mundo&page=2");
        } finally {
            g.URLSearchParams = saved;
        }
    });

    it("splitUrl separa pathname y query", () => {
        expect(splitUrl("/items/42?page=3")).toEqual({
            pathname: "/items/42",
            query: "page=3",
        });
        expect(splitUrl("/items/42")).toEqual({
            pathname: "/items/42",
            query: "",
        });
    });

    it("parseQuery retorna Record vacio para string vacio", () => {
        expect(parseQuery("")).toEqual({});
        expect(parseQuery("a=1&b=2")).toEqual({ a: "1", b: "2" });
    });

    it("no match retorna undefined", () => {
        // Todas las rutas requieren al menos un segmento o son /
        // '/items' existe pero '/items/42/extra' no (no hay wildcard ahi)
        const noWildcardRoutes: RouteRecord[] = [
            { path: "/" },
            { path: "/items/:id" },
        ];
        const compiledNoWildcard = compileRoutes(noWildcardRoutes);
        const match = matchUrl("/items/42/extra", compiledNoWildcard);
        expect(match).toBeUndefined();
    });
});
