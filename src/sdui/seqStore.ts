// src/sdui/seqStore.ts — ADR-0188 §anti-replay durable: el piso de
// `seq` sobrevive al cold start. `SduiPolicy.lastSeq` solo cubre la
// sesión viva: tras reiniciar la app vuelve a su constante y un
// envelope viejo reenviado pasaba (rollback window). SeqStore es la
// persistencia del piso por firmante — DOM-free, mínimo:
//
//   const seqs = kvSeqStore(store, "sdui.seq." + DOC + ":");
//   policy = { requireSig: true, trustedSigners, seqs, grants };
//
// CONTRATO:
//   read(kid)  → último seq aceptado y persistido; null = nunca.
//   write(kid) → el cliente la AWAITA antes de aceptar el envelope:
//               "aceptado" implica "persistido" — si la escritura
//               falla el fetch se rechaza (sdui.env.seq.persist), un
//               aceptado-sin-persistir reabre la ventana de rollback.
//               Solo se escribe con firma verificada: un doc sin
//               firmar nunca eleva el piso (sería DoS de la política).
//
// Clave = prefix + kid — el scope lo decide el consumidor con el
// prefijo (típico: por documento, `"sdui.seq.<doc>:"`, porque el seq
// es contador del firmante por documento).
// Regla restore/wipe (SDUI.md §ciclo-de-vida): un restore del kv es
// un downgrade de piso → re-acepta envelopes viejos; un wipe es la
// operación legítima (reset de trust), ejecutable vía wipeSeqStore —
// tras el wipe el siguiente envelope fija el nuevo piso. Nunca se
// persiste nada que no haya pasado firma + notAfter + grants.

export type SeqStore = {
    read(kid: string): Promise<number | null>;
    write(kid: string, seq: number): Promise<unknown>;
};

/** Store en memoria — tests y fallback degradado (no sobrevive el
 *  cold start; equivale a lastSeq con auto-update). */
export function createMemorySeqStore(
    seed?: Record<string, number>,
): SeqStore {
    const m = new Map<string, number>(Object.entries(seed ?? {}));
    return {
        read: (kid) => Promise.resolve(m.get(kid) ?? null),
        write: (kid, seq) => {
            m.set(kid, seq);
            return Promise.resolve();
        },
    };
}

/** Superficie mínima del contrato kv (packages/kv `KvStore` la cumple;
 *  también cualquier mapa persistente del consumidor). */
export type SeqKv = {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<unknown>;
    del(key: string): Promise<unknown>;
    keys(): Promise<string[]>;
};

/** Store durable sobre el módulo kv — una lectura por fetch y una
 *  escritura por envelope aceptado. Valor corrupto en disco → null
 *  (se sobrescribe en el próximo aceptado; el kv solo lo escribimos
 *  nosotros, corrupción = manipulación externa — se degrada a la
 *  política plana, no a lockout). */
export function kvSeqStore(kv: SeqKv, prefix: string): SeqStore {
    return {
        read: async (kid) => {
            const raw = await kv.get(prefix + kid);
            if (raw === null) return null;
            const n = Number(raw);
            return Number.isSafeInteger(n) && n >= 0 ? n : null;
        },
        write: (kid, seq) => kv.set(prefix + kid, String(seq)),
    };
}

/** Wipe ejecutable: borra todo el prefijo. Devuelve cuántas claves
 *  cayeron — el consumidor decide cuándo (revocación de firmante,
 *  reset de trust, logout). */
export async function wipeSeqStore(
    kv: SeqKv, prefix: string,
): Promise<number> {
    const ks = await kv.keys();
    let n = 0;
    for (const k of ks) {
        if (k.startsWith(prefix)) {
            await kv.del(k);
            n++;
        }
    }
    return n;
}
