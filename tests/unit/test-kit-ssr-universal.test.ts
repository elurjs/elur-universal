// SSR universal e2e con elur-kit: app dir real (file-based) →
// createUniversalSsrHandler → HTTP 200 con HTML semántico data-elur +
// elur-nav-state + elur-data. El body NO lo hace renderToString de kit:
// corre el reconciler universal (ui`` → IR → ops → HTML).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

// scanActions (kit, node_modules → import nativo) no puede cargar .ts
// bajo vitest — el resolver del handler importa via `importer` propio
// (transformado por vitest). Mock: registry sin importar el archivo.
vi.mock("@elurjs/kit", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@elurjs/kit")>();
    return {
        ...actual,
        scanActions: async (dir: string) => {
            const { existsSync } = await import("node:fs");
            const p = join(dir, "page.action.ts");
            return existsSync(p) ? { "/": { echoTitle: p } } : {};
        },
    };
});

import { createUniversalSsrHandler } from "../../src/adapters/kit-ssr";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fwRoot = join(__dirname, "../..");

let appDir: string;
let handler: (req: Request) => Promise<Response>;

beforeAll(async () => {
    appDir = mkdtempSync(join(tmpdir(), "elur-univ-ssr-"));

    // / → page.ts universal (ui`` — retorna UIResult, no ElurTemplate)
    writeFileSync(
        join(appDir, "page.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
import { signal } from ${JSON.stringify(join(fwRoot, "node_modules/@elurjs/core/dist/lib/signals.js"))};
export default function Home({ data }) {
    const t = signal(data?.title ?? "SSR universal");
    return ui\`<column style=\${{ padding: 24, gap: 8 }}>
        <text as="h1">\${t}</text>
        <text-input placeholder="escribe…"/>
        <switch/>
    </column>\`;
}`,
    );

    // page.action.ts → POST /__elur-js/actions (protocolo kit)
    writeFileSync(
        join(appDir, "page.action.ts"),
        `export async function echoTitle(input) {
            return { echoed: input?.title ?? null };
        }`,
    );

    // /items/[id] → dinámico
    mkdirSync(join(appDir, "items", "[id]"), { recursive: true });
    writeFileSync(
        join(appDir, "items", "[id]", "page.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export default function Item({ params }) {
    return ui\`<column><text as="h2">Item \${params.id}</text></column>\`;
}`,
    );

    // /kit → página html`` de kit: el handler detecta ElurTemplate y
    // delega a renderPage de kit (markers elur:, sin data-elur-id).
    mkdirSync(join(appDir, "kit"), { recursive: true });
    writeFileSync(
        join(appDir, "kit", "page.ts"),
        `import { html } from ${JSON.stringify(join(fwRoot, "node_modules/@elurjs/core/dist/lib/elur.js"))};
export function generateMetadata() { return { title: "Página kit" }; }
export default function KitPage() {
    return html\`<section><h1>Render kit</h1><p>vía renderPage</p></section>\`;
}`,
    );

    // /slow → universal + loading.ts + loader lento → streaming SSR
    mkdirSync(join(appDir, "slow"), { recursive: true });
    writeFileSync(
        join(appDir, "slow", "page.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export default function Slow({ data }) {
    return ui\`<column><text as="h1">Lenta \${data?.at}</text></column>\`;
}`,
    );
    writeFileSync(
        join(appDir, "slow", "page.data.ts"),
        `export async function load() {
            await new Promise((r) => setTimeout(r, 50));
            return { at: "resuelto" };
        }`,
    );
    writeFileSync(
        join(appDir, "slow", "loading.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export default function Loading() {
    return ui\`<column><text as="h2">Cargando…</text></column>\`;
}`,
    );

    // /boom → loader que lanza (V08: el error interno no se filtra)
    mkdirSync(join(appDir, "boom"), { recursive: true });
    writeFileSync(
        join(appDir, "boom", "page.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export default function Boom() {
    return ui\`<column><text>boom</text></column>\`;
}`,
    );
    writeFileSync(
        join(appDir, "boom", "page.data.ts"),
        `export async function load() {
            throw new Error("db password=secret123 en /srv/internal");
        }`,
    );

    // /echo-req → el loader devuelve request.url: verifica que recibe el
    // Request SINTÉTICO del destino, no el del endpoint (V08).
    mkdirSync(join(appDir, "echo-req"), { recursive: true });
    writeFileSync(
        join(appDir, "echo-req", "page.ts"),
        `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export default function Echo() {
    return ui\`<column><text>echo</text></column>\`;
}`,
    );
    writeFileSync(
        join(appDir, "echo-req", "page.data.ts"),
        `export async function load({ request, params, searchParams }) {
            return { url: request.url, q: searchParams.get("q") ?? null };
        }`,
    );

    handler = await createUniversalSsrHandler({ appDir, lang: "es" });
});

afterAll(() => {
    rmSync(appDir, { recursive: true, force: true });
});

describe("kit SSR universal (ui`` pages)", () => {
    it("sirve HTML semántico con data-elur + payloads de hidratación", async () => {
        const res = await handler(new Request("http://x.test/"));
        expect(res.status).toBe(200);
        const html = await res.text();

        // HTML semántico del reconciler universal
        expect(html).toContain('data-elur-type="shell"');
        expect(html).toContain("<h1");
        expect(html).toContain("SSR universal");
        expect(html).toContain("<input"); // text-input
        expect(html).toContain('role="switch"'); // switch semántico
        expect(html).toContain('placeholder="escribe…"');
        expect(html).toContain("padding:24px");

        // Payload de hidratación (elur-data solo si hay loader — esta
        // página no tiene page.data.ts; el cliente lo tolera).
        expect(html).toContain('id="elur-nav-state"');
        const navMatch = html.match(
            /<script type="application\/json" id="elur-nav-state">(.+?)<\/script>/,
        );
        const nav = JSON.parse(navMatch![1]);
        expect(nav.current.path).toBe("/");
        expect(nav.stack[0].id).toBe("entry-1");
    });

    it("resuelve rutas dinámicas escaneadas por kit", async () => {
        const res = await handler(new Request("http://x.test/items/7"));
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain("Item 7");
        const navMatch = html.match(
            /<script type="application\/json" id="elur-nav-state">(.+?)<\/script>/,
        );
        const nav = JSON.parse(navMatch![1]);
        expect(nav.current.path).toBe("/items/:id");
        expect(nav.current.params.id).toBe("7");
    });

    it("generateMetadata de la página + <head> configurable del handler", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-univ-meta-"));
        writeFileSync(
            join(dir, "page.ts"),
            `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
export function generateMetadata() { return { title: "Mareas", description: "Pleamar y bajamar" }; }
export default function Home() { return ui\`<column><text as="h1">Hola</text></column>\`; }`,
        );
        const h = await createUniversalSsrHandler({
            appDir: dir,
            title: "Fallback",
            headLinks: ["<style>body{margin:0}</style>"],
            htmlAttributes: { "data-theme": "day" },
        });
        const html = await (await h(new Request("http://x.test/"))).text();
        rmSync(dir, { recursive: true, force: true });
        expect(html).toContain("<title data-elur-head>Mareas</title>");
        expect(html).toContain('name="description" content="Pleamar y bajamar"');
        expect(html).toContain("<style>body{margin:0}</style>");
        expect(html).toContain('data-theme="day"');
    });

    it("404 para rutas sin match", async () => {
        const res = await handler(new Request("http://x.test/no-existe"));
        expect(res.status).toBe(404);
    });

    it("server actions: POST /__elur-js/actions ejecuta el export nombrado", async () => {
        const res = await handler(new Request("http://x.test/__elur-js/actions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({
                name: "echoTitle",
                page: "/",
                args: [{ title: "hola action" }],
            }),
        }));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ echoed: "hola action" });
    });

    it("el documento publica los nombres de actions por página", async () => {
        const res = await handler(new Request("http://x.test/"));
        const html = await res.text();
        expect(html).toContain('id="elur-actions"');
        expect(html).toContain('"addItem"'.replace("addItem", "echoTitle"));
    });

    it("página html`` → delega a renderPage de kit (sin nav-state)", async () => {
        const res = await handler(new Request("http://x.test/kit"));
        expect(res.status).toBe(200);
        const html = await res.text();

        // Pipeline kit: markers de template, sin ids universales ni
        // payload de navegación (la hidratación universal no aplica).
        expect(html).toContain("Render kit");
        expect(html).toContain("elur:app:start");
        expect(html).toContain("<title data-elur-head>Página kit</title>");
        expect(html).not.toContain("data-elur-id");
        expect(html).not.toContain("elur-nav-state");
    });

    it("loading.ts → streaming: shell+fallback primero, contenido como swap chunk", async () => {
        const res = await handler(new Request("http://x.test/slow"));
        expect(res.status).toBe(200);
        expect(res.headers.get("Cache-Control")).toBe("no-store");
        expect(res.headers.get("X-Accel-Buffering")).toBe("no");

        const reader = res.body!.getReader();
        const chunks: string[] = [];
        const dec = new TextDecoder();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(dec.decode(value));
        }
        expect(chunks.length).toBeGreaterThanOrEqual(2);

        // Chunk 1: documento shell con boundary + loading fallback
        // universal (data-elur del reconciler, tag semántico h2).
        const boundary = chunks[0].match(/id="(elur-stream-\w+)"/)![1];
        expect(chunks[0]).toContain("Cargando…");
        expect(chunks[0]).toContain("<h2");
        expect(chunks[0]).toContain('"__elur_js_streaming":true');
        expect(chunks[0]).not.toContain("elur-nav-state");

        // Chunk final: template con el árbol real (shell+layout+página),
        // nav-state + data del loader + script de swap.
        const last = chunks[chunks.length - 1];
        expect(last).toContain(`<template id="${boundary}-tpl">`);
        expect(last).toContain("Lenta resuelto");
        expect(last).toContain('id="elur-nav-state"');
        expect(last).toContain('"at":"resuelto"');
        expect(last).toContain("elur:rendered");
    });

    it("GET /__elur-js/data ejecuta el loader de la ruta (navegación SPA, R3.6)", async () => {
        // Ruta con page.data.ts → {data} del loader, params resueltos.
        const res = await handler(
            new Request("http://x.test/__elur-js/data?url=/slow"));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ data: { at: "resuelto" } });

        // Ruta sin loader → data null (el cliente renderiza igual).
        const noLoader = await handler(
            new Request("http://x.test/__elur-js/data?url=/"));
        expect(await noLoader.json()).toEqual({ data: null });

        // Sin match → 404 (el cliente degrada a data undefined).
        const missing = await handler(
            new Request("http://x.test/__elur-js/data?url=/no-existe"));
        expect(missing.status).toBe(404);
    });

    it("GET /__elur-js/data endurecido (V08): origen, request sintético, no-store, errores genéricos", async () => {
        // Target absoluto a otro origen → 400 (no resuelve pathname local).
        const xorigin = await handler(new Request(
            "http://x.test/__elur-js/data?url=" +
            encodeURIComponent("https://evil.example/slow")));
        expect(xorigin.status).toBe(400);

        // Target malformado → 400 (no TypeError fuera del boundary HTTP).
        const malformed = await handler(new Request(
            "http://x.test/__elur-js/data?url=" +
            encodeURIComponent("http://[::1")));
        expect(malformed.status).toBe(400);

        // Toda respuesta lleva cache-control: no-store (data por usuario).
        const ok = await handler(
            new Request("http://x.test/__elur-js/data?url=/slow"));
        expect(ok.headers.get("cache-control")).toBe("no-store");

        // El loader recibe un Request del DESTINO (url + query propios).
        const echo = await handler(new Request(
            "http://x.test/__elur-js/data?url=" +
            encodeURIComponent("/echo-req?q=42")));
        const echoBody = await echo.json() as {
            data: { url: string; q: string | null };
        };
        expect(echoBody.data.url).toBe("http://x.test/echo-req?q=42");
        expect(echoBody.data.q).toBe("42");

        // Loader que lanza → 500 genérico: el mensaje interno NO viaja.
        const boom = await handler(
            new Request("http://x.test/__elur-js/data?url=/boom"));
        expect(boom.status).toBe(500);
        const boomBody = await boom.json() as { error: string };
        expect(boomBody.error).not.toContain("secret123");
        expect(boomBody.error).not.toContain("/srv/internal");
        expect(boom.headers.get("cache-control")).toBe("no-store");
    });

    it("streaming:false → respuesta buffered sin boundary", async () => {
        const buffered = await createUniversalSsrHandler({
            appDir, lang: "es", streaming: false,
        });
        const res = await buffered(new Request("http://x.test/slow"));
        const html = await res.text();
        expect(html).not.toContain("elur-stream-");
        expect(html).toContain("Lenta resuelto");
        expect(html).toContain('id="elur-nav-state"');
    });
});

