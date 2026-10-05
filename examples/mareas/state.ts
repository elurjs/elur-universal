// Estado compartido de Mareas. Preferencias persistidas con @elurjs/kv
// (SharedPreferences en Android, localStorage en web) y búsqueda del
// puerto más cercano con @elurjs/location — mismas llamadas en ambas
// plataformas; cada composition root negocia los módulos.
import { signal, computed, effect } from "@elurjs/core/signals";
import { createKvStore } from "@elurjs/kv";
import { locate } from "@elurjs/location";
import { PORTS, distanceKm } from "./ports";
import { mode, type Mode } from "./theme";
import { lang, unit, type Lang, type Unit } from "./i18n";

export const favorites = signal<string[]>([]);
export const query = signal("");
export const now = signal(Date.now());
export const nearest = signal<{ id: string; km: number } | null>(null);
export type GeoState = "idle" | "busy" | "ok" | "denied" | "unavailable";
export const geo = signal<GeoState>("idle");

/** Puerto del encabezado: primer favorito, si no el más cercano. */
export const featuredId = computed(
    () => favorites.value[0] ?? nearest.value?.id ?? PORTS[0].id,
);

export const isFavorite = (id: string) => computed(() => favorites.value.indexOf(id) >= 0);

export function toggleFavorite(id: string): void {
    const list = favorites.value;
    favorites.value = list.indexOf(id) >= 0 ? list.filter((x) => x !== id) : [id].concat(list);
}

type Prefs = { mode?: Mode; lang?: Lang; unit?: Unit; favorites?: string[]; nearest?: { id: string; km: number } | null };

const KEY = "mareas.prefs";
let connected = false;

/** Hidrata preferencias desde kv y las persiste en cada cambio. */
export async function connectStore(): Promise<void> {
    if (connected) return;
    connected = true;
    const store = await createKvStore();
    if (!store) return;
    try {
        const raw = await store.get(KEY);
        const p = raw ? (JSON.parse(raw) as Prefs) : {};
        if (p.mode === "day" || p.mode === "night") mode.value = p.mode;
        if (p.lang === "es" || p.lang === "en") lang.value = p.lang;
        if (p.unit === "m" || p.unit === "ft") unit.value = p.unit;
        if (Array.isArray(p.favorites)) favorites.value = p.favorites.filter((id) => PORTS.some((x) => x.id === id));
        if (p.nearest && PORTS.some((x) => x.id === p.nearest!.id)) nearest.value = p.nearest;
    } catch {
        // Preferencias corruptas: se sobrescriben con el estado actual.
    }
    effect(() => {
        const snapshot: Prefs = {
            mode: mode.value, lang: lang.value, unit: unit.value,
            favorites: favorites.value, nearest: nearest.value,
        };
        void store.set(KEY, JSON.stringify(snapshot)).catch(() => { });
    });
}

/** Lee la posición y fija el puerto más cercano. */
export async function findNearest(): Promise<void> {
    geo.value = "busy";
    const r = await locate();
    if (r === null || typeof r === "string") {
        geo.value = r === "denied" ? "denied" : "unavailable";
        return;
    }
    let best = PORTS[0];
    let km = Infinity;
    for (const p of PORTS) {
        const d = distanceKm(r.lat, r.lng, p.lat, p.lng);
        if (d < km) { km = d; best = p; }
    }
    nearest.value = { id: best.id, km: Math.round(km) };
    geo.value = "ok";
}
