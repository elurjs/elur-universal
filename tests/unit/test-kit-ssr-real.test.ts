// SSR real con elur-kit: servidor HTTP que usa el router universal
// con rutas escaneadas por el scanner de elur-kit.
//
// Este test:
// 1. Crea un app dir real con file-based routing de elur-kit
// 2. Escanea las rutas con scanRoutes de elur-kit
// 3. Convierte a tabla universal con kitRoutesToUniversal
// 4. Levanta un servidor HTTP real que usa resolveSSR del router universal
// 5. Hace requests HTTP reales y verifica las respuestas
// 6. Verifica que el payload de navegación sea correcto

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { scanRoutes } from "@elurjs/kit";
import { matchRoute } from "@elurjs/kit";
import { kitRoutesToUniversal } from "../../src/adapters/kit-bridge";
import { resolveSSR, serializeNavPayload, type SSrResolveResult } from "../../src/adapters/ssr-resolver";
import { resetEntryCounter } from "../../src/router";
import type { PageRoute } from "@elurjs/kit";

let appDir: string;
let server: Server;
let serverPort: number;
let universalRoutes: ReturnType<typeof kitRoutesToUniversal>;

beforeAll(async () => {
    // 1. Crear app dir real con file-based routing de elur-kit
    appDir = mkdtempSync(join(tmpdir(), "elur-kit-ssr-test-"));

    // Estructura:
    // /              → page.ts
    // /items         → items/page.ts
    // /items/[id]    → items/[id]/page.ts
    // /about         → about/page.ts
    // /blog/[...slug]→ blog/[...slug]/page.ts

    mkdirSync(join(appDir, "items"), { recursive: true });
    mkdirSync(join(appDir, "items", "[id]"), { recursive: true });
    mkdirSync(join(appDir, "about"), { recursive: true });
    mkdirSync(join(appDir, "blog"), { recursive: true });
    mkdirSync(join(appDir, "blog", "[...slug]"), { recursive: true });

    writeFileSync(join(appDir, "page.ts"), "export default () => '<h1>Home</h1>';");
    writeFileSync(join(appDir, "items", "page.ts"), "export default () => '<h1>Items</h1>';");
    writeFileSync(join(appDir, "items", "[id]", "page.ts"), "export default () => '<h1>Item</h1>';");
    writeFileSync(join(appDir, "about", "page.ts"), "export default () => '<h1>About</h1>';");
    writeFileSync(join(appDir, "blog", "[...slug]", "page.ts"), "export default () => '<h1>Blog</h1>';");

    // 2. Escanear rutas con el scanner real de elur-kit
    const scanned = await scanRoutes(appDir);

    // 3. Convertir a tabla universal
    universalRoutes = kitRoutesToUniversal(scanned.pages);

    // 4. Levantar servidor HTTP real que usa resolveSSR
    server = createServer(async (req, res) => {
        const url = req.url ?? "/";

        // Usar el router universal para resolver la URL
        resetEntryCounter();
        const result: SSrResolveResult = await resolveSSR(url, universalRoutes);

        if (result.kind === "redirect") {
            // 302 real — como lo haría elur-kit SSR
            res.writeHead(302, { Location: result.url });
            res.end();
            return;
        }

        if (result.kind === "not-found") {
            res.writeHead(404, { "Content-Type": "text/html" });
            res.end("<h1>404 Not Found</h1>");
            return;
        }

        // result.kind === "ok"
        // Generar HTML con el payload de navegación embebido
        // (como lo haría elur-kit SSR para hidratación)
        const navPayload = serializeNavPayload(result.nav);
        const html = `<!DOCTYPE html>
<html>
<head><title>${result.nav.current?.path ?? "Unknown"}</title></head>
<body>
<div id="app" data-elur-path="${result.nav.current?.path ?? ""}">
<h1>SSR: ${result.nav.current?.url ?? url}</h1>
<p>Route: ${result.nav.current?.path ?? "unknown"}</p>
<p>Params: ${JSON.stringify(result.nav.current?.params ?? {})}</p>
<p>Stack depth: ${result.nav.stack.length}</p>
</div>
${navPayload}
</body>
</html>`;

        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(html);
    });

    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr === "object") {
                serverPort = addr.port;
            }
            resolve();
        });
    });
});

afterAll(async () => {
    if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    rmSync(appDir, { recursive: true, force: true });
});

// ── Helper: hacer request HTTP real ──
async function fetchSsr(path: string): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
    const response = await fetch(`http://127.0.0.1:${serverPort}${path}`);
    const body = await response.text();
    const headers: Record<string, string | string[] | undefined> = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    return { status: response.status, body, headers };
}

// ── Tests ──

