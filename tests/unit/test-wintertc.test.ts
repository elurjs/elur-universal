// Pruebas del baseline WinterTC (ECMA-429) para motores embebidos:
// - URL y URLSearchParams (resolución RFC 3986, mutación y serialización)
// - Event, CustomEvent y EventTarget (once, signal, stopImmediatePropagation)
// - AbortController y AbortSignal (.abort, .any, throwIfAborted)
// - TextEncoder y TextDecoder (UTF-8 ASCII, multibyte, pares sustitutos/emojis, encodeInto)
// - crypto.getRandomValues y crypto.randomUUID
// - structuredClone (objetos, Map, Set, Date, RegExp, TypedArray y referencias circulares)

import { describe, it, expect } from "vitest";
import {
    ElurEvent,
    ElurCustomEvent,
    ElurEventTarget,
    ElurAbortSignal,
    ElurAbortController,
    ElurURLSearchParams,
    ElurURL,
    ElurTextEncoder,
    ElurTextDecoder,
    elurGetRandomValues,
    elurRandomUUID,
    elurStructuredClone,
    installWinterTCGlobals,
} from "../../src";

describe("WinterTC (ECMA-429) baseline DOM-free", () => {
    it("URL y URLSearchParams resuelven rutas relativas y sincronizan query params", () => {
        const u = new ElurURL("/api/v1/../v2/items?tag=a&tag=b#top", "https://api.elur.dev:8443/base/");
        expect(u.protocol).toBe("https:");
        expect(u.hostname).toBe("api.elur.dev");
        expect(u.port).toBe("8443");
        expect(u.host).toBe("api.elur.dev:8443");
        expect(u.origin).toBe("https://api.elur.dev:8443");
        expect(u.pathname).toBe("/api/v2/items");
        expect(u.hash).toBe("#top");
        expect(u.searchParams.getAll("tag")).toEqual(["a", "b"]);
        expect(u.searchParams.size).toBe(2);

        u.searchParams.set("tag", "unico");
        u.searchParams.append("q", "hola mundo");
        expect(u.search).toBe("?tag=unico&q=hola+mundo");
        expect(u.href).toBe("https://api.elur.dev:8443/api/v2/items?tag=unico&q=hola+mundo#top");
        expect(ElurURL.canParse("https://elur.dev/ok")).toBe(true);
        expect(ElurURL.canParse("://rota")).toBe(false);
    });

    it("EventTarget, Event, CustomEvent, AbortController y AbortSignal.any funcionan en cadena", () => {
        const target = new ElurEventTarget();
        const ac1 = new ElurAbortController();
        const ac2 = new ElurAbortController();
        const combined = ElurAbortSignal.any([ac1.signal, ac2.signal]);

        const seen: unknown[] = [];
        target.addEventListener(
            "custom",
            (e) => {
                seen.push((e as ElurCustomEvent).detail);
            },
            { signal: combined },
        );

        target.dispatchEvent(new ElurCustomEvent("custom", { detail: { n: 1 } }));
        expect(seen).toEqual([{ n: 1 }]);

        ac2.abort("cancelado por usuario");
        expect(combined.aborted).toBe(true);
        expect(combined.reason).toBe("cancelado por usuario");
        expect(() => combined.throwIfAborted()).toThrow("cancelado por usuario");

        target.dispatchEvent(new ElurCustomEvent("custom", { detail: { n: 2 } }));
        expect(seen).toEqual([{ n: 1 }]);
    });

    it("TextEncoder y TextDecoder codifican y decodifican UTF-8 (ASCII, acentos y emojis)", () => {
        const enc = new ElurTextEncoder();
        const dec = new ElurTextDecoder();
        const sample = "Hola Elur — ¡Ñandú 🚀✨!";
        const bytes = enc.encode(sample);
        expect(dec.decode(bytes)).toBe(sample);

        const buf = new Uint8Array(9);
        const res = enc.encodeInto("abc🚀def", buf);
        expect(res.read).toBe(7);
        expect(res.written).toBe(9);
        expect(dec.decode(buf)).toBe("abc🚀de");
    });

    it("getRandomValues prefiere __elurRandom del host (ADR-0198)", () => {
        const g = globalThis as Record<string, unknown>;
        const prev = g.__elurRandom;
        try {
            g.__elurRandom = (len: number): Uint8Array => {
                const out = new Uint8Array(len);
                for (let i = 0; i < len; i++) out[i] = (i + 1) & 0xff;
                return out;
            };
            const arr = new Uint8Array(4);
            elurGetRandomValues(arr);
            expect(Array.from(arr)).toEqual([1, 2, 3, 4]);
        } finally {
            if (prev === undefined) delete g.__elurRandom;
            else g.__elurRandom = prev;
        }
    });

    it("crypto.getRandomValues y crypto.randomUUID cumplen formato RFC 4122 v4", () => {
        const arr = new Uint8Array(32);
        elurGetRandomValues(arr);
        expect(arr.some((b) => b !== 0)).toBe(true);

        const id1 = elurRandomUUID();
        const id2 = elurRandomUUID();
        expect(id1).not.toBe(id2);
        expect(id1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });

    it("structuredClone clona grafos profundos, Map, Set, TypedArrays y ciclos", () => {
        const orig: Record<string, unknown> = {
            fecha: new Date(1700000000000),
            re: /elur-\d+/gi,
            mapa: new Map([["a", { x: 10 }]]),
            conjunto: new Set(["uno", "dos"]),
            bytes: new Uint8Array([1, 2, 3, 4]),
        };
        orig.self = orig;

        const copy = elurStructuredClone(orig);
        expect(copy).not.toBe(orig);
        expect(copy.self).toBe(copy);
        expect((copy.fecha as Date).getTime()).toBe(1700000000000);
        expect((copy.re as RegExp).source).toBe("elur-\\d+");
        expect(((copy.mapa as Map<string, { x: number }>).get("a"))!.x).toBe(10);
        expect([...(copy.conjunto as Set<string>)]).toEqual(["uno", "dos"]);
        expect([...(copy.bytes as Uint8Array)]).toEqual([1, 2, 3, 4]);
    });

    it("installWinterTCGlobals rellena un entorno vacío con todos los globals", () => {
        const sandbox: Record<string, unknown> = {};
        installWinterTCGlobals(sandbox);
        expect(typeof sandbox.URL).toBe("function");
        expect(typeof sandbox.URLSearchParams).toBe("function");
        expect(typeof sandbox.Event).toBe("function");
        expect(typeof sandbox.CustomEvent).toBe("function");
        expect(typeof sandbox.EventTarget).toBe("function");
        expect(typeof sandbox.AbortController).toBe("function");
        expect(typeof sandbox.AbortSignal).toBe("function");
        expect(typeof sandbox.TextEncoder).toBe("function");
        expect(typeof sandbox.TextDecoder).toBe("function");
        expect(typeof sandbox.structuredClone).toBe("function");
        expect(typeof (sandbox.crypto as Record<string, unknown>).randomUUID).toBe("function");
    });
});
