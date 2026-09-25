// src/i18n/index.ts — servicio i18n del perfil (U20/ADR-0074)
//
// COLOCACIÓN PROVISIONAL: i18n es capacidad de dominio, no de core —
// pendiente de extracción a paquete propio (@elurjs/i18n) cuando el
// contrato de plugins/módulos declarables por la app se defina e
// integre. Deuda documentada en docs/deuda/i18n-libreria-separada.md.
//
// CONTRATO I18N_PROFILE_VERSION 1 — capacidad i18n declarada:
//
//   const i18n = createI18n({
//     messages: { "es-ES": {items: "{n, plural, one{# ítem} other{# ítems}}"} },
//     requested: hostLocales,          // lista BCP-47 del host
//     fallbackLocale: "en-US",
//     tzOffsetMinutes: host.tzOffsetMinutes,  // offset local, 0 = UTC
//   });
//   i18n.locale()             → "es-ES"          (resuelto por matchLocale)
//   i18n.t("items", {n: 3})   → "3 ítems"
//   i18n.number(1234.5)       → "1.234,5"
//   i18n.date(ms, {dateStyle:"long"}) → "25 de septiembre de 2026"
//   i18n.plural(3)            → "other"          (categoría CLDR)
//   i18n.dir()                → "ltr" | "rtl"
//
// El formateo NO delega en Intl ni en el host: es JS puro sobre
// LOCALE_DATA → salida idéntica por locale en web, QuickJS y Hermes
// (gate: tests/i18n/corpus.json en unit + parity + TCK on-device).
// El host solo aporta `locales` (preferencia del sistema) y
// `tzOffsetMinutes` (zona) — dos datos, no semántica de formato.

import {
    LOCALE_DATA, LANG_ALIAS, I18N_PROFILE_VERSION,
    matchLocale, langDir,
} from "./data";
import type { LocaleData } from "./data";
import { formatNumber, formatDate, selectPlural } from "./format";
import type { NumberOpts, DateOpts } from "./format";
import { formatMessage } from "./messages";

export { LOCALE_DATA, I18N_PROFILE_VERSION, matchLocale, langDir };
export { formatNumber, formatDate, selectPlural } from "./format";
export { formatMessage, parseMessage } from "./messages";
export type { LocaleData, NumberOpts, DateOpts };
export type { PluralRule } from "./data";

/** Datos que solo el host conoce — no formateo, solo contexto. */
export interface I18nHostInfo {
    /** Preferencia de locale del sistema, BCP-47 en orden. */
    locales: string[];
    /** Minutos a sumar a UTC para la hora civil local. */
    tzOffsetMinutes: number;
}

export type MessageTable = Record<string, Record<string, string>>;

export interface I18n {
    /** Locale resuelto dentro del perfil. */
    locale(): string;
    /** Cambia el locale activo (ej. tras renegociar con el host). */
    setLocale(tag: string): void;
    /**
     * Aplica la info real del host cuando llega (async en embedded):
     * renegocia locale y fija el offset de zona. Idempotente.
     */
    setHostInfo(info: I18nHostInfo): void;
    /** Mensaje interpolado; id desconocido → devuelve el id. */
    t(id: string, params?: Record<string, unknown>): string;
    number(v: number, opts?: NumberOpts): string;
    /** ms epoch en UTC; el perfil aplica tzOffsetMinutes una vez. */
    date(ms: number, opts?: DateOpts): string;
    plural(n: number): string;
    dir(): "ltr" | "rtl";
}

export function createI18n(opts: {
    messages?: MessageTable;
    requested?: readonly string[];
    fallbackLocale?: string;
    tzOffsetMinutes?: number;
}): I18n {
    const messages = opts.messages ?? {};
    const fallback = opts.fallbackLocale ?? "en-US";
    let locale = matchLocale(opts.requested ?? [], fallback);
    let tz = opts.tzOffsetMinutes ?? 0;

    const ld = (): LocaleData => LOCALE_DATA[locale] ?? LOCALE_DATA[fallback];
    const fmt = {
        number: (v: number, style?: string) =>
            formatNumber(v, ld(), { style: style as NumberOpts["style"] }),
        date: (v: number, style?: string) =>
            formatDate(v, ld(), { dateStyle: style as DateOpts["dateStyle"], tzOffsetMinutes: tz }),
        plural: (n: number) => selectPlural(n, ld()),
    };

    return {
        locale: () => locale,
        setLocale(tag: string) {
            const hit = matchLocale([tag], locale);
            if (LOCALE_DATA[hit]) locale = hit;
        },
        setHostInfo(info: I18nHostInfo) {
            locale = matchLocale(info.locales, fallback);
            tz = info.tzOffsetMinutes;
        },
        t(id, params = {}) {
            const table = messages[locale] ?? messages[LANG_ALIAS[locale.split("-")[0]] ?? ""] ?? messages[fallback];
            const pat = table?.[id];
            return pat === undefined ? id : formatMessage(pat, params, fmt, ld());
        },
        number: (v, o) => formatNumber(v, ld(), o),
        date: (ms, o) => formatDate(ms, ld(), { tzOffsetMinutes: tz, ...o }),
        plural: (n) => selectPlural(n, ld()),
        dir: () => langDir(locale),
    };
}
