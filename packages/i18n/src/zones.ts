// Zonas horarias nombradas — perfil mínimo y versionado (propuesta
// dx-y-paridad §3.12). La tabla de transiciones es GENERADA desde la
// base IANA del host de build (`bun run gen:zones` → zones.gen.ts):
// las reglas de zona cambian por ley y la tabla manual envejeció mal.
// DOM-free: corre en QuickJS/Hermes.
//
//   zoneOffsetMinutes("Europe/Madrid", ms) → 60 | 120 según el instante
//   i18n.date(ms, { zone: "Atlantic/Canary" }) → hora civil de Canarias
//
// Cobertura: transiciones reales TZif desde 1970 + extensión por la
// regla POSIX del footer hasta 2100; antes de la primera transición
// aplica `std`, tras la última se clamp al último offset. Las apps
// pueden usar zoneOffsetMinutes para derivar medianoches locales
// (ver examples/mareas).

import { ZONES, type ZoneData } from "./zones.gen";

export { ZONES, ZONE_TZDATA_VERSION } from "./zones.gen";
export type { ZoneData } from "./zones.gen";

/** Versión del contrato de la tabla: v2 = transiciones generadas
 *  (antes: reglas eu/us evaluadas a mano). */
export const ZONE_RULES_VERSION = 2;

/** Desfase UTC de la zona en el instante `ms` — búsqueda binaria sobre
 *  la última transición ≤ ms; antes de la primera devuelve `std`, tras
 *  la última el último offset (clamp). Zona desconocida → undefined
 *  (el llamador decide el fallback). */
export function zoneOffsetMinutes(zone: string, ms: number): number | undefined {
    const z = ZONES[zone];
    if (!z) return undefined;
    return offsetAt(z, Math.floor(ms / 1000));
}

function offsetAt(z: ZoneData, sec: number): number {
    const t = z.trans;
    if (t.length === 0 || sec < t[0][0]) return z.std;
    let lo = 0;
    let hi = t.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (t[mid][0] <= sec) lo = mid; else hi = mid - 1;
    }
    return t[lo][1];
}
