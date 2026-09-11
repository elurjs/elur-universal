// Integracion real con elur-kit: scanRoutes + matchRoute de kit vs router universal.
// Crea un app dir temporal con paginas reales, las escanea con el scanner de kit,
// convierte a tabla universal, y verifica que ambos matchers producen los mismos
// resultados para las mismas URLs.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// Importar directamente desde los archivos fuente de elur-kit (no del paquete dist)
// para evitar problemas de resolucion de dependencias nativas (sharp) en vitest.
import { scanRoutes } from "@elurjs/kit";
import { matchRoute } from "@elurjs/kit";
import { kitRoutesToUniversal } from "../../src/adapters/kit-bridge";
import { compileRoutes, matchUrl } from "../../src/router/match";
import { resolveSSR } from "../../src/adapters/ssr-resolver";
import { resetEntryCounter } from "../../src/router";
import type { PageRoute } from "@elurjs/kit";

let appDir: string;

beforeAll(() => {
    appDir = mkdtempSync(join(tmpdir(), "elur-kit-test-"));

    // Crear estructura de paginas real (sintaxis de elur-kit)
    // /
    // /items
    // /items/[id]  → /items/:id
    // /blog/[...slug]  → /blog/:slug*
    // /about
    // /docs/[[...path]]  → /docs/:path* (optional catch-all)

    mkdirSync(join(appDir, "items"), { recursive: true });
    mkdirSync(join(appDir, "items", "[id]"), { recursive: true });
    mkdirSync(join(appDir, "blog"), { recursive: true });
    mkdirSync(join(appDir, "blog", "[...slug]"), { recursive: true });
    mkdirSync(join(appDir, "docs"), { recursive: true });
    mkdirSync(join(appDir, "docs", "[[...path]]"), { recursive: true });

    writeFileSync(join(appDir, "page.ts"), "export default () => 'Home'");
    writeFileSync(join(appDir, "items", "page.ts"), "export default () => 'Items'");
    writeFileSync(join(appDir, "items", "[id]", "page.ts"), "export default () => 'Item'");
    mkdirSync(join(appDir, "about"), { recursive: true });
    writeFileSync(join(appDir, "about", "page.ts"), "export default () => 'About'");
    writeFileSync(join(appDir, "blog", "[...slug]", "page.ts"), "export default () => 'Blog'");
    writeFileSync(join(appDir, "docs", "[[...path]]", "page.ts"), "export default () => 'Docs'");
});

afterAll(() => {
    rmSync(appDir, { recursive: true, force: true });
});

describe("Integracion real con elur-kit", () => {
    let scanned: { pages: PageRoute[]; api: any[] };
    let universalRoutes: ReturnType<typeof kitRoutesToUniversal>;
    let compiled: ReturnType<typeof compileRoutes>;

    beforeAll(async () => {
        scanned = await scanRoutes(appDir);
        universalRoutes = kitRoutesToUniversal(scanned.pages);
        compiled = compileRoutes(universalRoutes);
    });

    it("scanRoutes encuentra las paginas esperadas", () => {
        const paths = scanned.pages.map((p) => p.path).sort();
        expect(paths).toContain("/");
        expect(paths).toContain("/items");
        expect(paths).toContain("/items/:id");
        expect(paths).toContain("/blog/:slug*");
        expect(paths).toContain("/docs/:path*");
        expect(paths).toContain("/about");
    });

    it("kit-bridge preserva la sintaxis :slug* de kit", () => {
        const blogRoute = universalRoutes.find((r) => r.path === "/blog/:slug*");
        expect(blogRoute).toBeDefined();
        expect(blogRoute?.path).toBe("/blog/:slug*");

        const docsRoute = universalRoutes.find((r) => r.path === "/docs/:path*");
        expect(docsRoute).toBeDefined();
        expect(docsRoute?.optionalCatchAll).toBe(true);
    });

    // ── Comparacion directa: kit matchRoute vs universal matchUrl ──

    const testUrls = [
        "/",
        "/items",
        "/items/42",
        "/items/hello%20world",
        "/about",
        "/blog/post-1",
        "/blog/2024/01/hello-world",
        "/docs",
        "/docs/getting-started",
        "/docs/api/reference/v2",
    ];

    for (const url of testUrls) {
        it(`kit y universal coinciden para "${url}"`, () => {
            const kitMatch = matchRoute(url, scanned.pages);
            const universalMatch = matchUrl(url, compiled);

            if (!kitMatch && !universalMatch) {
                // Ambos no matchean — OK
                expect(universalMatch).toBeUndefined();
                return;
            }

            expect(kitMatch).toBeDefined();
            expect(universalMatch).toBeDefined();

            if (!kitMatch || !universalMatch) return;

            // Mismo patron de ruta
            expect(universalMatch.path).toBe(kitMatch.route.path);

            // Mismos params (comparar como strings para simplicidad)
            const kitParams = kitMatch.params;
            const universalParams = universalMatch.params;

            // Verificar que las keys coinciden
            const kitKeys = Object.keys(kitParams).sort();
            const universalKeys = Object.keys(universalParams).sort();
            expect(universalKeys).toEqual(kitKeys);

            // Verificar valores (kit usa string[] para catch-all, universal tambien)
            for (const key of kitKeys) {
                const kitVal = kitParams[key];
                const universalVal = universalParams[key];
                if (Array.isArray(kitVal)) {
                    expect(Array.isArray(universalVal)).toBe(true);
                    expect(universalVal).toEqual(kitVal);
                } else {
                    expect(String(universalVal)).toBe(String(kitVal));
                }
            }
        });
    }

    // ── SSR resolver con rutas reales de kit ──

    it("resolveSSR funciona con rutas escaneadas de kit", async () => {
        resetEntryCounter();
        const result = await resolveSSR("/items/42", universalRoutes);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.nav.current?.path).toBe("/items/:id");
        expect(result.nav.current?.params.id).toBe("42");
    });

    it("resolveSSR con catch-all de kit", async () => {
        resetEntryCounter();
        const result = await resolveSSR("/blog/2024/01/hello", universalRoutes);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.nav.current?.path).toBe("/blog/:slug*");
        // catch-all retorna string[]
        expect(Array.isArray(result.nav.current?.params.slug)).toBe(true);
        expect(result.nav.current?.params.slug).toEqual(["2024", "01", "hello"]);
    });

    it("resolveSSR con optional catch-all de kit (path base)", async () => {
        resetEntryCounter();
        // /docs sin segments adicionales — optional catch-all deberia matchear
        const result = await resolveSSR("/docs", universalRoutes);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.nav.current?.path).toBe("/docs/:path*");
        expect(result.nav.current?.params.path).toEqual([]);
    });
});
