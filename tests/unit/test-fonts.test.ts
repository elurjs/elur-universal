// Registro de fuentes (ADR-0135): elur.app.json → manifest Android +
// @font-face web servidos bajo /_elur/fonts/.
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    generateFontsManifest,
    generateFontFaceCss,
} from "../../src/native/hostArtifacts";
import { createUniversalSsrHandler } from "../../src/adapters/kit-ssr";

describe("ADR-0135 — manifiesto de fuentes", () => {
    it("fonts[] → fonts.json agrupado por familia con caras", () => {
        const json = JSON.parse(generateFontsManifest([
            { family: "Fraunces", src: "fonts/Fraunces.ttf", weight: "100 900" },
            { family: "Fraunces", src: "fonts/Fraunces-It.ttf", weight: "100 900", style: "italic" },
            { family: "Inter", src: "fonts/Inter.ttf", weight: 400 },
        ]));
        expect(json.fonts.Fraunces).toHaveLength(2);
        expect(json.fonts.Fraunces[0].file).toBe("Fraunces.ttf");
        expect(json.fonts.Fraunces[1].style).toBe("italic");
        expect(json.fonts.Inter[0].weight).toBe(400);
    });

    it("@font-face con font-display:swap y peso/estilo", () => {
        const css = generateFontFaceCss([
            { family: "Fraunces", src: "a/Fraunces.ttf", weight: "100 900" },
        ]);
        expect(css).toContain("font-family:'Fraunces'");
        expect(css).toContain("url('/_elur/fonts/Fraunces.ttf')");
        expect(css).toContain("font-weight:100 900");
        expect(css).toContain("font-display:swap");
    });
});

describe("ADR-0135 — serving web", () => {
    it("sirve /_elur/fonts/<file> con mime de fuente y @font-face en el head", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-fonts-"));
        try {
            writeFileSync(join(dir, "Fraunces.ttf"), "fake-font-bytes");
            const app = mkdtempSync(join(tmpdir(), "elur-fonts-app-"));
            const uiMod = join(__dirname, "../../src/ir/ui.ts")
                .replace(/\\/g, "/");
            writeFileSync(join(app, "page.ts"),
                `import { ui } from ${JSON.stringify(uiMod)};
export default function page() { return ui\`<text>hola</text>\`; }`);
            const handler = await createUniversalSsrHandler({
                appDir: app,
                fontsDir: dir,
                fonts: [{ family: "Fraunces", src: "Fraunces.ttf", weight: "100 900" }],
            });
            const res = await handler(new Request("http://x/"));
            const html = await res.text();
            expect(html).toContain("@font-face");
            expect(html).toContain("/_elur/fonts/Fraunces.ttf");

            const f = await handler(new Request("http://x/_elur/fonts/Fraunces.ttf"));
            expect(f.status).toBe(200);
            expect(f.headers.get("content-type")).toBe("font/ttf");
            expect(await f.text()).toBe("fake-font-bytes");

            // No declarada → 404 (no hay traversal ni serving libre).
            const nf = await handler(new Request("http://x/_elur/fonts/secret.ttf"));
            expect(nf.status).toBe(404);
            const trav = await handler(new Request("http://x/_elur/fonts/..%2Fpage.ts"));
            expect([400, 404]).toContain(trav.status);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
