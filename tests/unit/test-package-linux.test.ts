// ADR-0186 — packaging Linux fase 2: .deb/.rpm/flatpak sobre el
// AppDir autocontenido de cli/package-linux.mjs. El .deb se construye
// con dpkg-deb real; rpm/flatpak emiten receta + staging verificables
// por estructura (sin rpmbuild/flatpak-builder en el entorno).
// Corre solo donde existe el host compilado (targets/linux/build) —
// en CI sin él se salta declarado, nunca silencio.

import { describe, expect, it } from "vitest";
import { execSync, spawnSync } from "node:child_process";
import {
    existsSync, mkdtempSync, readFileSync, rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const ROOT = resolve(__dirname, "../..");
const HOST = join(ROOT, "targets/linux/build/elur-linux");
const BUNDLE = join(ROOT, "generated/elurMareas.js");
const SCRIPT = join(ROOT, "cli/package-linux.mjs");
const canRun = existsSync(HOST) && existsSync(BUNDLE);

describe.skipIf(!canRun)("package-linux fase 2 (ADR-0186)", () => {
    it("emite .deb construido + spec rpm + manifest flatpak", () => {
        const out = mkdtempSync(join(tmpdir(), "elur-pkg-"));
        try {
            const r = spawnSync("bun", [SCRIPT,
                "--app", "elurMareas.js", "--name", "pktest",
                "--title", "PKTest", "--version", "9.9.9",
                "--format", "deb,rpm,flatpak", "--out", out,
                "--no-appimage"],
                { encoding: "utf8", timeout: 120_000 });
            expect(r.status, r.stderr?.slice(-500)).toBe(0);

            // .deb real: control + árbol /opt + wrapper + desktop.
            const deb = join(out, "elur-pktest_9.9.9_amd64.deb");
            expect(existsSync(deb)).toBe(true);
            const info = spawnSync("dpkg-deb", ["-I", deb],
                { encoding: "utf8" }).stdout;
            expect(info).toContain("Package: elur-pktest");
            expect(info).toContain("Version: 9.9.9");
            const list = spawnSync("dpkg-deb", ["-c", deb],
                { encoding: "utf8" }).stdout;
            expect(list).toContain("opt/pktest/usr/bin/elur-linux");
            expect(list).toContain("opt/pktest/AppRun");
            expect(list).toContain("usr/bin/pktest");
            expect(list).toContain(
                "usr/share/applications/pktest.desktop");

            // .rpm: spec + staging tarball consistentes.
            const spec = readFileSync(
                join(out, "elur-pktest.spec"), "utf8");
            expect(spec).toContain("Version:        9.9.9");
            expect(spec).toContain("Source0:");
            expect(spec).toContain("/opt/pktest");
            expect(existsSync(
                join(out, "elur-pktest-9.9.9-staging.tar.gz")))
                .toBe(true);

            // Flatpak: manifest JSON válido apuntando al AppDir.
            const man = JSON.parse(readFileSync(
                join(out, "com.elur.PKTest.json"), "utf8"));
            expect(man["app-id"]).toBe("com.elur.PKTest");
            expect(man.command).toBe("pktest");
            const src = man.modules[0].sources[0];
            expect(src.type).toBe("dir");
            expect(existsSync(join(src.path, "AppRun"))).toBe(true);
        } finally {
            rmSync(out, { recursive: true, force: true });
        }
    }, 150_000);
});
