// SSG universal (ADR-0137): buildUniversalStatic + expandStaticPath +
// hidratación en modo staticSite (sin endpoint de data).
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanRoutes } from "@elurjs/kit";
import {
    buildUniversalStatic,
    expandStaticPath,
    urlToFile,
} from "../../src/adapters/kit-ssg";

const uiMod = join(__dirname, "../../src/ir/ui.ts").replace(/\\/g, "/");

describe("ADR-0137 — expandStaticPath", () => {
    it("sustituye :param y catch-all :param*", () => {
        expect(expandStaticPath("/ports/:id", { id: "coruna" }))
            .toBe("/ports/coruna");
        expect(expandStaticPath("/docs/:rest*", { rest: ["a", "b"] }))
            .toBe("/docs/a/b");
        expect(expandStaticPath("/docs/:rest*", { rest: "a" }))
            .toBe("/docs/a");
        // optionalCatchAll sin el param → segmento omitido.
        expect(expandStaticPath("/docs/:rest*", {})).toBe("/docs");
        // requerido ausente / array en segmento simple → null.
        expect(expandStaticPath("/ports/:id", {})).toBeNull();
        expect(expandStaticPath("/ports/:id", { id: ["a", "b"] })).toBeNull();
        expect(expandStaticPath("/", {})).toBe("/");
    });

    it("urlToFile mapea a index.html por carpeta", () => {
        expect(urlToFile("/")).toBe("index.html");
        expect(urlToFile("/ports/coruna")).toBe("ports/coruna/index.html");
    });
});

describe("ADR-0137 — buildUniversalStatic", () => {
    it("pre-renderiza rutas estáticas y expande generateStaticParams", async () => {
        const app = mkdtempSync(join(tmpdir(), "elur-ssg-"));
        try {
            writeFileSync(join(app, "page.ts"),
                `import { ui } from ${JSON.stringify(uiMod)};
export const generateMetadata = () => ({ title: "Home" });
export default function page() { return ui\`<text>home</text>\`; }`);
            const portsDir = join(app, "ports");
            writeFileSync; // noop — mkdir via writeFileSync abajo
            const { mkdirSync } = await import("node:fs");
            mkdirSync(join(portsDir, "[id]"), { recursive: true });
            writeFileSync(join(portsDir, "[id]", "page.ts"),
                `import { ui } from ${JSON.stringify(uiMod)};
export function generateStaticParams() {
    return [{ id: "coruna" }, { id: "vigo" }];
}
export default function page({ params }: any) {
    return ui\`<text>puerto ${"${params.id}"}</text>\`;
}`);
            const scanned = await scanRoutes(app);
            const out = await buildUniversalStatic({
                pages: scanned.pages,
                title: "Mareas",
                clientEntry: "/_elur/hydrate.js",
            });
            const files = out.pages.map((p) => p.file).sort();
            expect(files).toEqual([
                "index.html",
                "ports/coruna/index.html",
                "ports/vigo/index.html",
            ]);
            const home = out.pages.find((p) => p.url === "/")!;
            expect(home.html).toContain("<title data-elur-head>Home</title>");
            expect(home.html).toContain("elur-nav-state");
            expect(home.html).toContain("/_elur/hydrate.js");
            expect(home.html).toContain('name="elur:render-endpoint"');
            const detail = out.pages.find((p) => p.url === "/ports/vigo")!;
            expect(detail.html).toContain("puerto vigo");
            expect(out.urls).toContain("/ports/coruna");
        } finally {
            rmSync(app, { recursive: true, force: true });
        }
    });

    it("ruta dinámica sin generateStaticParams → skipped con motivo", async () => {
        const app = mkdtempSync(join(tmpdir(), "elur-ssg-"));
        try {
            const { mkdirSync } = await import("node:fs");
            mkdirSync(join(app, "p", "[id]"), { recursive: true });
            writeFileSync(join(app, "p", "[id]", "page.ts"),
                `import { ui } from ${JSON.stringify(uiMod)};
export default function page() { return ui\`<text>x</text>\`; }`);
            const scanned = await scanRoutes(app);
            const out = await buildUniversalStatic({ pages: scanned.pages });
            expect(out.pages).toHaveLength(0);
            expect(out.skipped[0].reason).toBe("no-static-params");
        } finally {
            rmSync(app, { recursive: true, force: true });
        }
    });
});
