// gen-ssr-client: codegen del entry de hidratación desde scanRoutes.
// Verifica el contenido generado Y que el módulo compila (bun build
// resuelve los import() literales de páginas/layouts/hydrate).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fwRoot = join(__dirname, "../..");

let workDir: string;
let appDir: string;
let outFile: string;

beforeAll(() => {
    workDir = mkdtempSync(join(fwRoot, ".tmp-genssr-"));
    appDir = join(workDir, "app");
    mkdirSync(join(appDir, "items/[id]"), { recursive: true });

    writeFileSync(
        join(appDir, "layout.ts"),
        `export default function Layout({ children }) { return children; }`,
    );
    writeFileSync(
        join(appDir, "page.ts"),
        `export default function Home() { return null; }`,
    );
    writeFileSync(
        join(appDir, "items/[id]/page.ts"),
        `export default function Item() { return null; }`,
    );
    // V08: la ruta con page.data.ts debe emitir meta.hasLoader — sin él
    // el ScreenHost nunca fetchea data en navegación SPA.
    writeFileSync(
        join(appDir, "items/[id]/page.data.ts"),
        `export async function load() { return { ok: true }; }`,
    );

    outFile = join(workDir, "client.gen.ts");
    execFileSync("bun", [
        join(fwRoot, "cli/gen-ssr-client.mjs"),
        "--app", appDir,
        "--out", outFile,
    ], { cwd: fwRoot });
});

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

describe("gen-ssr-client", () => {
    it("genera rutas con component lazy + meta.layouts consistentes", () => {
        const src = readFileSync(outFile, "utf-8");

        // Dos rutas file-based escaneadas
        expect(src).toContain(`path: "/"`);
        expect(src).toContain(`path: "/items/:id"`);

        // import() literales relativos al archivo generado
        expect(src).toContain(`component: () => import("./app/page")`);
        expect(src).toContain(
            `component: () => import("./app/items/[id]/page")`,
        );

        // meta.layouts y layoutImporters comparten la MISMA clave
        const layoutKey = relative(fwRoot, join(appDir, "layout.ts"))
            .split("\\").join("/");
        expect(src).toContain(`layouts: ["${layoutKey}"]`);
        expect(src).toContain(
            `"${layoutKey}": () => import("./app/layout")`,
        );

        // V08: hasLoader en la ruta con page.data.ts; dataPath NUNCA se
        // emite al cliente (es un path de módulo de servidor).
        const itemRoute = src.slice(src.indexOf('"/items/:id"'));
        expect(itemRoute).toContain("hasLoader: true");
        expect(src).not.toContain("dataPath");
        expect(src).not.toContain("page.data");

        // Entry de hidratación + container por defecto
        expect(src).toContain("hydrateUniversal");
        expect(src).toContain(`getElementById("app")`);
    });

    it("el módulo generado compila: imports estáticos resuelven", () => {
        const out = join(workDir, "client.js");
        execFileSync("bun", [
            "build", outFile,
            "--target=browser",
            `--outfile=${out}`,
        ], { cwd: fwRoot });
        const bundle = readFileSync(out, "utf-8");
        expect(bundle.length).toBeGreaterThan(1000);
        expect(bundle).toContain("data-elur-id");
    });
});
