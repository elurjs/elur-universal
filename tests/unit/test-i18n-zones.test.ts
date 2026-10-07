// i18n: zonas con DST (ADR §3.12) + locale reactivo por signal.
import { describe, it, expect } from "vitest";
import { computed, effect } from "@elurjs/core/signals";
import {
    createI18nSync, zoneOffsetMinutes, ZONES, ZONE_RULES_VERSION,
} from "../../packages/i18n/src/index";

describe("zoneOffsetMinutes — reglas DST", () => {
    const JAN = Date.UTC(2026, 0, 15);   // invierno EU
    const JUL = Date.UTC(2026, 6, 15);   // verano EU
    it("UE: Madrid +60 invierno / +120 verano; Canarias 0/+60", () => {
        expect(zoneOffsetMinutes("Europe/Madrid", JAN)).toBe(60);
        expect(zoneOffsetMinutes("Europe/Madrid", JUL)).toBe(120);
        expect(zoneOffsetMinutes("Atlantic/Canary", JAN)).toBe(0);
        expect(zoneOffsetMinutes("Atlantic/Canary", JUL)).toBe(60);
    });
    it("borde de transición UE: último domingo de marzo/octubre 01:00 UTC", () => {
        // 2026: último domingo de marzo = 29, de octubre = 25.
        const on = Date.UTC(2026, 2, 29, 1);   // justo en el cambio
        expect(zoneOffsetMinutes("Europe/Madrid", on - 1)).toBe(60);
        expect(zoneOffsetMinutes("Europe/Madrid", on)).toBe(120);
        const off = Date.UTC(2026, 9, 25, 1);
        expect(zoneOffsetMinutes("Europe/Madrid", off - 1)).toBe(120);
        expect(zoneOffsetMinutes("Europe/Madrid", off)).toBe(60);
    });
    it("EE. UU.: New York -300 invierno / -240 verano", () => {
        expect(zoneOffsetMinutes("America/New_York", JAN)).toBe(-300);
        expect(zoneOffsetMinutes("America/New_York", JUL)).toBe(-240);
    });
    it("historia real: transiciones antes de la regla actual (EE.UU. pre-2007)", () => {
        // El 2006-11-01 Nueva York YA estaba en estándar: la regla
        // anterior terminaba el último domingo de octubre (oct 29),
        // no el primero de noviembre como la plantilla fija creería.
        expect(zoneOffsetMinutes("America/New_York", Date.UTC(2006, 10, 1))).toBe(-300);
        expect(zoneOffsetMinutes("America/New_York", Date.UTC(2006, 9, 28))).toBe(-240);
        // España sin DST actual hasta 1949: enero 1940 → +60 a secas.
        expect(zoneOffsetMinutes("Europe/Madrid", Date.UTC(1940, 0, 15))).toBe(60);
    });
    it("UTC fijo y zona desconocida → undefined", () => {
        expect(zoneOffsetMinutes("UTC", JUL)).toBe(0);
        expect(zoneOffsetMinutes("Mars/Olympus", JUL)).toBeUndefined();
        expect(ZONE_RULES_VERSION).toBe(2);
        expect(Object.keys(ZONES).length).toBeGreaterThan(5);
    });
});

describe("I18n.date({ zone }) — hora civil por zona", () => {
    const i18n = createI18nSync({ requested: ["en-US"], tzOffsetMinutes: 0 });
    const NOON_UTC_JUL = Date.UTC(2026, 6, 15, 12);
    it("la zona gana al tz de la instancia y aplica DST", () => {
        expect(i18n.date(NOON_UTC_JUL, { timeStyle: "short", zone: "Europe/Madrid" }))
            .toBe("2:00 PM");
        expect(i18n.date(NOON_UTC_JUL, { timeStyle: "short", zone: "America/New_York" }))
            .toBe("8:00 AM");
        expect(i18n.date(NOON_UTC_JUL, { timeStyle: "short" })).toBe("12:00 PM");
    });
    it("tzOffsetMinutes explícito gana a zone", () => {
        expect(i18n.date(NOON_UTC_JUL, {
            timeStyle: "short", zone: "Europe/Madrid", tzOffsetMinutes: -300,
        })).toBe("7:00 AM");
    });
    it("zona desconocida → desfase 0 (no lanza)", () => {
        expect(i18n.date(NOON_UTC_JUL, { timeStyle: "short", zone: "X/Y" }))
            .toBe("12:00 PM");
    });
});

describe("locale reactivo", () => {
    it("t() dentro de computed re-evalúa al setLocale", () => {
        const i = createI18nSync({
            messages: {
                "es-ES": { hi: "hola" },
                "en-US": { hi: "hello" },
            },
            requested: ["es-ES"],
            fallbackLocale: "en-US",
        });
        expect(i.locale()).toBe("es-ES");
        const text = computed(() => i.t("hi"));
        expect(text.value).toBe("hola");
        i.setLocale("en-US");
        expect(text.value).toBe("hello");
    });
    it("setHostInfo actualiza locale+tz reactivamente", () => {
        const i = createI18nSync({
            messages: { "en-US": { hi: "hello" }, "es-ES": { hi: "hola" } },
            requested: ["en-US"], fallbackLocale: "en-US",
        });
        const seen: string[] = [];
        effect(() => { seen.push(i.t("hi")); });
        i.setHostInfo({ locales: ["es-ES"], tzOffsetMinutes: 120 });
        expect(i.locale()).toBe("es-ES");
        expect(seen).toEqual(["hello", "hola"]);
    });
});
