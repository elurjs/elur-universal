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
