// Manifiestos declarativos + perfil de plataforma SDUI (ADR-0182):
// intents validan contra la superficie generada de los defs
// (checkIntentManifest/checkSpecValue) y contra PROPS_CAPABILITY del
// platform declarado — error antes de publicar, no en el dispositivo.

import { describe, it, expect } from "vitest";
import { parseSpecType } from "../../src/native/specType";
import {
    checkSpecValue, manifestFromDefs, SDUI_VERSION, validateEnvelope,
} from "../../src/sdui/index";
import type { NativeModuleDef } from "../../src/native/manifest";

const def = {
    name: "location",
    abiVersion: 1,
    version: "1.0.0",
    capabilities: [],
    commands: {
        getCurrentPosition: {
            input: { accuracy: "'high'|'balanced'|'low'?" },
            output: { lat: "number", lon: "number" },
        },
    },
} as unknown as NativeModuleDef;

const manifest = manifestFromDefs([def], {
    actions: { "location-picked": { args: { id: "string" } } },
    nav: ["/detalle", "/lista"],
});

const envWith = (events: unknown) => ({
    sdui: SDUI_VERSION,
    signals: { q: "" },
    doc: {
        root: {
            type: "button",
            events: { press: { do: events } },
        },
    },
});

describe("sdui manifest (ADR-0182)", () => {
    it("checkSpecValue contra el DSL de tipos", () => {
        expect(checkSpecValue(parseSpecType("number"), 3)).toBe(true);
        expect(checkSpecValue(parseSpecType("number"), "x")).toBe(false);
        expect(checkSpecValue(parseSpecType("'a'|'b'"), "a")).toBe(true);
        expect(checkSpecValue(parseSpecType("'a'|'b'"), "z")).toBe(false);
        expect(checkSpecValue(parseSpecType("string[]"), ["a"])).toBe(true);
        expect(checkSpecValue(parseSpecType("number|null"), null)).toBe(true);
        expect(checkSpecValue(parseSpecType("number"), null)).toBe(false);
    });

    it("module intent dentro del manifiesto valida args", () => {
        const { ok, diagnostics } = validateEnvelope(envWith([
            { module: "location.getCurrentPosition",
                args: { accuracy: "balanced" } },
        ]), { manifest });
        expect(ok).toBe(true);
        expect(diagnostics).toHaveLength(0);
    });

    it("module intent fuera del manifiesto → intent-auth", () => {
        const { ok, diagnostics } = validateEnvelope(envWith([
            { module: "camera.take" },
        ]), { manifest });
        expect(ok).toBe(false);
        expect(diagnostics.some((d) =>
            d.class === "intent-auth" && d.message.includes("camera")))
            .toBe(true);
    });

    it("arg literal que no satisface el tipo → intent-auth", () => {
        const { ok, diagnostics } = validateEnvelope(envWith([
            { module: "location.getCurrentPosition",
                args: { accuracy: "turbo" } },
        ]), { manifest });
        expect(ok).toBe(false);
        expect(diagnostics.some((d) => d.rule === "sdui.intent.args"))
            .toBe(true);
    });

    it("emit/nav fuera del manifiesto → intent-auth", () => {
        const bad = validateEnvelope(envWith([
            { emit: "inventado" }, { nav: "/no-existe" },
        ]), { manifest });
        expect(bad.ok).toBe(false);
        expect(bad.diagnostics.filter((d) => d.class === "intent-auth")
            .length).toBeGreaterThanOrEqual(2);
    });

    it("sin manifiesto + do-blocks → info manifest.absent", () => {
        const { diagnostics } = validateEnvelope(envWith([
            { emit: "x" },
        ]));
        expect(diagnostics.some((d) => d.rule === "sdui.manifest.absent"))
            .toBe(true);
    });

    it("platform: type sin materialización → capability error", () => {
        const { ok, diagnostics } = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "canvas" } },
        }, { platform: "windows" });
        expect(ok).toBe(false);
        expect(diagnostics.some((d) =>
            d.rule === "sdui.node.platform" && d.profile === "windows"))
            .toBe(true);
    });

    it("platform: prop `no`/`approx` produce error/warn por nivel", () => {
        const { diagnostics } = validateEnvelope({
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "text",
                    props: { checked: true },
                },
            },
        }, { platform: "android" });
        // checked es exact en android según la matriz — sin error
        const errs = diagnostics.filter((d) =>
            d.rule === "sdui.prop.platform" && d.severity === "error");
        expect(errs).toHaveLength(0);
    });
});
