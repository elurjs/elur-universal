// elur.plugin.json — generación desde def, anti-deriva, well-formedness
// y capabilities duplicadas (ADR-0077 / §8.4/§14).
import { describe, expect, it } from "vitest";
import {
    checkDuplicateCapabilities,
    checkPluginManifestShape,
    defToPluginManifest,
    verifyPluginManifest,
} from "../../src/native/pluginManifest";
import { NATIVE_ABI_VERSION } from "../../src/native/manifest";
import type { NativeModuleDef } from "../../src/native/module";
import { i18nModuleDef } from "@elurjs/i18n";
import { stateModuleDef } from "../../src/app/state";

const cameraDef: NativeModuleDef = {
    name: "camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "0.1.0",
    capabilities: ["elur.camera", "elur.camera.preview", "elur.shared-memory"],
    platforms: ["android", "ios", "web"],
    permissions: [
        { id: "camera", required: true, android: "android.permission.CAMERA" },
    ],
    commands: {
        takePhoto: { input: { quality: "number" }, output: { path: "string" } },
    },
    hostObjects: {
        session: {
            props: { lens: "string" },
            methods: {
                focus: { input: { x: "number", y: "number" }, output: {} },
            },
            events: { focused: { class: "discrete" } },
        },
    },
    platformViews: {
        preview: { props: { torch: "boolean" } },
    },
    sharedMemory: {
        frame: { byteLength: "number", mode: "'plain'" },
    },
};

describe("defToPluginManifest", () => {
    it("proyecta el def completo al manifest", () => {
        const m = defToPluginManifest(cameraDef, { name: "@elurjs/camera" });
        expect(m).toEqual({
            name: "@elurjs/camera",
            moduleName: "camera",
            abiVersion: NATIVE_ABI_VERSION,
            version: "0.1.0",
            platforms: ["android", "ios", "web"],
            capabilities: ["elur.camera", "elur.camera.preview", "elur.shared-memory"],
            permissions: [{
                id: "camera",
                required: true,
                android: "android.permission.CAMERA",
            }],
            exports: {
                commands: ["takePhoto"],
                hostObjects: ["session"],
                platformViews: ["preview"],
                sharedMemory: ["frame"],
                types: [],
            },
        });
    });

    it("def sin platforms → todas las conocidas", () => {
        const def = {
            name: "x", abiVersion: NATIVE_ABI_VERSION, version: "1",
            capabilities: ["x"],
            commands: { ping: { input: {}, output: {} } },
        } as NativeModuleDef;
        const m = defToPluginManifest(def, { name: "@x/x" });
        expect(m.platforms).toEqual(
            ["android", "ios", "linux", "macos", "web", "windows"]);
    });

    it("def inválido no produce manifest (fail-loud)", () => {
        const bad = {
            name: "y", abiVersion: NATIVE_ABI_VERSION, version: "1",
            capabilities: [],
            commands: { ping: { input: {}, output: {} } },
        } as NativeModuleDef;
        expect(() => defToPluginManifest(bad, { name: "@y/y" }))
            .toThrow(/capabilities/);
    });

    it("fallback web del def viaja al manifest", () => {
        const def = {
            ...cameraDef, platforms: ["android", "web"],
            fallback: { web: "./camera.web.js" },
        };
        const m = defToPluginManifest(def, { name: "@elurjs/camera" });
        expect(m.fallback).toEqual({ web: "./camera.web.js" });
        expect(m.platforms).toEqual(["android", "web"]);
        expect(verifyPluginManifest(m, def)).toEqual([]);
    });

    it("fallback.web sin 'web' en platforms es error del def", () => {
        expect(() => defToPluginManifest({
            ...cameraDef, platforms: ["android"],
            fallback: { web: "./camera.web.js" },
        }, { name: "@elurjs/camera" })).toThrow(/platforms/);
    });

    it("deriva de fallback.web se detecta", () => {
        const def = {
            ...cameraDef, platforms: ["android", "web"],
            fallback: { web: "./camera.web.js" },
        };
        const m = defToPluginManifest(def, { name: "@elurjs/camera" });
        m.fallback = { web: "./otro.js" };
        expect(verifyPluginManifest(m, def)).toEqual([
            expect.stringContaining("fallback.web"),
        ]);
    });

    it("i18nModuleDef genera manifest válido y en sync", () => {
        const m = defToPluginManifest(i18nModuleDef, { name: "@elurjs/i18n" });
        expect(m.moduleName).toBe("i18n");
        expect(m.platforms).toEqual(["android", "linux", "web"]);
        expect(m.fallback).toEqual({ web: "./src/web.ts" });
        expect(m.exports.commands).toEqual(["info"]);
        expect(verifyPluginManifest(m, i18nModuleDef)).toEqual([]);
        expect(checkPluginManifestShape(m)).toEqual([]);
    });
});

