// @elurjs/i18n — perfil i18n DOM-free (U20/ADR-0074). Paquete propio
// desde la extracción (ADR-0078): el framework transporta el canal de
// módulos; la negociación del locale/tz con el host es de esta
// librería, no del mount.
//
// CONTRATO I18N_PROFILE_VERSION 1 — capacidad i18n declarada:
//
//   // embedded — el módulo se declara y negocia por services.modules:
//   const mount = mountEmbeddedApp(app, {
//       modules: { optional: [i18nModuleDef] },
//   });
//   await mount.ready;
//   const i18n = await createI18n({
//       module: mount.modules["i18n"],   // handle vivo o sentinel
//       messages: { "es-ES": {items: "{n, plural, one{# ítem} other{# ítems}}"} },
//       fallbackLocale: "en-US",
//   });
//
//   // web — el entry aporta hostInfo (navigator/Date):
//   const i18n = await createI18n({ hostInfo, messages, fallbackLocale });
//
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
import type { ModuleEntry, ModuleHandle } from "../../../src/native/module";
import { declareModule, resolveModule } from "../../../src/native/module";
import { I18N_FALLBACK, I18N_MODULE, i18nModuleDef, queryHostInfo } from "./host";

export { LOCALE_DATA, I18N_PROFILE_VERSION, matchLocale, langDir };
export { formatNumber, formatDate, selectPlural } from "./format";
export { formatMessage, parseMessage } from "./messages";
export { I18N_MODULE, I18N_FALLBACK, i18nModuleDef, queryHostInfo } from "./host";
export type { LocaleData, NumberOpts, DateOpts };
export type { PluralRule } from "./data";

// ADR-0100: importar el paquete ya declara el módulo — mount lo
// negocia como optional sin `services.modules` explícito.
declareModule(i18nModuleDef);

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

export type CreateI18nOpts = {
    messages?: MessageTable;
    fallbackLocale?: string;
    /** Embedded: entrada negociada por services.modules — ModuleHandle
     *  vivo (invoke "info") o sentinel `{status:"unavailable"}`. Omitido
     *  → registro ambient del mount (ADR-0099); `null` = sin host. */
    module?: ModuleEntry | ModuleHandle | null;
    /** Explícito — web (navigator/Date del entry) o tests. */
    hostInfo?: I18nHostInfo;
    /** hostInfo por partes (tests, corpus): locales pedidos + tz. */
    requested?: readonly string[];
    tzOffsetMinutes?: number;
};

/** Orden de resolución: hostInfo > requested/tz > module > fallback.
 *  `module` omitido → registro ambient del mount (ADR-0099); `null`
 *  explícito = opt-out del host. */
function resolveHostInfo(opts: CreateI18nOpts): Promise<I18nHostInfo> | I18nHostInfo {
    if (opts.hostInfo) return opts.hostInfo;
    if (opts.requested !== undefined || opts.tzOffsetMinutes !== undefined) {
        return {
            locales: [...(opts.requested ?? [])],
            tzOffsetMinutes: opts.tzOffsetMinutes ?? 0,
        };
    }
    const m = opts.module === undefined ? resolveModule(I18N_MODULE) : opts.module;
    if (m) return queryHostInfo(m);
    return I18N_FALLBACK;
}

/**
 * Punto de entrada del paquete — negocia con el host si se entrega la
 * entrada del módulo y construye el servicio. Siempre async: el shape
 * es uniforme entre plataformas.
 */
export async function createI18n(opts: CreateI18nOpts): Promise<I18n> {
    const info = await resolveHostInfo(opts);
    return createI18nSync({
        messages: opts.messages,
        requested: info.locales,
        fallbackLocale: opts.fallbackLocale,
        tzOffsetMinutes: info.tzOffsetMinutes,
    });
}

/** Constructor puro — sin negociación; para tests/corpus con info ya
 *  resuelta. Mismo contrato que createI18n, menos la espera al host. */
export function createI18nSync(opts: {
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
