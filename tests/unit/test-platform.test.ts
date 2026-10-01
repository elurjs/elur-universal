// ADR-0101/0102/0103 — Platform const de build, resolución de archivos
// por plataforma y artefactos de host generados (merge de manifest,
// sourceSets gestionados, ElurModuleRegistrar).
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Platform } from "../../src/platform";
import {
    generateAndroidModuleRegistrar,
    mergeAndroidManifestPermissions,
    mergeGradleModuleSources,
    PERMISSIONS_BLOCK_BEGIN,
    PERMISSIONS_BLOCK_END,
    SOURCES_BLOCK_BEGIN,
    SOURCES_BLOCK_END,
} from "../../src/native/hostArtifacts";
import { resolvePlatformFile } from "../../cli/platform-plugin.mjs";

describe("Platform (ADR-0101)", () => {
    it("OS resuelve a un nombre conocido del vocabulario", () => {
        expect(["android", "ios", "web", "desktop", "node"])
            .toContain(Platform.OS);
    });

    it("isX consistente con OS", () => {
        expect(Platform.isWeb).toBe(Platform.OS === "web");
        expect(Platform.isAndroid).toBe(Platform.OS === "android");
        expect(Platform.isNative).toBe(
            ["android", "ios", "desktop"].includes(Platform.OS));
    });

    it("select: clave de plataforma gana sobre native y default", () => {
        const r = Platform.select({
            android: "A", ios: "I", web: "W",
            native: "N", default: "D",
        });
        const expectFor: Record<string, string> = {
            android: "A", ios: "I", web: "W", desktop: "N", node: "D",
        };
        expect(r).toBe(expectFor[Platform.OS]);
    });

    it("select: sin clave y sin default → undefined (no lanza)", () => {
        expect(Platform.select({ android: 1 })).toBe(
            Platform.OS === "android" ? 1 : undefined);
    });
});

describe("resolvePlatformFile (ADR-0101)", () => {
    const dir = mkdtempSync(join(tmpdir(), "elur-platform-"));
    for (const f of [
        "mount.ts", "mount.android.ts", "mount.web.ts",
        "index.ts", "index.web.ts", "plain.ts",
    ]) writeFileSync(join(dir, f), "// fixture");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "mod.native.ts"), "// fixture");
    writeFileSync(join(dir, "sub", "mod.ts"), "// fixture");

    it("android: sibling .android gana sobre el base", () => {
        expect(resolvePlatformFile("./mount", dir, "android"))
            .toBe(join(dir, "mount.android.ts"));
    });

    it("web: sibling .web gana", () => {
        expect(resolvePlatformFile("./mount", dir, "web"))
            .toBe(join(dir, "mount.web.ts"));
    });

    it("android: .native es fallback tras .android", () => {
        expect(resolvePlatformFile("./sub/mod", dir, "android"))
            .toBe(join(dir, "sub", "mod.native.ts"));
        expect(resolvePlatformFile("./sub/mod", dir, "ios"))
            .toBe(join(dir, "sub", "mod.native.ts"));
    });

    it("sin variante → null (resolución normal)", () => {
        expect(resolvePlatformFile("./plain", dir, "android")).toBe(null);
        expect(resolvePlatformFile("./mount", dir, "node")).toBe(null);
    });

    it("extensión explícita = literal, sin sustitución (escape)", () => {
        expect(resolvePlatformFile("./index.js", dir, "web")).toBe(null);
        expect(resolvePlatformFile("./index.ts", dir, "web")).toBe(null);
    });
});

const MANIFEST = `<?xml version="1.0" encoding="utf-8" ?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:label="x">
    </application>
</manifest>
`;