describe("SSR real con elur-kit + router universal", () => {
    it("scanRoutes escanea las páginas correctas", async () => {
        const scanned = await scanRoutes(appDir);
        const paths = scanned.pages.map((p: PageRoute) => p.path).sort();
        expect(paths).toContain("/");
        expect(paths).toContain("/items");
        expect(paths).toContain("/items/:id");
        expect(paths).toContain("/about");
        expect(paths).toContain("/blog/:slug*");
    });

    it("GET / retorna 200 con HTML y payload de navegación", async () => {
        const { status, body } = await fetchSsr("/");
        expect(status).toBe(200);
        expect(body).toContain("<h1>SSR: /</h1>");
        expect(body).toContain('data-elur-path="/"');
        expect(body).toContain("elur-nav-state");
        expect(body).toContain('"path":"/"');
    });

    it("GET /items retorna 200 con ruta /items", async () => {
        const { status, body } = await fetchSsr("/items");
        expect(status).toBe(200);
        expect(body).toContain("<h1>SSR: /items</h1>");
        expect(body).toContain('data-elur-path="/items"');
        expect(body).toContain('"path":"/items"');
    });

    it("GET /items/42 retorna 200 con params.id=42", async () => {
        const { status, body } = await fetchSsr("/items/42");
        expect(status).toBe(200);
        expect(body).toContain("<h1>SSR: /items/42</h1>");
        expect(body).toContain('data-elur-path="/items/:id"');
        expect(body).toContain('"id":"42"');
    });

    it("GET /items/hello%20world decodifica params correctamente", async () => {
        const { status, body } = await fetchSsr("/items/hello%20world");
        expect(status).toBe(200);
        expect(body).toContain('"id":"hello world"');
    });

    it("GET /about retorna 200", async () => {
        const { status, body } = await fetchSsr("/about");
        expect(status).toBe(200);
        expect(body).toContain('data-elur-path="/about"');
    });

    it("GET /blog/2024/01/hello retorna 200 con catch-all params", async () => {
        const { status, body } = await fetchSsr("/blog/2024/01/hello");
        expect(status).toBe(200);
        expect(body).toContain('data-elur-path="/blog/:slug*"');
        expect(body).toContain('"slug"');
        expect(body).toContain("2024");
    });

    it("GET /nonexistent retorna 404 (no hay ruta wildcard en el app dir de kit)", async () => {
        // elur-kit no crea una ruta "*" automáticamente — si no hay [*].page.ts,
        // las rutas inexistentes retornan not-found
        const { status } = await fetchSsr("/nonexistent");
        expect(status).toBe(404);
    });

    it("el payload de navegación incluye el stack", async () => {
        const { body } = await fetchSsr("/items/42");
        // El stack sintético de /items/:id con parent /items debería incluir
        // al menos la entrada actual
        expect(body).toContain('"stack"');
        expect(body).toContain('"current"');
        // Verificar que el stack tiene entries
        const stackMatch = body.match(/"stack":\[([^\]]*)\]/);
        expect(stackMatch).toBeTruthy();
    });

    it("múltiples requests consecutivas no interfieren entre sí", async () => {
        const results = await Promise.all([
            fetchSsr("/"),
            fetchSsr("/items"),
            fetchSsr("/items/1"),
            fetchSsr("/items/2"),
            fetchSsr("/about"),
        ]);

        expect(results[0].body).toContain('data-elur-path="/"');
        expect(results[1].body).toContain('data-elur-path="/items"');
        expect(results[2].body).toContain('"id":"1"');
        expect(results[3].body).toContain('"id":"2"');
        expect(results[4].body).toContain('data-elur-path="/about"');
    });

    it("concurrencia: 20 requests simultáneas no corrompen el estado", async () => {
        const urls = [
            "/", "/items", "/items/1", "/items/2", "/items/3",
            "/about", "/blog/post-1", "/blog/post-2",
            "/items/99", "/items/100",
        ];
        const promises = [];
        for (let i = 0; i < 20; i++) {
            promises.push(fetchSsr(urls[i % urls.length]));
        }
        const results = await Promise.all(promises);
        for (const r of results) {
            expect(r.status).toBe(200);
        }
    });
});

// ── Comparación directa: kit matchRoute vs universal resolveSSR ──

describe("Paridad SSR: kit matchRoute vs universal resolveSSR", () => {
    let scanned: { pages: PageRoute[]; api: unknown[] };

    beforeAll(async () => {
        scanned = await scanRoutes(appDir);
    });

    const testUrls = [
        "/",
        "/items",
        "/items/42",
        "/items/hello%20world",
        "/about",
        "/blog/2024/01/hello",
        "/blog/single-post",
    ];

    for (const url of testUrls) {
        it(`kit y universal SSR coinciden para "${url}"`, async () => {
            // Kit matcher
            const kitMatch = matchRoute(url, scanned.pages);

            // Universal SSR
            resetEntryCounter();
            const ssrResult = await resolveSSR(url, universalRoutes);

            if (!kitMatch && ssrResult.kind === "not-found") {
                // Ambos no matchean — OK
                return;
            }

            expect(kitMatch).toBeDefined();
            expect(ssrResult.kind).toBe("ok");

            if (ssrResult.kind !== "ok" || !kitMatch) return;

            // Mismo patrón
            expect(ssrResult.nav.current?.path).toBe(kitMatch.route.path);

            // Mismos params
            const kitKeys = Object.keys(kitMatch.params).sort();
            const universalKeys = Object.keys(ssrResult.nav.current?.params ?? {}).sort();
            expect(universalKeys).toEqual(kitKeys);

            for (const key of kitKeys) {
                const kitVal = kitMatch.params[key];
                const universalVal = ssrResult.nav.current?.params[key];
                if (Array.isArray(kitVal)) {
                    expect(Array.isArray(universalVal)).toBe(true);
                    expect(universalVal).toEqual(kitVal);
                } else {
                    expect(String(universalVal)).toBe(String(kitVal));
                }
            }
        });
    }
});
