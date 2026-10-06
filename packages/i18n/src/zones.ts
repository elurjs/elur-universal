// Zonas horarias nombradas con reglas de horario de verano — perfil
// mínimo y versionado (propuesta dx-y-paridad §3.12). No es la tzdb:
// cubre las reglas UE y EE. UU. continentales con datos acotados, igual
// que LOCALE_DATA acota los locales. DOM-free: corre en QuickJS/Hermes.
//
//   zoneOffsetMinutes("Europe/Madrid", ms) → 60 | 120 según el instante
//   i18n.date(ms, { zone: "Atlantic/Canary" }) → hora civil de Canarias
//
// Las apps pueden usar zoneOffsetMinutes para derivar medianoches
// locales (ver examples/mareas).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const ZONE_RULES_VERSION = 1;

export type ZoneRule = {
    /** Desfase estándar respecto a UTC en minutos. */
    std: number;
    /** Desfase durante el horario de verano en minutos. */
    dst: number;
    /** Conjunto de reglas de transición. */
    rules: "eu" | "us" | "none";
};

/** Último domingo del mes (0-based) a las 00:00 UTC, en ms. */
function lastSundayMs(year: number, month: number): number {
    const d = new Date(Date.UTC(year, month + 1, 0));
    return d.getTime() - d.getUTCDay() * DAY;
}

/** N-ésimo domingo del mes (0-based) a las 00:00 UTC, en ms. */
function nthSundayMs(year: number, month: number, n: number): number {
    const first = new Date(Date.UTC(year, month, 1));
    return first.getTime() + ((7 - first.getUTCDay()) % 7) * DAY + (n - 1) * 7 * DAY;
}

/** UE: DST del último domingo de marzo 01:00 UTC al último de octubre
 *  01:00 UTC. Canarias incluida (WET/WEST). */
function inEuDst(ms: number): boolean {
    const y = new Date(ms).getUTCFullYear();
    return ms >= lastSundayMs(y, 2) + HOUR && ms < lastSundayMs(y, 9) + HOUR;
}

/** EE. UU. continental: DST del 2º domingo de marzo (02:00 local
 *  estándar ≡ 07:00 UTC) al 1º de noviembre (02:00 local verano ≡
 *  06:00 UTC). Arizona (sin DST) no está en la tabla. */
function inUsDst(ms: number): boolean {
    const y = new Date(ms).getUTCFullYear();
    return ms >= nthSundayMs(y, 2, 2) + 7 * HOUR && ms < nthSundayMs(y, 10, 1) + 6 * HOUR;
}

export const ZONES: Record<string, ZoneRule> = {
    "UTC": { std: 0, dst: 0, rules: "none" },
    "Europe/London": { std: 0, dst: 60, rules: "eu" },
    "Europe/Madrid": { std: 60, dst: 120, rules: "eu" },
    "Europe/Paris": { std: 60, dst: 120, rules: "eu" },
    "Europe/Berlin": { std: 60, dst: 120, rules: "eu" },
    "Europe/Lisbon": { std: 0, dst: 60, rules: "eu" },
    "Atlantic/Canary": { std: 0, dst: 60, rules: "eu" },
    "America/New_York": { std: -300, dst: -240, rules: "us" },
    "America/Chicago": { std: -360, dst: -300, rules: "us" },
    "America/Denver": { std: -420, dst: -360, rules: "us" },
    "America/Los_Angeles": { std: -480, dst: -420, rules: "us" },
};

/** Desfase UTC de la zona en el instante `ms` (con DST aplicado).
 *  Zona desconocida → undefined (el llamador decide el fallback). */
export function zoneOffsetMinutes(zone: string, ms: number): number | undefined {
    const z = ZONES[zone];
    if (!z) return undefined;
    if (z.rules === "eu") return inEuDst(ms) ? z.dst : z.std;
    if (z.rules === "us") return inUsDst(ms) ? z.dst : z.std;
    return z.std;
}