describe("ADR-0141 — esquema por cookie/Sec-CH en SSR", () => {
    it("cookie/Sec-CH fijan systemColorScheme durante el render", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-univ-scheme-"));
        writeFileSync(
            join(dir, "page.ts"),
            `import { ui } from ${JSON.stringify(join(fwRoot, "src/ir/ui.ts"))};
import { systemColorScheme } from ${JSON.stringify(join(fwRoot, "src/style/theme.ts"))};
export default function Scheme() {
    return ui\`<column><text as="h1">scheme=\${systemColorScheme}</text></column>\`;
}`,
        );
        const h = await createUniversalSsrHandler({
            appDir: dir, schemeCookie: "t.scheme",
        });
        try {
            const plain = await h(new Request("http://x.test/"));
            expect(await plain.text()).toContain("scheme=light");
            expect(plain.headers.get("Accept-CH"))
                .toBe("Sec-CH-Prefers-Color-Scheme");
            expect(plain.headers.get("Critical-CH"))
                .toBe("Sec-CH-Prefers-Color-Scheme");
            expect(plain.headers.get("Vary"))
                .toContain("Sec-CH-Prefers-Color-Scheme");

            const dark = await h(new Request("http://x.test/", {
                headers: { cookie: "other=1; t.scheme=dark" },
            }));
            expect(await dark.text()).toContain("scheme=dark");

            const hint = await h(new Request("http://x.test/", {
                headers: { "sec-ch-prefers-color-scheme": "dark" },
            }));
            expect(await hint.text()).toContain("scheme=dark");

            // cookie gana sobre el client hint (elección explícita)
            const both = await h(new Request("http://x.test/", {
                headers: {
                    cookie: "t.scheme=light",
                    "sec-ch-prefers-color-scheme": "dark",
                },
            }));
            expect(await both.text()).toContain("scheme=light");

            // la signal vuelve al estado del proceso tras el request
            const after = await h(new Request("http://x.test/"));
            expect(await after.text()).toContain("scheme=light");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("sin schemeCookie no se piden client hints ni se fija esquema", async () => {
        const res = await handler(new Request("http://x.test/"));
        expect(res.headers.get("Accept-CH")).toBeNull();
        expect(res.headers.get("Critical-CH")).toBeNull();
    });

    it("createTheme({cookie}) escribe y borra la cookie vía sink", async () => {
        const { createTheme, setThemeCookieSink, setThemeCookieSource } =
            await import("../../src/style/theme");
        const writes: [string, string | null][] = [];
        const jar = new Map<string, string>();
        setThemeCookieSink((name, sc) => {
            writes.push([name, sc]);
            if (sc === null) jar.delete(name); else jar.set(name, sc);
        });
        setThemeCookieSource((name) =>
            (jar.get(name) as "light" | "dark" | undefined) ?? null);
        try {
            const t = createTheme({
                modes: { day: { bg: "#fff" }, night: { bg: "#000" } },
                initial: "system",
                system: { light: "day", dark: "night" },
                cookie: "t.scheme",
            });
            t.set("night");
            expect(writes[writes.length - 1]).toEqual(["t.scheme", "dark"]);
            t.set("day");
            expect(writes[writes.length - 1]).toEqual(["t.scheme", "light"]);
            t.set("system");
            expect(writes[writes.length - 1]).toEqual(["t.scheme", null]);
            // semilla: cookie dark → initial = modo dark del mapa
            jar.set("t.scheme", "dark");
            const seeded = createTheme({
                modes: { day: { bg: "#fff" }, night: { bg: "#000" } },
                initial: "system",
                system: { light: "day", dark: "night" },
                cookie: "t.scheme",
            });
            expect(seeded.choice.value).toBe("night");
        } finally {
            setThemeCookieSink(null);
            setThemeCookieSource(null);
        }
    });
});
