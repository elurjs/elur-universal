#!/usr/bin/env node
// gen-i18n-corpus.mjs — regenera tests/i18n/corpus.json con el Intl del
// runtime que lo ejecuta (Node/Bun = V8 ICU completo) como referencia
// ECMA-402 del perfil i18n (U20/ADR-0074).
//
// El corpus es el CONTRATO congelado: los formatos esperados se fijan
// aquí y tests/unit + parity + TCK verifican que el formateador DOM-free
// del framework produce exactamente estos strings en todos los motores.
// Regenerar tras cambiar el perfil (locales/estilos/datos) es un cambio
// de contrato → bump de I18N_PROFILE_VERSION + revisar diffs.
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "tests/i18n/corpus.json");

const LOCALES = ["en-US", "es-ES", "ar-EG"];
const EPOCH = Date.UTC(2026, 8, 25, 14, 30, 45); // 2026-09-25 14:30:45 UTC (viernes)
const NUMBERS = [1234567.891, -1234.5, 0.5];
const PLURALS = [0, 1, 2, 3, 5, 11, 100];

const corpus = {
    generatedBy: "gen-i18n-corpus.mjs — Intl del runtime (referencia ECMA-402)",
    profileVersion: 1,
    epochMs: EPOCH,
    locales: {},
};

for (const locale of LOCALES) {
    const o = {};
    for (const v of NUMBERS) {
        o[`num:${v}`] = new Intl.NumberFormat(locale).format(v);
    }
    o["pct:0.123"] = new Intl.NumberFormat(locale, { style: "percent" }).format(0.123);
    o["cur:EUR:1234.5"] = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(1234.5);
    for (const s of ["short", "medium", "long", "full"]) {
        o[`date:${s}`] = new Intl.DateTimeFormat(locale, { dateStyle: s, timeZone: "UTC" }).format(EPOCH);
    }
    o["time:short"] = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }).format(EPOCH);
    const pr = new Intl.PluralRules(locale);
    for (const n of PLURALS) o[`plural:${n}`] = pr.select(n);
    corpus.locales[locale] = o;
}

writeFileSync(OUT, JSON.stringify(corpus, null, 2) + "\n");
console.log(`[i18n-corpus] ${OUT} — ${LOCALES.length} locales × ${Object.keys(corpus.locales[LOCALES[0]]).length} casos`);
