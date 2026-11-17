// Pruebas del servicio HTTP y fetch universal del Core:
// - ElurHeaders (case-insensitive, append, set, toRecord)
// - ElurRequest y ElurResponse (json, text, arrayBuffer, clone, Response.json)
// - universalFetch con resolución de rutas relativas vía setHttpBaseUrl
// - Cancelación en vuelo con AbortController / AbortSignal

import { describe, it, expect, afterEach } from "vitest";
import {
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    ElurAbortController,
    universalFetch,
    setHttpBaseUrl,
    setHttpAdapter,
} from "../../src";

afterEach(() => {
    setHttpBaseUrl(undefined);
    setHttpAdapter(undefined);
});

describe("HTTP y fetch universal del Core", () => {
    it("ElurHeaders normaliza claves case-insensitive y soporta append/set/toRecord", () => {
        const h = new ElurHeaders({ "Content-Type": "application/json" });
        h.append("X-Custom", "uno");
        h.append("x-custom", "dos");
        expect(h.get("content-type")).toBe("application/json");
        expect(h.get("X-CUSTOM")).toBe("uno, dos");
        expect(h.toRecord()).toEqual({
            "content-type": "application/json",
            "x-custom": "uno, dos",
        });
    });

    it("universalFetch resuelve rutas relativas contra baseUrl y parsea JSON/text", async () => {
        setHttpBaseUrl("https://api.elur.dev/v1/");
        let capturedUrl = "";
        let capturedMethod = "";
        setHttpAdapter(async (req) => {
            capturedUrl = req.url;
            capturedMethod = req.method;
            return {
                status: 201,
                body: JSON.stringify({ created: true, echo: req.body }),
                headers: { "content-type": "application/json" },
            };
        });

        const res = await universalFetch("items/42", {
            method: "post",
            body: JSON.stringify({ nombre: "Demo" }),
        });

        expect(capturedUrl).toBe("https://api.elur.dev/v1/items/42");
        expect(capturedMethod).toBe("POST");
        expect(res.status).toBe(201);
        expect(res.ok).toBe(true);

        const clone = res.clone();
        expect(await res.json()).toEqual({ created: true, echo: '{"nombre":"Demo"}' });
        expect(await clone.text()).toBe('{"created":true,"echo":"{\\"nombre\\":\\"Demo\\"}"}');
    });

    it("universalFetch rechaza inmediatamente cuando AbortSignal aborta en vuelo", async () => {
        setHttpBaseUrl("https://api.elur.dev");
        setHttpAdapter(
            () =>
                new Promise((resolve) => {
                    setTimeout(() => resolve({ status: 200, body: "tarde" }), 200);
                }),
        );

        const ac = new ElurAbortController();
        const p = universalFetch("/lento", { signal: ac.signal });
        ac.abort(new Error("Cancelado por timeout"));

        await expect(p).rejects.toThrow("Cancelado por timeout");
    });

    it("ElurResponse.json construye respuesta JSON con content-type por defecto", async () => {
        const r = ElurResponse.json({ ok: 1 }, { status: 200 });
        expect(r.headers.get("content-type")).toContain("application/json");
        expect(await r.json()).toEqual({ ok: 1 });
        const req = new ElurRequest("https://api.elur.dev/ping");
        expect(req.method).toBe("GET");
    });
});
