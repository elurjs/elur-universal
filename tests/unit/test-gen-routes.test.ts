// gen-routes: codegen de la tabla RouteRecord[] desde app/ (ADR-0133) —
// la misma fuente que SSR/hidratación, así nativo no duplica rutas.
// Verifica contenido generado (layouts compuestos, shells.ts, 404 → "*",
// hasLoader sin dataPath) y que el módulo compila bajo bun build.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fwRoot = join(__dirname, "../..");

let workDir: string;
let appDir: string;
let outFile: string;

beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "elur-genroutes-"));
    appDir = join(workDir, "app");
    mkdirSync(join(appDir, "items/[id]"), { recursive: true });

    writeFileSync(
        join(appDir, "layout.ts"),
        `export default function Layout({ children }) { return children; }`,
    );
    writeFileSync(
        join(appDir, "shells.ts"),
        `export const shells = [{ id: "tabs", kind: "tabs", tabs: [{ id: "a", label: "A" }] }];`,
    );
    writeFileSync(
        join(appDir, "page.ts"),
        `export default function Home() { return null; }`,
    );
    writeFileSync(
        join(appDir, "items/[id]/page.ts"),
        `export default function Item() { return null; }`,
    );
    writeFileSync(
        join(appDir, "items/[id]/page.data.ts"),
        `export async function load() { return { ok: true }; }`,
    );
    writeFileSync(
        join(appDir, "404.page.ts"),
        `export default function NotFound() { return null; }`,
    );

    outFile = join(workDir, "routes.gen.ts");
    execFileSync("bun", [
        join(fwRoot, "cli/gen-routes.mjs"),
        "--app", appDir,
        "--out", outFile,
    ], { cwd: fwRoot });
});

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

describe("gen-routes", () => {
    it("genera RouteRecord[] con component lazy y layouts compuestos", () => {
        const src = readFileSync(outFile, "utf-8");

        expect(src).toContain(`path: "/"`);
        expect(src).toContain(`path: "/items/:id"`);

        // Con layout.ts la página se envuelve con withLayouts —
        // mismo orden que renderUniversalBody (último primero).
        expect(src).toContain(`import("./app/page")`);
        expect(src).toContain(`import("./app/layout")`);
        expect(src).toContain("withLayouts(m, ls)");
        expect(src).toContain("ls.length - 1; i >= 0; i--");

        // hasLoader sin filtrar el path del loader al cliente.
        const itemRoute = src.slice(src.indexOf('"/items/:id"'));
        expect(itemRoute).toContain("hasLoader: true");
        expect(src).not.toContain("dataPath");
        expect(src).not.toContain('import("./app/items/[id]/page.data')

        // 404.page.ts → wildcard.
        expect(src).toContain(`path: "*"`);
        expect(src).toContain(`import("./app/404.page")`);
    });

    it("consume app/shells.ts y asigna shells[0].id a cada ruta", () => {
        const src = readFileSync(outFile, "utf-8");
        expect(src).toContain(`import { shells as appShells } from "./app/shells"`);
        expect(src).toContain("defineShells(");
        expect(src).toContain("shell: S0");
    });

    it("el módulo generado compila: imports resuelven", () => {
        const out = join(workDir, "routes.js");
        execFileSync("bun", [
            "build", outFile,
            "--target=browser",
            `--outfile=${out}`,
        ], { cwd: fwRoot });
        const bundle = readFileSync(out, "utf-8");
        expect(bundle.length).toBeGreaterThan(500);
    });
});
