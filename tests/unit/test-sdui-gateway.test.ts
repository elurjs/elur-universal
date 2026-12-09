// @vitest-environment jsdom
// Gateway SDUI (ADR-0182 §P1): serveEnvelope negocia el modo por perfil
// — live si el cliente habla el dialecto, static si solo conoce IR
// plano, rechazo si el IR no coincide. applyPlatformFallbacks sustituye
// sub-árboles sin materialización por su `fallback` declarado.

import { describe, it, expect } from "vitest";
import { IR_VERSION } from "../../src/ir/schema";
import {
    applyPlatformFallbacks, manifestDigest, profileFromRuntime,
    SDUI_VERSION, serveEnvelope,
    type SduiEnvelope, type SduiManifest, type SduiProfile,
} from "../../src/sdui/index";
import type { SduiError } from "../../src/sdui/index";

const PROFILE = (over?: Partial<SduiProfile>): SduiProfile => ({
    platform: "web", ir: IR_VERSION, sdui: SDUI_VERSION, ...over,
});

const diags = (e: unknown) => (e as SduiError).diagnostics;

describe("sdui gateway (ADR-0182 P1)", () => {
    it("perfil con dialecto → live: envelope viaja tal cual", () => {
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            signals: { on: true },
            doc: {
                root: {
                    type: "column",
                    children: [{
                        when: { ref: "on" },
                        then: { type: "text", text: "si" },
                    }],
                },
            },
        };
        const r = serveEnvelope(env, PROFILE());
        expect(r.mode).toBe("live");
        if (r.mode === "live") {
            expect(r.envelope.doc.root?.children?.[0].when).toBeDefined();
        }
    });

    it("perfil plano (sin sdui) + doc estático → IR plano", () => {
        const r = serveEnvelope({
            sdui: SDUI_VERSION,
            signals: { name: "marea" },
            doc: {
                root: {
                    type: "text",
                    text: { expr: { concat: ["hola ", { ref: "name" }] } },
                },
            },
        }, PROFILE({ sdui: undefined }));
        expect(r.mode).toBe("static");
        if (r.mode === "static") {
            expect(r.document.irVersion).toBe(IR_VERSION);
            expect(r.document.root.text).toBe("hola marea");
        }
    });

    it("perfil plano + do-blocks → rechazo intents (no IR mudo)", () => {
        expect(() => serveEnvelope({
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "button",
                    events: { press: { do: [{ emit: "x" }] } },
                },
            },
        }, PROFILE({ sdui: undefined }))).toThrowError(/intents/);
        try {
            serveEnvelope({
                sdui: SDUI_VERSION,
                doc: {
                    root: {
                        type: "button",
                        events: { press: { do: [{ emit: "x" }] } },
                    },
                },
            }, PROFILE({ sdui: undefined }));
        } catch (e) {
            expect(diags(e).some((d) => d.rule === "sdui.gateway.intents"))
                .toBe(true);
        }
    });

    it("perfil plano + events:{handler} → servible (registry cliente)", () => {
        const r = serveEnvelope({
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "button",
                    events: { press: { handler: "openMap" } },
                },
            },
        }, PROFILE({ sdui: undefined }));
        expect(r.mode).toBe("static");
    });

    it("ir futuro → rechazo de versión; ir<9 → missing downlevel", () => {
        try {
            serveEnvelope({
                sdui: SDUI_VERSION,
                doc: { root: { type: "text", text: "x" } },
            }, PROFILE({ sdui: undefined, ir: IR_VERSION + 1 }));
            expect.unreachable();
        } catch (e) {
            expect(diags(e).some((d) => d.rule === "sdui.gateway.version"))
                .toBe(true);
        }
        // ir=8 ahora es servible por la cadena completa (9→8 existe).
        const r8 = serveEnvelope({
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "x" } },
        }, PROFILE({ sdui: undefined, ir: 8 }));
        expect(r8.mode).toBe("static");
        if (r8.mode === "static") expect(r8.document.irVersion).toBe(8);
        // ir=0 — bajo el piso del contrato → rechazo.
        try {
            serveEnvelope({
                sdui: SDUI_VERSION,
                doc: { root: { type: "text", text: "x" } },
            }, PROFILE({ sdui: undefined, ir: 0 }));
            expect.unreachable();
        } catch (e) {
            expect(diags(e).some(
                (d) => d.rule === "sdui.downlevel.version")).toBe(true);
        }
    });

    it("fallback: canvas en windows sirve el sub-árbol declarado", () => {
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            doc: {
                root: {
                    type: "canvas",
                    fallback: { type: "text", text: "mapa no disponible" },
                },
            },
        };
        const r = serveEnvelope(env, PROFILE({ platform: "windows" }));
        expect(r.mode).toBe("live");
        if (r.mode === "live") {
            expect(r.envelope.doc.root?.type).toBe("text");
            expect(r.envelope.doc.root?.text).toBe("mapa no disponible");
        }
    });

    it("fallback ausente en plataforma sin materialización → error", () => {
        try {
            serveEnvelope({
                sdui: SDUI_VERSION,
                doc: { root: { type: "canvas" } },
            }, PROFILE({ platform: "windows" }));
            expect.unreachable();
        } catch (e) {
            expect(diags(e).some((d) => d.rule === "sdui.node.platform"))
                .toBe(true);
        }
    });

    it("applyPlatformFallbacks recorre wrappers y children", () => {
        const n = applyPlatformFallbacks({
            type: "column",
            children: [
                { type: "canvas", fallback: { type: "text", text: "fb" } },
                {
                    when: { lit: true },
                    then: { type: "canvas", fallback: { type: "row" } },
                },
            ],
        }, "windows");
        expect(n.children?.[0].type).toBe("text");
        expect(n.children?.[1].then?.type).toBe("row");
    });

    it("manifestDigest es estable e ignora orden de claves", () => {
        const a = manifestDigest({
            modules: { m: { c: { input: {}, output: {} } } },
            nav: ["/a"],
        });
        const b = manifestDigest({
            nav: ["/a"],
            modules: { m: { c: { output: {}, input: {} } } },
        });
        expect(a).toBe(b);
        expect(a).toMatch(/^[0-9a-f]{8}$/);
        const c = manifestDigest({ nav: ["/b"] });
        expect(c).not.toBe(a);
    });

    it("profileFromRuntime mapea descriptor → perfil con digest", () => {
        const manifest: SduiManifest = { nav: ["/home"] };
        const { profile, diagnostics } = profileFromRuntime(
            { platform: "android", ir: IR_VERSION, sdui: SDUI_VERSION },
            { manifest },
        );
        expect(diagnostics).toHaveLength(0);
        expect(profile).toEqual({
            platform: "android", ir: IR_VERSION, sdui: SDUI_VERSION,
            manifest: manifestDigest(manifest),
        });
    });

    it("profileFromRuntime rechaza plataforma sin columna en la matriz",
        () => {
            const { profile, diagnostics } = profileFromRuntime(
                { platform: "node", ir: IR_VERSION });
            expect(profile).toBeNull();
            expect(diagnostics[0].rule).toBe("sdui.profile.platform");
        });

    it("digest del perfil ≠ manifiesto de autorización → warn", () => {
        const manifest: SduiManifest = {
            modules: { kv: { get: { input: {}, output: {} } } },
            nav: ["/home"],
        };
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            doc: { root: { type: "text", text: "hola" } },
        };
        const r = serveEnvelope(
            env, PROFILE({ manifest: "deadbeef" }),
            { manifest });
        expect(r.diagnostics.some(
            (d) => d.rule === "sdui.gateway.manifest" &&
                d.severity === "warn")).toBe(true);
        // Digest coincidente: sin warn.
        const r2 = serveEnvelope(
            env,
            PROFILE({ manifest: manifestDigest(manifest) }),
            { manifest });
        expect(r2.diagnostics.some(
            (d) => d.rule === "sdui.gateway.manifest")).toBe(false);
    });
});
