// @elurjs/location — ciclo del cliente sobre el runtime web real
// (createWebModuleRuntime = mismo wire que el bridge Android):
// negotiate → locate → fix / permission_denied / unavailable.

import { describe, expect, it } from "vitest";
import { createWebModuleRuntime, unregisterWebModule } from "../../src/native/webModule";
import { locationModuleDef, locate } from "../../packages/location/src/index";
import "@elurjs/location/web";

declare const navigator: { geolocation?: unknown };

function fakeGeo(
    impl: (
        ok: (pos: { coords: { latitude: number; longitude: number; accuracy: number | null } }) => void,
        err: (e: { code: number }) => void,
    ) => void,
) {
    Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: { getCurrentPosition: impl },
    });
}

describe("@elurjs/location", () => {
    it("devuelve el fix del geolocation del navegador", async () => {
        fakeGeo((ok) => ok({ coords: { latitude: 4.6, longitude: -74.1, accuracy: 30 } }));
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [locationModuleDef] });
        expect(neg.ok).toBe(true);
        const r = await locate(neg.handles["location"]);
        expect(r).toEqual({ lat: 4.6, lng: -74.1, accuracy: 30 });
    });

    it("mapea PERMISSION_DENIED (1) → 'denied'", async () => {
        fakeGeo((_ok, err) => err({ code: 1 }));
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [locationModuleDef] });
        expect(await locate(neg.handles["location"])).toBe("denied");
    });

    it("sin navigator.geolocation → 'unavailable'", async () => {
        Object.defineProperty(navigator, "geolocation", {
            configurable: true,
            value: undefined,
        });
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [locationModuleDef] });
        expect(await locate(neg.handles["location"])).toBe("unavailable");
    });

    it("módulo no negociado → null (sentinel no explota)", async () => {
        expect(await locate(null)).toBe(null);
    });

    it("impl ausente → required missing (sentinel) y locate() = null", async () => {
        // Vitest aísla cada archivo — el unregister no contamina otros
        // tests; web.ts re-registra su impl por módulo de entorno.
        unregisterWebModule("location");
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [locationModuleDef] });
        expect(neg.ok).toBe(false);
        expect(await locate(neg.handles["location"])).toBe(null);
    });
});
