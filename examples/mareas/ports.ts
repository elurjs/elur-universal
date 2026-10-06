// Mareas — puertos y modelo de marea. Predicción armónica simplificada
// (constituyentes M2 + S2) con constantes ilustrativas: forma y orden de
// magnitud realistas, no aptas para navegar. Las horas se expresan en la
// hora local del puerto (península CET/CEST, Canarias WET/WEST), como en
// una tabla de mareas impresa. DOM-free: corre en V8, QuickJS y Hermes.

import { zoneOffsetMinutes } from "@elurjs/i18n";

export type Port = {
    id: string;
    name: string;
    region: string;
    lat: number;
    lng: number;
    /** Zona horaria IANA — el desfase con DST lo resuelve
     *  `@elurjs/i18n` (`zoneOffsetMinutes`, ADR-0136). */
    zone: "Europe/Madrid" | "Atlantic/Canary";
    /** Nivel medio sobre el cero hidrográfico (m). */
    z0: number;
    /** [amplitud m, fase °] de las constituyentes M2 y S2. */
    m2: [number, number];
    s2: [number, number];
};

export const PORTS: Port[] = [
    { id: "a-coruna", name: "A Coruña", region: "Galicia", lat: 43.37, lng: -8.40, zone: "Europe/Madrid", z0: 2.05, m2: [1.2, 100], s2: [0.42, 130] },
    { id: "vigo", name: "Vigo", region: "Galicia", lat: 42.24, lng: -8.72, zone: "Europe/Madrid", z0: 2.0, m2: [1.25, 95], s2: [0.44, 125] },
    { id: "gijon", name: "Gijón", region: "Asturias", lat: 43.55, lng: -5.66, zone: "Europe/Madrid", z0: 2.55, m2: [1.3, 105], s2: [0.45, 135] },
    { id: "santander", name: "Santander", region: "Cantabria", lat: 43.46, lng: -3.8, zone: "Europe/Madrid", z0: 2.8, m2: [1.33, 108], s2: [0.46, 138] },
    { id: "bilbao", name: "Bilbao", region: "País Vasco", lat: 43.35, lng: -3.04, zone: "Europe/Madrid", z0: 2.4, m2: [1.32, 110], s2: [0.46, 140] },
    { id: "donostia", name: "Donostia", region: "País Vasco", lat: 43.32, lng: -1.99, zone: "Europe/Madrid", z0: 2.35, m2: [1.31, 112], s2: [0.45, 142] },
    { id: "huelva", name: "Huelva", region: "Andalucía", lat: 37.25, lng: -6.95, zone: "Europe/Madrid", z0: 1.9, m2: [1.05, 60], s2: [0.38, 85] },
    { id: "cadiz", name: "Cádiz", region: "Andalucía", lat: 36.53, lng: -6.29, zone: "Europe/Madrid", z0: 1.85, m2: [1.0, 55], s2: [0.36, 80] },
    { id: "tarifa", name: "Tarifa", region: "Andalucía", lat: 36.01, lng: -5.6, zone: "Europe/Madrid", z0: 0.85, m2: [0.4, 50], s2: [0.14, 75] },
    { id: "las-palmas", name: "Las Palmas", region: "Canarias", lat: 28.14, lng: -15.41, zone: "Atlantic/Canary", z0: 1.45, m2: [0.75, 10], s2: [0.28, 35] },
    { id: "barcelona", name: "Barcelona", region: "Cataluña", lat: 41.37, lng: 2.18, zone: "Europe/Madrid", z0: 0.25, m2: [0.06, 230], s2: [0.02, 250] },
];

export const portById = (id: string): Port | undefined => PORTS.find((p) => p.id === id);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EPOCH = Date.UTC(2000, 0, 1);
const RAD = Math.PI / 180;
const W_M2 = 28.9841042;
const W_S2 = 30;

/** Altura de la marea (m sobre el cero) en el instante `ms`. */
export function heightAt(p: Port, ms: number): number {
    const t = (ms - EPOCH) / HOUR;
    return p.z0
        + p.m2[0] * Math.cos((W_M2 * t - p.m2[1]) * RAD)
        + p.s2[0] * Math.cos((W_S2 * t - p.s2[1]) * RAD);
}

/** Desfase UTC del puerto en `ms`, con el horario de verano resuelto
 *  por la tabla de zonas del framework (ADR-0136 — ya no se calcula
 *  a mano). */
export function utcOffsetMin(p: Port, ms: number): number {
    return zoneOffsetMinutes(p.zone, ms) ?? (p.zone === "Europe/Madrid" ? 60 : 0);
}

/** Medianoche local del puerto para el día que contiene `ms`, en UTC. */
export function localDayStart(p: Port, ms: number): number {
    const off = utcOffsetMin(p, ms) * 60_000;
    return Math.floor((ms + off) / DAY) * DAY - off;
}

export type Extreme = { kind: "high" | "low"; t: number; h: number };

/** Pleamares y bajamares del día local que empieza en `dayStart`. */
export function extremes(p: Port, dayStart: number): Extreme[] {
    const step = 6 * 60_000;
    const out: Extreme[] = [];
    let a = heightAt(p, dayStart - step);
    let b = heightAt(p, dayStart);
    for (let t = dayStart; t < dayStart + DAY; t += step) {
        const c = heightAt(p, t + step);
        if ((b > a && b >= c) || (b < a && b <= c)) {
            const den = a - 2 * b + c;
            const shift = den === 0 ? 0 : (0.5 * (a - c)) / den;
            const te = t + shift * step;
            out.push({ kind: b > a ? "high" : "low", t: te, h: heightAt(p, te) });
        }
        a = b;
        b = c;
    }
    return out;
}

/** Próxima pleamar o bajamar posterior a `now`. */
export function nextExtreme(p: Port, now: number): Extreme {
    const start = localDayStart(p, now);
    const list = extremes(p, start).concat(extremes(p, start + DAY));
    return list.find((e) => e.t > now) ?? list[list.length - 1];
}

/** Coeficiente aproximado (20–120): rango del día frente al de mareas vivas. */
export function coefficient(p: Port, dayStart: number): number {
    const ex = extremes(p, dayStart);
    if (ex.length < 2) return 0;
    const hs = ex.map((e) => e.h);
    const range = Math.max(...hs) - Math.min(...hs);
    const spring = 2 * (p.m2[0] + p.s2[0]);
    return Math.max(20, Math.min(120, Math.round((95 * range) / spring)));
}

/** Rango del día (m) entre la pleamar más alta y la bajamar más baja. */
export function dayRange(p: Port, dayStart: number): number {
    const hs = extremes(p, dayStart).map((e) => e.h);
    return hs.length ? Math.max(...hs) - Math.min(...hs) : 0;
}

/** Fracción 0–1 de la altura dentro de la escala fija del puerto. */
export function level(p: Port, h: number): number {
    const span = Math.max(2 * (p.m2[0] + p.s2[0]), 1);
    const lo = p.z0 - span / 2;
    return Math.max(0, Math.min(1, (h - lo) / span));
}

/** Distancia en km (haversine). */
export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const dLat = (lat2 - lat1) * RAD;
    const dLng = (lng2 - lng1) * RAD;
    const s = Math.sin(dLat / 2) ** 2
        + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

export const DAY_MS = DAY;
export const HOUR_MS = HOUR;
