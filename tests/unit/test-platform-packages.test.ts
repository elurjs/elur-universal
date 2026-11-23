// ADR-0223 — distribución modular por plataforma (`elur create` ligero +
// `elur add <android|linux|windows>` + lockstep de versiones + binarios
// prebuilt filtrados por os/cpu).
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
    existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    findLinuxHostBin,
    findWindowsHostBin,
    isPlatformInstalled,
} from "../../cli/lib-platforms.mjs";

const ROOT = join(__dirname, "../..");
const ELUR_CLI = join(ROOT, "cli/elur.mjs");

describe("paquetes modulares por plataforma (ADR-0223)", () => {
    const tempDirs: string[] = [];
    afterEach(() => {
        for (const d of tempDirs.splice(0)) {
            rmSync(d, { recursive: true, force: true });
        }
    });

    it("mantiene versión en lockstep y @elurjs/universal sin dependencias nativas pesadas", () => {
        const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
        const v = rootPkg.version;
        expect(v).toMatch(/^\d+\.\d+\.\d+/);

        expect(rootPkg.dependencies["hermes-compiler"]).toBeUndefined();
        expect(rootPkg.optionalDependencies?.["hermes-compiler"]).toBeUndefined();
        expect(rootPkg.dependencies["@babel/core"]).toBeUndefined();
        expect(rootPkg.files).not.toContain("examples");
        expect(rootPkg.files).not.toContain("targets/windows");
        expect(rootPkg.files).not.toContain("targets/linux");

        for (const name of ["android", "linux", "linux-x64", "windows", "windows-x64"]) {
            const p = JSON.parse(
                readFileSync(join(ROOT, "packages", name, "package.json"), "utf8"),
            );
            expect(p.name).toBe(`@elurjs/${name}`);
            expect(p.version).toBe(v);
            if (p.peerDependencies?.["@elurjs/universal"]) {
                expect(p.peerDependencies["@elurjs/universal"]).toBe(v);
            }
        }

        const linuxBinPkg = JSON.parse(
            readFileSync(join(ROOT, "packages/linux-x64/package.json"), "utf8"),
        );
        expect(linuxBinPkg.os).toEqual(["linux"]);
        expect(linuxBinPkg.cpu).toEqual(["x64"]);

        const winBinPkg = JSON.parse(
            readFileSync(join(ROOT, "packages/windows-x64/package.json"), "utf8"),
        );
        expect(winBinPkg.os).toEqual(["win32"]);
        expect(winBinPkg.cpu).toEqual(["x64"]);
    });

    it("create genera scaffold limpio (solo web) y elur add habilita windows/linux/android", () => {
        const tmp = mkdtempSync(join(tmpdir(), "elur-mod-"));
        tempDirs.push(tmp);
        const appDir = join(tmp, "mi-app");

        const cr = spawnSync("bun", [
            ELUR_CLI, "create", appDir, "--name", "Pet Rutine", "--id", "com.pet.app", "--scheme", "petrutine",
        ], { cwd: ROOT, encoding: "utf8" });
        expect(cr.status).toBe(0);

        expect(existsSync(join(appDir, "targets/android"))).toBe(false);
        const pkg0 = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
        expect(pkg0.scripts.dev).toBeDefined();
        expect(pkg0.scripts["build:web"]).toBeDefined();
        expect(pkg0.scripts["dev:windows"]).toBeUndefined();
        expect(pkg0.scripts["dev:android"]).toBeUndefined();
        expect(pkg0.scripts["dev:linux"]).toBeUndefined();

        expect(isPlatformInstalled("web", appDir, ROOT)).toBe(true);
        expect(isPlatformInstalled("windows", appDir, ROOT)).toBe(false);
        expect(isPlatformInstalled("android", appDir, ROOT)).toBe(false);

        const failBuild = spawnSync("bun", [
            ELUR_CLI, "build", "--target", "windows", "--app", "src/entry.ts",
        ], { cwd: appDir, encoding: "utf8" });
        expect(failBuild.status).not.toBe(0);
        expect(failBuild.stderr).toContain("elur add windows");

        const addWin = spawnSync("bun", [
            ELUR_CLI, "add", "windows", "linux", "--local", "--no-install",
        ], { cwd: appDir, encoding: "utf8" });
        expect(addWin.status).toBe(0);

        const pkg1 = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
        expect(pkg1.scripts["dev:windows"]).toContain("--target windows");
        expect(pkg1.scripts["build:windows"]).toContain("--target windows");
        expect(pkg1.scripts["dev:linux"]).toContain("--target linux");
        expect(pkg1.devDependencies["@elurjs/windows"]).toContain("packages/windows");
        expect(pkg1.devDependencies["@elurjs/linux"]).toContain("packages/linux");

        const addAndroid = spawnSync("bun", [
            ELUR_CLI, "add", "android", "--local", "--no-install",
        ], { cwd: appDir, encoding: "utf8" });
        expect(addAndroid.status).toBe(0);
        expect(existsSync(join(appDir, "targets/android/app/build.gradle.kts"))).toBe(true);
        const kts = readFileSync(join(appDir, "targets/android/app/build.gradle.kts"), "utf8");
        expect(kts).toContain('applicationId = "com.pet.app"');
    });

    it("resuelve binarios prebuilt @elurjs/{windows,linux}-x64 en node_modules del consumidor", () => {
        const tmp = mkdtempSync(join(tmpdir(), "elur-pb-"));
        tempDirs.push(tmp);
        writeFileSync(join(tmp, "package.json"), '{"name":"t","private":true}\n');

        const winPkgDir = join(tmp, "node_modules/@elurjs/windows-x64");
        mkdirSync(join(winPkgDir, "bin"), { recursive: true });
        writeFileSync(join(winPkgDir, "package.json"), '{"name":"@elurjs/windows-x64","version":"0.2.0"}\n');
        const fakeExe = join(winPkgDir, "bin/elur-windows.exe");
        writeFileSync(fakeExe, "MZ");

        const linPkgDir = join(tmp, "node_modules/@elurjs/linux-x64");
        mkdirSync(join(linPkgDir, "bin"), { recursive: true });
        writeFileSync(join(linPkgDir, "package.json"), '{"name":"@elurjs/linux-x64","version":"0.2.0"}\n');
        const fakeLin = join(linPkgDir, "bin/elur-linux");
        writeFileSync(fakeLin, "#!/bin/sh\n");

        expect(findWindowsHostBin(tmp, ROOT)).toBe(fakeExe);
        expect(findLinuxHostBin(tmp, ROOT)).toBe(fakeLin);
    });
});