describe("mergeAndroidManifestPermissions (ADR-0102)", () => {
    const perms = [
        { perm: "android.permission.CAMERA", pkg: "@elurjs/camera" },
        { perm: "android.permission.ACCESS_COARSE_LOCATION", pkg: "@elurjs/location" },
    ];

    it("inserta bloque gestionado antes de <application", () => {
        const out = mergeAndroidManifestPermissions(MANIFEST, perms);
        expect(out).toContain(PERMISSIONS_BLOCK_BEGIN);
        expect(out).toContain("android.permission.CAMERA");
        expect(out).toContain("android.permission.ACCESS_COARSE_LOCATION");
        expect(out.indexOf(PERMISSIONS_BLOCK_BEGIN))
            .toBeLessThan(out.indexOf("<application"));
        // procedencia por permiso
        expect(out).toContain("<!-- @elurjs/camera -->");
    });

    it("idempotente: re-merge produce el mismo xml", () => {
        const once = mergeAndroidManifestPermissions(MANIFEST, perms);
        const twice = mergeAndroidManifestPermissions(once, perms);
        expect(twice).toBe(once);
    });

    it("permiso ya declarado a mano no se duplica en el bloque", () => {
        const out = mergeAndroidManifestPermissions(MANIFEST, [
            ...perms, { perm: "android.permission.INTERNET", pkg: "@x" },
        ]);
        const count = out.split("android.permission.INTERNET").length - 1;
        expect(count).toBe(1);
        expect(out.split("BEGIN").length).toBeGreaterThan(0);
    });

    it("decls duplicadas entre paquetes → una sola línea", () => {
        const out = mergeAndroidManifestPermissions(MANIFEST, [
            { perm: "android.permission.CAMERA", pkg: "@a" },
            { perm: "android.permission.CAMERA", pkg: "@b" },
        ]);
        expect(out.split("android.permission.CAMERA").length - 1).toBe(1);
    });

    it("sin permisos y sin bloque → intacto; con bloque → se retira", () => {
        expect(mergeAndroidManifestPermissions(MANIFEST, []))
            .toBe(MANIFEST);
        const withBlock = mergeAndroidManifestPermissions(MANIFEST, perms);
        const removed = mergeAndroidManifestPermissions(withBlock, []);
        expect(removed).not.toContain(PERMISSIONS_BLOCK_END);
        expect(removed).toContain("android.permission.INTERNET");
    });
});

describe("generateAndroidModuleRegistrar (ADR-0103)", () => {
    it("emite una línea por binding, ordenada por FQN", () => {
        const src = generateAndroidModuleRegistrar([
            { className: "com.elurjs.location.ElurLocationModule" },
            { className: "com.elurjs.i18n.ElurI18nModule" },
        ]);
        expect(src).toContain("object ElurModuleRegistrar");
        const i18nIdx = src.indexOf("ElurI18nModule(activity)");
        const locIdx = src.indexOf("ElurLocationModule(activity)");
        expect(i18nIdx).toBeGreaterThan(-1);
        expect(i18nIdx).toBeLessThan(locIdx); // orden determinista
        expect(src).toContain("Generated by");
    });

    it("ctor application → activity.application", () => {
        const src = generateAndroidModuleRegistrar([
            { className: "x.AppModule", ctor: ["application"] },
        ]);
        expect(src).toContain("x.AppModule(activity.application)");
    });
});

const GRADLE = `android {
    sourceSets {
        named("main") {
            jniLibs.srcDir("src/main/cpp/hermes-libs")
            java.srcDir("../../packages/i18n/android/src/main/java")
        }
        named("test") {
            resources.srcDir("../../tests/wire")
        }
    }
}
`;

describe("mergeGradleModuleSources (ADR-0103)", () => {
    it("absorbe srcDirs de paquete al bloque gestionado en named(main)", () => {
        const out = mergeGradleModuleSources(GRADLE, [
            "../../packages/i18n/android/src/main/java",
            "../../packages/kv/android/src/main/java",
        ]);
        expect(out).toContain(SOURCES_BLOCK_BEGIN);
        expect(out).toContain('java.srcDir("../../packages/kv/android/src/main/java")');
        expect(out).toContain('jniLibs.srcDir("src/main/cpp/hermes-libs")');
        // el bloque queda dentro de named("main") — antes de su cierre
        const mainClose = out.indexOf('named("test")');
        expect(out.indexOf(SOURCES_BLOCK_END)).toBeLessThan(mainClose);
        // srcDir suelta absorbida — una sola ocurrencia
        expect(out.split("packages/i18n/android/src/main/java").length - 1)
            .toBe(1);
    });

    it("idempotente y sin bindings retira el bloque", () => {
        const once = mergeGradleModuleSources(GRADLE, ["../../x/android/src/main/java"]);
        expect(mergeGradleModuleSources(once, ["../../x/android/src/main/java"]))
            .toBe(once);
        expect(mergeGradleModuleSources(once, []))
            .not.toContain(SOURCES_BLOCK_END);
    });
});
