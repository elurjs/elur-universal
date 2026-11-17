// ADR-0209 — loader SPA por defecto de hosts embebidos: mismo contrato
// que web (GET endpoint?url=<entry>, !ok lanza) con `meta.dataPath`.

import { afterEach, describe, expect, it } from "vitest";
import { defaultEmbeddedLoadData } from "../../src/app/load-data";
import {
    setHttpAdapter, setHttpBaseUrl,
} from "../../src";

afterEach(() => {
    setHttpBaseUrl(undefined);
    setHttpAdapter(undefined);
});

function respond(status: number, body: unknown) {
    return {
        status,
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
    };
}

describe("defaultEmbeddedLoadData (ADR-0209)", () => {
    it("GET /__elur-js/data?url=<entry> y devuelve data", async () => {
        setHttpBaseUrl("https://api.elur.test");
        let captured = "";
        setHttpAdapter(async (req) => {
            captured = req.url;
            return respond(200, { data: { items: [1, 2] } });
        });

        const data = await defaultEmbeddedLoadData({
            url: "/productos?page=2",
        });
        expect(captured).toBe(
            "https://api.elur.test/__elur-js/data" +
            "?url=%2Fproductos%3Fpage%3D2");
        expect(data).toEqual({ items: [1, 2] });
    });

    it("dataPath de la ruta se respeta y conserva su query", async () => {
        setHttpBaseUrl("https://api.elur.test");
        let captured = "";
        setHttpAdapter(async (req) => {
            captured = req.url;
            return respond(200, { data: "ok" });
        });

        const data = await defaultEmbeddedLoadData({
            url: "/cuenta",
            dataPath: "/api/page-data?tenant=acme",
        });
        expect(captured).toBe(
            "https://api.elur.test/api/page-data?tenant=acme" +
            "&url=%2Fcuenta");
        expect(data).toBe("ok");
    });

    it("HTTP no-ok lanza con el status (V08, nunca silencio)", async () => {
        setHttpBaseUrl("https://api.elur.test");
        setHttpAdapter(async () => respond(503, { error: "down" }));
        await expect(defaultEmbeddedLoadData({ url: "/x" }))
            .rejects.toThrow("HTTP 503");
    });

    it("sin baseUrl la URL relativa falla con mensaje claro", async () => {
        setHttpBaseUrl(undefined);
        setHttpAdapter(async () => respond(200, { data: null }));
        await expect(defaultEmbeddedLoadData({ url: "/x" }))
            .rejects.toThrow("baseUrl");
    });
});
