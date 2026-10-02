// CONTRATO CESM — facade JS (§6.4.6/§6.4.10, ADR-0055). DOM-free.
// El host nativo instala globalThis.ElurSharedMemory; aquí solo hay el
// wrapper tipado y la regla de fallback: si el global no existe, el
// host no ofrece CESM → attachSharedRegion devuelve null y el llamador
// usa el camino de mensajes (NUNCA se emula memoria compartida en JS).
// Errores del host (denied/not_found/…) sí propagan — fail-loud.

import type { SharedRegionDecl } from "./manifest";

export { SHARED_MEMORY_CAPABILITY } from "./manifest";
export type { SharedRegionDecl };

/** Proyección JS de una región — idéntica en QuickJS y Hermes. */
export type SharedRegion = {
    /** "plain" | "ring" — el adapter lo fija desde RegionOptions. */
    readonly mode?: string;
    /** Lee el slot f64 `i` con seqlock (snapshot consistente). */
    get(i: number): number;
    /** Escribe el slot `i` (una transacción seqlock). */
    set(i: number, v: number): void;
    /** Snapshot atómico de todos los slots en una transacción. */
    readAll(): number[];
    /** Escritura en lote: el lector ve el lote completo o el anterior. */
    writeAll(values: number[]): void;
    /** Contador seqlock — par = estable; impar = escritura en curso. */
    version(): number;
    /** Suelta la proyección (la región vive mientras haya otras). */
    dispose(): void;

    /** ADR-0113 — CAS sobre slot f64: escribe `v` solo si el slot sigue
     *  valiendo `expected` (comparación por bits). true = intercambio. */
    cas?(i: number, expected: number, v: number): boolean;
    /** ADR-0113 — duerme hasta que version() != `v` o venza `timeoutMs`.
     *  Devuelve la versión actual (== v = timeout). Pensado para
     *  workers: bloquea el hilo llamante. */
    waitVersion?(v: number, timeoutMs: number): number;
    /** ADR-0113 — despierta waiters sin escribir (wakeup espurio). */
    notify?(): void;
    /** ADR-0113 — ArrayBuffer zero-copy sobre la región. SIN seqlock:
     *  acceso byte a byte no atómico — usar version() como guarda. */
    buffer?(): ArrayBuffer;
    /** ADR-0113 — escribe `bytes` (ints 0-255) en `offset` bajo seqlock. */
    writeBytes?(offset: number, bytes: number[]): number;
    /** ADR-0113 — lee `n` bytes desde `offset` (seqlock-consistente). */
    readBytes?(offset: number, n: number): number[];
    /** ADR-0113 — string en `offset` como [u32 len][utf8]; devuelve
     *  los bytes totales escritos (0 = no cabe / read-only). */
    writeString?(offset: number, s: string): number;
    /** ADR-0113 — lee el string en `offset` (null = prefijo inválido). */
    readString?(offset: number): string | null;
    /** ADR-0113 — struct empacado: `layout` = kinds "f64"|"i32"|"u8"|"str",
     *  `values` paralelo. Little-endian secuencial desde `offset`, una
     *  transacción seqlock. Devuelve bytes escritos (0 = no cabe). */
    writeStruct?(offset: number, layout: string[], values: (number | string)[]): number;
    /** ADR-0113 — lee el struct en `offset` con el layout esperado
     *  (null = el contenido no casa con el layout). */
    readStruct?(offset: number, layout: string[]): (number | string)[] | null;
};

/** Región `mode:"ring"` (ADR-0105): buffer circular de bytes SPSC.
 *  La proyección lleva TODAS las funciones de SharedRegion más las de
 *  ring; sobre una región ring los métodos de slots no aplican (bytes,
 *  no f64). Escritura parcial/fail-on-full: `ringWrite` devuelve los
 *  bytes que entraron — 0 = lleno, backpressure al productor, nunca se
 *  pierden bytes sin leer. `ringRead` consume (no hay peek). */
