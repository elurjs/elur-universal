// src/i18n/data.ts — datos del perfil i18n (U20/ADR-0074)
//
// CONTRATO I18N_PROFILE_VERSION 1. Los motores embebidos (QuickJS-ng,
// Hermes) no exponen Intl: el formateo es una capacidad DECLARADA del
// framework, no del host. Un solo formateador DOM-free + estos datos
// producen salida idéntica por locale en web, QuickJS y Hermes — la
// igualdad se verifica contra tests/i18n/corpus.json (generado con el
// Intl de Node/V8 como referencia ECMA-402).
//
// Los patrones embeden marcas bidi y separadores tal cual los emite CLDR
// (ej. ar: RLM dentro de literales de fecha, ALM en signos). Añadir un
// locale exige extender el corpus de referencia — los datos aquí se
// derivan de la salida observada, no se escriben a mano desde memoria.

export interface PluralRule {
    /** Categoría CLDR si se cumple la relación; se evalúa en orden. */
    cat: string;
    /**
     * Relación compacta CLDR: "op%mod=ranges" por cláusula; "&" = AND,
     * "," = OR dentro de una cláusula. ranges = "a..b" o lista "a,b".
     * Ej: "n%100=3..10", "i=1&v=0", "n=1,2". "" = captura final.
     */
    when: string;
}

export interface LocaleData {
    /** 10 dígitos del sistema decimal, índice = valor. "" = latn ASCII. */
    digits: string;
    /** Separador de millares. */
    group: string;
    /** Separador decimal. */
    decimal: string;
    /** Dígitos mínimos del grupo más a la izquierda (es=2: 1234→"1234"). */
    minGroup: number;
    /** Divisa por defecto del locale cuando style=currency sin currency. */
    defCur: string;
    /** String de signo negativo (puede llevar marcas: ar = \u061C-). */
    minus: string;
    /** Patrón de porcentaje: "{n}" = número×100 formateado. */
    pctPattern: string;
    /** Patrón de moneda: "{n}" = número con decimales de divisa, "{c}" = símbolo. */
    curPattern: string;
    /** Decimales por defecto de divisa cuando la tabla no la conoce. */
    curFrac: number;
    /** Patrones CLDR de fecha por dateStyle (letras = campos, ' = literal). */
    date: Record<string, string>;
    /** Patrón de hora para timeStyle short. */
    time: string;
    /** Nombres de mes: [wide, abbr] — enero primero. */
    months: [string[], string[]];
    /** Nombres de día de semana — domingo primero. */
    days: string[];
    /** Day periods para 'a' (AM/PM localizados). */
    ampm: [string, string];
    /** Reglas plurales CLDR en orden de evaluación; "" = captura final. */
    plural: PluralRule[];
    /** Dirección de escritura del locale. */
    dir: "ltr" | "rtl";
}

// Versionado del perfil: añadir locales/estilos o corregir datos bump ea
// esta versión + regenerar tests/i18n/corpus.json.
export const I18N_PROFILE_VERSION = 1;

/** Lenguas con dirección rtl en el perfil (familia escrita árabe/hebrea). */
const RTL_LANGS = new Set(["ar", "he", "fa", "ur"]);

/** Símbolos de divisa declarados en el perfil (ISO-4217 → símbolo). */
export const CURRENCY_SYMBOLS: Record<string, string> = {
    EUR: "€", USD: "$", GBP: "£",
};

export const LOCALE_DATA: Record<string, LocaleData> = {
    "en-US": {
        digits: "",
        group: ",", decimal: ".",
        minGroup: 1, defCur: "USD",
        minus: "-",
        pctPattern: "{n}%",
        curPattern: "{c}{n}", curFrac: 2,
        date: {
            short: "M/d/yy",
            medium: "MMM d, y",
            long: "MMMM d, y",
            full: "EEEE, MMMM d, y",
        },
        time: "h:mm a",
        months: [
            ["January", "February", "March", "April", "May", "June", "July",
                "August", "September", "October", "November", "December"],
            ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep",
                "Oct", "Nov", "Dec"],
        ],
        days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
        ampm: ["AM", "PM"],
        plural: [{ cat: "one", when: "i=1&v=0" }, { cat: "other", when: "" }],
        dir: "ltr",
    },
    "es-ES": {
        digits: "",
        group: ".", decimal: ",",
        minGroup: 2, defCur: "EUR",
        minus: "-",
        pctPattern: "{n}\u00A0%",
        curPattern: "{n}\u00A0{c}", curFrac: 2,
        date: {
            short: "d/M/yy",
            medium: "d MMM y",
            long: "d 'de' MMMM 'de' y",
            full: "EEEE, d 'de' MMMM 'de' y",
        },
        time: "H:mm",
        months: [
            ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
                "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
            ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept",
                "oct", "nov", "dic"],
        ],
        days: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"],
        ampm: ["a. m.", "p. m."],
        plural: [{ cat: "one", when: "n=1" }, { cat: "other", when: "" }],
        dir: "ltr",
    },
    "ar-EG": {
        digits: "٠١٢٣٤٥٦٧٨٩",
        group: "٬", decimal: "٫",
        minGroup: 1, defCur: "EGP",
        // CLDR emite ALM antes del signo y tras %: {s} ya lleva la marca.
        minus: "\u061C-",
        pctPattern: "{n}\u066A\u061C",
        curPattern: "\u200F{n}\u00A0{c}", curFrac: 2,
        date: {
            short: "d\u200F/M\u200F/y",
            medium: "dd\u200F/MM\u200F/y",
            long: "d MMMM y",
            full: "EEEE\u060C d MMMM y",
        },
        time: "h:mm a",
        months: [
            ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو",
                "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
            ["ينا", "فبر", "مار", "أبر", "ماي", "يون", "يول", "أغس", "سبت",
                "أكت", "نوف", "ديس"],
        ],
        days: ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"],
        ampm: ["ص", "م"],
        plural: [
            { cat: "zero", when: "n=0" },
            { cat: "one", when: "n=1" },
            { cat: "two", when: "n=2" },
            { cat: "few", when: "n%100=3..10" },
            { cat: "many", when: "n%100=11..99" },
            { cat: "other", when: "" },
        ],
        dir: "rtl",
    },
};

/** Aliases de idioma sin región → locale completo del perfil. */
export const LANG_ALIAS: Record<string, string> = {
    en: "en-US", es: "es-ES", ar: "ar-EG",
};

/**
 * Búsqueda BCP-47 mínima del perfil: exacto → alias de idioma → prefijo
 * de idioma (es-MX→es-ES por alias). `requested` es la lista de
 * preferencia del host en orden. Devuelve la primera con datos.
 */
export function matchLocale(
    requested: readonly string[],
    fallback: string,
): string {
    const norm = (t: string) => t.replace(/_/g, "-");
    for (const req of requested) {
        const r = norm(req);
        if (LOCALE_DATA[r]) return r;
        const lang = r.split("-")[0].toLowerCase();
        const alias = LANG_ALIAS[lang];
        if (alias) return alias;
        for (const key of Object.keys(LOCALE_DATA)) {
            if (key.split("-")[0].toLowerCase() === lang) return key;
        }
    }
    return fallback;
}

export function langDir(langOrLocale: string): "ltr" | "rtl" {
    return RTL_LANGS.has(langOrLocale.split("-")[0].toLowerCase()) ? "rtl" : "ltr";
}
