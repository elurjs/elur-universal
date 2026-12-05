// @vitest-environment node
// ADR-0173: la licencia es parte del contrato de publicación — los
// artefactos de licencia existen, los package.json la declaran y cada
// directorio de fuentes redistribuido lleva su archivo de licencia.
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "../..");
const FONT_LICENSE = /^(licen[cs]e|copying|ofl)(\.|_|-|$)/i;

function pkg(path: string): Record<string, unknown> {
    return JSON.parse(readFileSync(join(ROOT, path), "utf8"));
}

describe("ADR-0173 — licencias", () => {
    it("LICENSE de la raíz es Apache-2.0 verbatim", () => {
        const text = readFileSync(join(ROOT, "LICENSE"), "utf8");
        expect(text).toContain("Apache License");
        expect(text).toContain("Version 2.0, January 2004");
        expect(text).toContain("END OF TERMS AND CONDITIONS");
    });

    it("NOTICE y THIRD_PARTY_NOTICES existen y van en files del paquete", () => {
        expect(existsSync(join(ROOT, "NOTICE"))).toBe(true);
        expect(existsSync(join(ROOT, "THIRD_PARTY_NOTICES.md"))).toBe(true);
        const root = pkg("package.json");
        expect(root.license).toBe("Apache-2.0");
        expect(root.files).toContain("NOTICE");
        expect(root.files).toContain("THIRD_PARTY_NOTICES.md");
    });

    it("todos los package.json declaran Apache-2.0", () => {
        for (const p of [
            "package.json",
            "packages/i18n/package.json",
            "packages/kv/package.json",
            "packages/location/package.json",
        ]) {
            expect(pkg(p).license, p).toBe("Apache-2.0");
        }
    });

    it("textos MIT viajan junto al código vendorizado y binarios", () => {
        for (const p of [
            "native/layout-taffy/LICENSE",
            "targets/android/app/src/main/cpp/hermes-libs/LICENSE",
        ]) {
            expect(readFileSync(join(ROOT, p), "utf8"), p).toContain("MIT");
        }
    });

    it("cada directorio de fuentes declarado lleva su licencia", () => {
        const checked: string[] = [];
        for (const m of [
            "examples/mareas/elur.app.json",
            ...readdirSync(join(ROOT, "packages"))
                .filter((d) => existsSync(join(ROOT, "packages", d, "elur.plugin.json")))
                .map((d) => `packages/${d}/elur.plugin.json`),
        ]) {
            const cfg = JSON.parse(readFileSync(join(ROOT, m), "utf8"));
            for (const f of cfg.fonts ?? []) {
                const dir = dirname(join(ROOT, dirname(m), f.src));
                if (!existsSync(dir) || checked.includes(dir)) continue;
                checked.push(dir);
                const hasLicense = readdirSync(dir).some((n) => FONT_LICENSE.test(n));
                expect(hasLicense, `sin licencia de fuentes en ${dir}`).toBe(true);
            }
        }
        expect(checked.length).toBeGreaterThan(0);
    });
});