describe("verifyPluginManifest — anti-deriva", () => {
    const base = () => defToPluginManifest(cameraDef, { name: "@elurjs/camera" });

    it("manifest generado → cero deriva", () => {
        expect(verifyPluginManifest(base(), cameraDef)).toEqual([]);
    });

    it("abiVersion/versión/moduleName derivados → reportados", () => {
        const m = base();
        m.abiVersion = 2;
        m.version = "9.9.9";
        m.moduleName = "cam";
        const drift = verifyPluginManifest(m, cameraDef);
        expect(drift.some((d) =>
            /abiVersion 2 != /.test(d))).toBe(true);
        expect(drift.some((d) => /version/.test(d))).toBe(true);
        expect(drift.some((d) => /moduleName/.test(d))).toBe(true);
    });

    it("exports/commands derivados → reportados", () => {
        const m = base();
        m.exports.commands = ["takePhoto", "recordVideo"];
        const drift = verifyPluginManifest(m, cameraDef);
        expect(drift.some((d) => /exports\.commands/.test(d))).toBe(true);
    });

    it("capabilities y permissions derivados → reportados", () => {
        const m = base();
        m.capabilities = ["elur.camera"];
        m.permissions = [
            { id: "camera", required: true, android: "android.permission.CAMERA" },
            { id: "location", required: true },
        ];
        const drift = verifyPluginManifest(m, cameraDef);
        expect(drift.some((d) => /capabilities/.test(d))).toBe(true);
        expect(drift.some((d) => /permissions/.test(d))).toBe(true);
    });

    it("def nuevo campo exportable (hostObject) → deriva exports", () => {
        const m = base();
        const def2 = {
            ...cameraDef,
            hostObjects: { ...cameraDef.hostObjects, extra: { methods: {} } },
        };
        const drift = verifyPluginManifest(m, def2);
        expect(drift.some((d) => /exports\.hostObjects/.test(d))).toBe(true);
    });
});

describe("checkPluginManifestShape", () => {
    const base = () => defToPluginManifest(cameraDef, { name: "@elurjs/camera" });

    it("manifest válido → sin errores", () => {
        expect(checkPluginManifestShape(base())).toEqual([]);
    });

    it("plataforma fuera del vocabulario → error", () => {
        const m = base();
        m.platforms = ["android", "toaster"];
        expect(
            checkPluginManifestShape(m).some((e) => /toaster/.test(e)),
        ).toBe(true);
    });

    it("exports incompletos → error por campo", () => {
        const m = base();
        // @ts-expect-error exports mal formado
        m.exports = { commands: ["takePhoto"] };
        const errs = checkPluginManifestShape(m);
        expect(errs.some((e) => /exports\.hostObjects/.test(e))).toBe(true);
        expect(errs.some((e) => /exports\.sharedMemory/.test(e))).toBe(true);
    });

    it("manifest no-objeto → error único", () => {
        expect(checkPluginManifestShape("nope")).toEqual(["manifest no es un objeto"]);
    });
});

describe("checkDuplicateCapabilities", () => {
    it("dos paquetes reclamando la misma capability → duplicada", () => {
        const a = defToPluginManifest(cameraDef, { name: "@elurjs/camera" });
        const b = defToPluginManifest(
            { ...cameraDef, capabilities: ["elur.camera", "elur.shared-memory"] },
            { name: "@otro/cam" },
        );
        const dup = checkDuplicateCapabilities([a, b]);
        expect(dup["elur.camera"]).toEqual(["@elurjs/camera", "@otro/cam"]);
        expect(dup["elur.camera.preview"]).toBeUndefined();
    });

    it("defs internos sin solaparse → sin duplicadas", () => {
        const dup = checkDuplicateCapabilities([
            { name: "@elurjs/i18n", capabilities: i18nModuleDef.capabilities },
            { name: "@elurjs/state", capabilities: stateModuleDef.capabilities },
        ]);
        expect(dup).toEqual({});
    });
});