export type SharedRing = SharedRegion & {
    readonly mode: "ring";
    /** Escribe bytes (array de ints 0-255); devuelve los que entraron. */
    ringWrite(bytes: number[]): number;
    /** Consume hasta `n` bytes; devuelve array de ints 0-255. */
    ringRead(n: number): number[];
    /** Bytes legibles ahora. */
    ringAvailable(): number;
    /** Bytes escribibles ahora (capacity - used). */
    ringFree(): number;
    /** Capacidad total del ring en bytes. */
    ringCapacity(): number;
    /** ADR-0113 — duerme hasta que haya bytes legibles o venza
     *  `timeoutMs` (0 = timeout). El productor notifica en cada write;
     *  el consumidor evita polling. */
    ringWait?(timeoutMs: number): number;
};

type SharedMemoryGlobal = {
    ElurSharedMemory?: { attach(name: string): SharedRegion };
};

/** true si el host ofrece CESM (global instalado por el adapter nativo). */
export function sharedMemoryAvailable(): boolean {
    const g = globalThis as SharedMemoryGlobal;
    return !!g.ElurSharedMemory && typeof g.ElurSharedMemory.attach === "function";
}

/** Adjunta a una región por nombre. null = host sin CESM → el llamador
 *  toma el fallback serializado (regla §6.4.10: nunca camino único).
 *  Denied/notFound propagan como excepción del host. */
export function attachSharedRegion(name: string): SharedRegion | null {
    if (typeof name !== "string" || !name) {
        throw new Error("[cesm] attachSharedRegion: nombre requerido");
    }
    const g = globalThis as SharedMemoryGlobal;
    if (!sharedMemoryAvailable()) return null;
    return g.ElurSharedMemory!.attach(name);
}

/** Adjunta a una región `mode:"ring"` (ADR-0105). null = host sin CESM.
 *  Región plain en `name` → excepción (fail-loud: el def declara ring
 *  y el host creó otra cosa — desajuste de contrato, no fallback). */
export function attachSharedRing(name: string): SharedRing | null {
    const region = attachSharedRegion(name);
    if (!region) return null;
    if (region.mode !== "ring" ||
        typeof (region as SharedRing).ringWrite !== "function") {
        throw new Error(
            "[cesm] attachSharedRing: '" + name + "' no es mode:\"ring\"");
    }
    return region as SharedRing;
}

// ── Canal de eventos continuos por región (ADR-0055) ────────────────
// El host escribe slots numéricos y envía un envelope cuyo `data` es un
// marcador {"$cesm":region,"keys":[...]} en vez del objeto serializado.
// La resolución reconstruye el MISMO objeto que el fallback JSON:
// {keys[i]: slots[i]} + campos extra del marcador (payload del evento).
// Las proyecciones se cachean por nombre y se disponen al cerrar sesión.

const attachedRegions: Record<string, SharedRegion | null> = {};

export type SharedMarker = { $cesm: string; keys: string[] } & Record<string, unknown>;

/** true si `d` tiene forma de marcador CESM ({$cesm, keys}). */
export function isSharedMarker(d: unknown): d is SharedMarker {
    return !!d && typeof d === "object" &&
        typeof (d as SharedMarker).$cesm === "string" &&
        Array.isArray((d as SharedMarker).keys);
}

/** Si `data` es un marcador CESM lo resuelve a su objeto de datos;
 *  si no, lo devuelve intacto. Región inalcanzable = inconsistencia
 *  host↔JS → fail-loud (el host solo emite marcadores con CESM activo). */
export function resolveSharedMarker(data: unknown): unknown {
    if (!isSharedMarker(data)) return data;
    let region = attachedRegions[data.$cesm];
    if (region === undefined) {
        region = attachSharedRegion(data.$cesm);
        attachedRegions[data.$cesm] = region;
    }
    if (!region) {
        throw new Error("[cesm] marcador " + data.$cesm + " sin región — host/JS desincronizados");
    }
    const slots = region.readAll();
    const out: Record<string, unknown> = {};
    for (let i = 0; i < data.keys.length && i < slots.length; ++i) {
        out[data.keys[i]] = slots[i];
    }
    for (const k in data) {
        if (k !== "$cesm" && k !== "keys") out[k] = data[k];
    }
    return out;
}

/** Libera todas las proyecciones cacheadas — llamar al cerrar sesión. */
export function disposeSharedRegions(): void {
    for (const name in attachedRegions) {
        attachedRegions[name]?.dispose();
        delete attachedRegions[name];
    }
}
