// Textos y formatos de Mareas (es/en). DOM-free: sin Intl, mismas
// salidas en servidor, navegador, QuickJS y Hermes — la hidratación
// compara texto servido contra texto cliente.
import { signal, computed } from "@elurjs/core/signals";
import { persisted } from "@elurjs/kv";
import { utcOffsetMin, type Port } from "./ports";

export type Lang = "es" | "en";
export const lang = persisted(signal<Lang>("es"), "mareas.lang",
    (v) => (v === "es" || v === "en" ? v : undefined));

export type Unit = "m" | "ft";
export const unit = persisted(signal<Unit>("m"), "mareas.unit",
    (v) => (v === "m" || v === "ft" ? v : undefined));

const M = {
    es: {
        ports: "Puertos",
        settings: "Ajustes",
        sections: "Secciones",
        nextHigh: "Próxima pleamar en",
        nextLow: "Próxima bajamar en",
        high: "Pleamar",
        low: "Bajamar",
        in: "dentro de",
        fullTable: "Ver la tabla completa de",
        coast: "Puertos de la costa",
        localTime: "Todas las horas están en la hora local de cada puerto.",
        search: "Buscar puerto",
        searchPh: "Nombre o región",
        noMatch: "Ningún puerto coincide con tu búsqueda. Prueba con otro nombre o región.",
        favorite: "Favorito",
        save: "Guardar en favoritos",
        saved: "En favoritos",
        back: "‹ Todos los puertos",
        prev: "‹ Anterior",
        next: "Siguiente ›",
        today: "Hoy",
        hourly: "Nivel del agua hora a hora",
        table: "Pleamares y bajamares",
        coef: "Coeficiente",
        range: "Rango del día",
        levelNow: "Nivel ahora",
        notFound: "No encontramos ese puerto.",
        allPorts: "Ver todos los puertos",
        language: "Idioma",
        units: "Unidades",
        metres: "Metros",
        feet: "Pies",
        chart: "Carta",
        day: "Día",
        night: "Noche",
        system: "Sistema",
        nearest: "Puerto más cercano",
        locate: "Usar mi ubicación",
        locating: "Buscando tu posición…",
        denied: "Sin permiso de ubicación. Actívalo en los ajustes del sistema o elige un puerto de la lista.",
        unavailable: "No hay una posición disponible ahora mismo. Vuelve a intentarlo al aire libre.",
        nearestIs: "El más cercano es",
        at: "a",
        about: "Acerca de",
        disclaimer: "Predicción armónica simplificada con datos de demostración. No la uses para navegar.",
        madeWith: "El mismo código de Elur Universal pinta esta web (renderizada en servidor) y la app Android.",
    },
    en: {
        ports: "Ports",
        settings: "Settings",
        sections: "Sections",
        nextHigh: "Next high tide in",
        nextLow: "Next low tide in",
        high: "High tide",
        low: "Low tide",
        in: "in",
        fullTable: "See the full table for",
        coast: "Coastal ports",
        localTime: "All times are in each port's local time.",
        search: "Find a port",
        searchPh: "Name or region",
        noMatch: "No port matches your search. Try another name or region.",
        favorite: "Favourite",
        save: "Save to favourites",
        saved: "In favourites",
        back: "‹ All ports",
        prev: "‹ Previous",
        next: "Next ›",
        today: "Today",
        hourly: "Water level hour by hour",
        table: "High and low tides",
        coef: "Coefficient",
        range: "Day's range",
        levelNow: "Level now",
        notFound: "We couldn't find that port.",
        allPorts: "See all ports",
        language: "Language",
        units: "Units",
        metres: "Metres",
        feet: "Feet",
        chart: "Chart",
        day: "Day",
        night: "Night",
        system: "System",
        nearest: "Nearest port",
        locate: "Use my location",
        locating: "Finding your position…",
        denied: "Location access is off. Turn it on in system settings or pick a port from the list.",
        unavailable: "No position is available right now. Try again outdoors.",
        nearestIs: "The nearest is",
        at: "",
        about: "About",
        disclaimer: "Simplified harmonic prediction with demo data. Don't use it for navigation.",
        madeWith: "The same Elur Universal code draws this server-rendered website and the Android app.",
    },
};

export type MsgKey = keyof typeof M.es;

/** Texto reactivo al idioma. */
export const tr = (k: MsgKey) => computed(() => M[lang.value][k]);
/** Lectura puntual (dentro de un computed ya reactivo a `lang`). */
export const msg = (k: MsgKey) => M[lang.value][k];

const DAYS = {
    es: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"],
    en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
};
const MONTHS = {
    es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
    en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

const local = (p: Port, ms: number) => new Date(ms + utcOffsetMin(p, ms) * 60_000);
const two = (n: number) => (n < 10 ? "0" : "") + n;

/** "17:36" en la hora local del puerto. */
export function clock(p: Port, ms: number): string {
    const d = local(p, ms);
    return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** "domingo, 4 de octubre" / "Sunday 4 October". */
export function dayLabel(p: Port, ms: number): string {
    const d = local(p, ms);
    const l = lang.value;
    const day = DAYS[l][d.getUTCDay()];
    const month = MONTHS[l][d.getUTCMonth()];
    return l === "es" ? `${day}, ${d.getUTCDate()} de ${month}` : `${day} ${d.getUTCDate()} ${month}`;
}

/** "3,63 m" / "11.9 ft" según idioma y unidad. */
export function height(h: number): string {
    const ft = unit.value === "ft";
    const s = (ft ? h * 3.28084 : h).toFixed(ft ? 1 : 2);
    return `${lang.value === "es" ? s.replace(".", ",") : s} ${ft ? "ft" : "m"}`;
}

/** "dentro de 4 h 12 min" / "in 4 h 12 min". */
export function inTime(ms: number): string {
    const total = Math.max(0, Math.round(ms / 60_000));
    const h = Math.floor(total / 60);
    const m = total % 60;
    const span = h > 0 ? `${h} h ${m} min` : `${m} min`;
    return `${msg("in")} ${span}`;
}
