// @vitest-environment jsdom
// Cliente SDUI (ADR-0182 §consumidor): fetchServed sobre transporte
// inyectable — etiqueta condicional (etag → 304 → notModified),
// frescura ttl (envelopeFresh) y rechazos tipados.

import { describe, it, expect } from "vitest";
import {
    envelopeFresh, fetchServed, materializeServed, SduiClientError,
    SDUI_VERSION, type SduiEnvelope, type SduiProfile,
} from "../../src/sdui/index";
import { IR_VERSION } from "../../src/ir/schema";
import type { HttpRequest, HttpResponse } from "../../src/sdui/httpModule";

const PROFILE: SduiProfile = {
    platform: "android", ir: IR_VERSION, sdui: SDUI_VERSION,
};

const ENV: SduiEnvelope = {
    sdui: SDUI_VERSION,
    etag: "doc@a41c",
    ttl: 300,
    signals: { n: 1 },
    doc: { root: { type: "text", text: "hola" } },
};

const t200 = (body: unknown) => (_req: HttpRequest): Promise<HttpResponse> =>
    Promise.resolve({ status: 200, body: JSON.stringify(body) });

describe("sdui client — etag/ttl (ADR-0182)", () => {
    it("etag del caller viaja en la petición", async () => {
        let seen: HttpRequest | null = null;
        const res = await fetchServed({
            url: "http://g", doc: "home", profile: PROFILE,
            etag: "doc@a41c",
            transport: (req) => {
                seen = req;
                return Promise.resolve({
                    status: 200,
                    body: JSON.stringify({ mode: "live", envelope: ENV }),
                });
            },
        });
        expect(JSON.parse(seen!.body!).etag).toBe("doc@a41c");
        expect(res.mode).toBe("live");
    });

    it("304 → mode:notModified (sin parse de cuerpo)", async () => {
        const res = await fetchServed({
            url: "http://g", doc: "home", profile: PROFILE,
            etag: "doc@a41c",
            transport: () => Promise.resolve({ status: 304, body: "" }),
        });
        expect(res.mode).toBe("notModified");
    });

    it("materializeServed sobre notModified → error tipado", () => {
        expect(() => materializeServed(
            { mode: "notModified", diagnostics: [] }))
            .toThrowError(SduiClientError);
        try {
            materializeServed({ mode: "notModified", diagnostics: [] });
            expect.unreachable();
        } catch (e) {
            expect((e as SduiClientError).diagnostics[0].rule)
                .toBe("sdui.client.notModified");
        }
    });

    it("envelopeFresh: ttl en segundos desde fetchedAt", () => {
        const t0 = 1_000_000;
        expect(envelopeFresh(ENV, t0, t0 + 299_000)).toBe(true);
        expect(envelopeFresh(ENV, t0, t0 + 300_000)).toBe(false);
        expect(envelopeFresh({ ...ENV, ttl: 0 }, t0, t0)).toBe(false);
        const sinTtl = { ...ENV } as SduiEnvelope;
        delete sinTtl.ttl;
        expect(envelopeFresh(sinTtl, t0, t0)).toBe(false);
    });

    it("transporte no-200 con diagnósticos los propaga", async () => {
        try {
            await fetchServed({
                url: "http://g", doc: "home", profile: PROFILE,
                transport: () => Promise.resolve({
                    status: 409,
                    body: JSON.stringify({
                        diagnostics: [{
                            rule: "sdui.gateway.version",
                            class: "capability", severity: "error",
                            message: "ir futuro",
                        }],
                    }),
                }),
            });
            expect.unreachable();
        } catch (e) {
            expect((e as SduiClientError).diagnostics[0].rule)
                .toBe("sdui.gateway.version");
        }
    });
});
