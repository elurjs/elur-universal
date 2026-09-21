// tests/e2e/serve.mjs — servidor estático mínimo para targets/web/dist.
// Solo para E2E (Playwright webServer). Fallback a index.html = SPA.
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(fileURLToPath(new URL(".", import.meta.url)), "../../targets/web/dist");
const port = Number(process.env.E2E_PORT ?? 4173);

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".map": "application/json",
    ".json": "application/json",
};

Bun.serve({
    port,
    async fetch(req) {
        const path = normalize(new URL(req.url).pathname).replace(/^(\.\.[/\\])+/, "");
        let file = Bun.file(join(dist, path === "/" ? "index.html" : path));
        if (!(await file.exists())) file = Bun.file(join(dist, "index.html"));
        return new Response(file, {
            headers: { "content-type": MIME[extname(file.name ?? "")] ?? "application/octet-stream" },
        });
    },
});
console.log(`[e2e-serve] ${dist} → http://localhost:${port}`);
