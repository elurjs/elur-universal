// tests/unit/test-i18n.test.ts — U20: el formateador DOM-free del perfil
// reproduce exactamente tests/i18n/corpus.json (referencia ECMA-402 de
// V8-Intl). El corpus es el contrato: si Intl de otra versión discrepa,
// el corpus congelado manda — igualdad garantizada entre engines por
// construcción (mismo JS, mismos datos).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createI18n, matchLocale, LOCALE_DATA } from "../../src/i18n/index";
import { formatNumber, formatDate, selectPlural } from "../../src/i18n/format";
import { formatMessage } from "../../src/i18n/messages";

const root = resolve(__dirname, "../..");
const corpus = JSON.parse(readFileSync(join(root, "tests/i18n/corpus.json"), "utf8"));
const EPOCH: number = corpus.epochMs;

describe("U20 — corpus i18n: salida idéntica a la referencia Intl", () => {
    for (const [locale, cases] of Object.entries(corpus.locales) as [string, Record<string, string>][]) {
        it(`${locale}: ${Object.keys(cases).length} casos`, () => {
            const ld = LOCALE_DATA[locale];
            for (const [key, want] of Object.entries(cases)) {
                const [kind, a, b] = key.split(":");
                let got: string;
                if (kind === "num") got = formatNumber(parseFloat(a), ld);
                else if (kind === "pct") got = formatNumber(parseFloat(a), ld, { style: "percent" });
                else if (kind === "cur") got = formatNumber(parseFloat(b), ld, { style: "currency", currency: a });
                else if (kind === "date") got = formatDate(EPOCH, ld, { dateStyle: a as "short" });
                else if (kind === "time") got = formatDate(EPOCH, ld, { timeStyle: "short" });
                else got = selectPlural(parseFloat(a), ld); // plural
                expect(got, `${locale} ${key}`).toBe(want);
            }
        });
    }
});

describe("U20 — createI18n: mensajes, matching y dirección", () => {
    const messages = {
        "es-ES": {
            items: "{n, plural, one{# ítem} other{# ítems}}",
            total: "Total: {price, number, currency}",
            who: "{g, select, f{Ella} m{Él} other{Elle}} tiene {n} años",
        },
        "en-US": { items: "{n, plural, one{# item} other{# items}}" },
    };

    it("negotiate: preferencia del host → locale del perfil", () => {
        expect(matchLocale(["es-MX", "en"], "en-US")).toBe("es-ES");
        expect(matchLocale(["fr", "ar"], "en-US")).toBe("ar-EG");
        expect(matchLocale(["fr"], "en-US")).toBe("en-US");
        const i = createI18n({ requested: ["es-MX"], messages });
        expect(i.locale()).toBe("es-ES");
    });

    it("plural dentro del mensaje por locale", () => {
        const es = createI18n({ requested: ["es"], messages });
        expect(es.t("items", { n: 1 })).toBe("1 ítem");
        expect(es.t("items", { n: 5 })).toBe("5 ítems");
        const ar = createI18n({ requested: ["ar"], messages });
        // Sin tabla ar → fallback a en-US renderizada con dígitos del
        // locale activo (contrato: mensaje fallback + formato del locale).
        expect(ar.t("items", { n: 0 })).toBe("٠ items");
        const en = createI18n({ requested: ["en"], messages });
        expect(en.t("items", { n: 2 })).toBe("2 items");
    });

    it("select e interpolación con formatos", () => {
        const es = createI18n({ requested: ["es"], messages });
        expect(es.t("who", { g: "f", n: 7 })).toBe("Ella tiene 7 años");
        // es minGroup=2: 1234 no se agrupa — igual que corpus cur:EUR.
        expect(es.t("total", { price: 1234.5 })).toBe("Total: 1234,50\u00A0\u20AC");
    });

    it("dir y plural directos", () => {
        expect(createI18n({ requested: ["ar-EG"] }).dir()).toBe("rtl");
        expect(createI18n({ requested: ["en"] }).dir()).toBe("ltr");
        expect(createI18n({ requested: ["ar"] }).plural(2)).toBe("two");
    });

    it("tzOffsetMinutes desplaza la hora civil", () => {
        const i = createI18n({ requested: ["en"], tzOffsetMinutes: 120 });
        expect(i.date(EPOCH, { timeStyle: "short" })).toBe("4:30 PM");
        const utc = createI18n({ requested: ["en"], tzOffsetMinutes: 0 });
        expect(utc.date(EPOCH, { timeStyle: "short" })).toBe("2:30 PM");
    });

    it("mensaje desconocido → id; '' escapa apóstrofo", () => {
        const i = createI18n({ requested: ["en"], messages });
        expect(i.t("missing")).toBe("missing");
        expect(formatMessage("don''t", {}, { number: String, date: String, plural: String }, LOCALE_DATA["en-US"]))
            .toBe("don't");
    });
});
