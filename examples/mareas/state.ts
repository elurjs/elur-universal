// Estado compartido de Mareas. Las preferencias son signals
// `persisted()` (ADR-0134: kv ambient — SharedPreferences en Android,
// localStorage en web; inertes en SSR) y el reloj es `clock()`
// (tickea solo con suscriptores; `debugNow` lo fija en paridad).
// Buscar el puerto más cercano usa @elurjs/location — las importaciones
// declaran los módulos y el mount los negocia (ADR-0100/0134).
import { signal, computed } from "@elurjs/core/signals";
import { persisted } from "@elurjs/kv";
import { locate } from "@elurjs/location";
import { clock } from "../../src/app/clock";
import { PORTS, distanceKm } from "./ports";
// ADR-0101: en el bundle web esto resuelve `services.web.ts`, que
// registra las variantes DOM de los módulos ambientes.
import "./services";

export const favorites = persisted(
    signal<string[]>([]),
    "mareas.favorites",
    (v) => (Array.isArray(v) ? v.filter((id) => typeof id === "string" && PORTS.some((p) => p.id === id)) : undefined),
);
export const nearest = persisted(
    signal<{ id: string; km: number } | null>(null),
    "mareas.nearest",
    (v) => {
        const n = v as { id?: unknown; km?: unknown } | null;
        return n === null || (typeof n?.id === "string" && typeof n?.km === "number" && PORTS.some((p) => p.id === n.id))
            ? (v as { id: string; km: number } | null)
            : null;
    },
);
export const query = signal("");
export const now = clock(30_000);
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
