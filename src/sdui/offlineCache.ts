// src/sdui/offlineCache.ts — Modo Offline-First (ADR-0235 §A7):
// 1) Caché firmada sobre `SeqKv` que valida `notAfter` al arrancar offline
//    (nunca sirve envelopes caducados).
// 2) Cola persistente de acciones firmadas con Proof-of-Possession (`ActionOutbox`)
//    para sincronización ordenada al recuperar conectividad. DOM-free.

import type { SignedClientAction } from "./actionAuth";
import type { SduiEnvelope } from "./envelope";
import type { SeqKv } from "./seqStore";
import type { SignedA2uiFrame } from "./sign";

export type CachedEntry<T> = {
    savedAtMs: number;
    notAfter?: number;
    frameHash: string;
    value: T;
};

export type SduiCacheStore = {
    saveEnvelope(docId: string, env: SduiEnvelope, frameHash: string, nowMs?: number): Promise<void>;
    loadEnvelope(docId: string, nowMs?: number): Promise<CachedEntry<SduiEnvelope> | null>;
    saveA2uiCheckpoint(surfaceId: string, frame: SignedA2uiFrame, frameHash: string, nowMs?: number): Promise<void>;
    loadA2uiCheckpoint(surfaceId: string, nowMs?: number): Promise<CachedEntry<SignedA2uiFrame> | null>;
    clear(key: string): Promise<void>;
};

/** Caché firmada offline sobre `SeqKv` con cumplimiento estricto de `notAfter`. */
export function createSduiCacheStore(
    kv: SeqKv,
    prefix = "elur.sdui.cache:",
): SduiCacheStore {
    const readValid = async <T>(
        fullKey: string,
        nowMs: number,
    ): Promise<CachedEntry<T> | null> => {
        const raw = await kv.get(fullKey);
        if (!raw) return null;
        try {
            const parsed = JSON.parse(raw) as CachedEntry<T>;
            if (!parsed || typeof parsed !== "object" || parsed.value === undefined) {
                return null;
            }
            if (typeof parsed.notAfter === "number" && nowMs > parsed.notAfter) {
                await kv.del(fullKey);
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    };

    return {
        saveEnvelope: async (docId, env, frameHash, nowMs = Date.now()) => {
            const entry: CachedEntry<SduiEnvelope> = {
                savedAtMs: nowMs,
                ...(typeof env.notAfter === "number" ? { notAfter: env.notAfter } : {}),
                frameHash,
                value: env,
            };
            await kv.set(`${prefix}env:${docId}`, JSON.stringify(entry));
        },
        loadEnvelope: (docId, nowMs = Date.now()) =>
            readValid<SduiEnvelope>(`${prefix}env:${docId}`, nowMs),
        saveA2uiCheckpoint: async (surfaceId, frame, frameHash, nowMs = Date.now()) => {
            const entry: CachedEntry<SignedA2uiFrame> = {
                savedAtMs: nowMs,
                ...(typeof frame.notAfter === "number" ? { notAfter: frame.notAfter } : {}),
                frameHash,
                value: frame,
            };
            await kv.set(`${prefix}a2ui:${surfaceId}`, JSON.stringify(entry));
        },
        loadA2uiCheckpoint: (surfaceId, nowMs = Date.now()) =>
            readValid<SignedA2uiFrame>(`${prefix}a2ui:${surfaceId}`, nowMs),
        clear: (key) => kv.del(prefix + key).then(() => undefined),
    };
}

export type ActionOutbox = {
    enqueue(action: SignedClientAction): Promise<number>;
    peekAll(): Promise<SignedClientAction[]>;
    /** Envía en orden FIFO las acciones pendientes usando `send`; detiene al
     *  primer fallo de red y conserva las restantes en almacenamiento durable. */
    flush(send: (action: SignedClientAction) => Promise<boolean>): Promise<{
        sent: number;
        remaining: number;
    }>;
    clear(): Promise<void>;
};

/** Cola durable FIFO de acciones PoP firmadas para sincronización offline→online. */
export function createActionOutbox(
    kv: SeqKv,
    key = "elur.sdui.outbox",
    maxItems = 100,
): ActionOutbox {
    const readQueue = async (): Promise<SignedClientAction[]> => {
        const raw = await kv.get(key);
        if (!raw) return [];
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? (parsed as SignedClientAction[]) : [];
        } catch {
            return [];
        }
    };
    const writeQueue = (q: SignedClientAction[]) =>
        kv.set(key, JSON.stringify(q));

    return {
        enqueue: async (action) => {
            const q = await readQueue();
            q.push(action);
            if (q.length > maxItems) q.splice(0, q.length - maxItems);
            await writeQueue(q);
            return q.length;
        },
        peekAll: () => readQueue(),
        flush: async (send) => {
            const q = await readQueue();
            let sent = 0;
            while (sent < q.length) {
                let ok = false;
                try {
                    ok = await send(q[sent]);
                } catch {
                    ok = false;
                }
                if (!ok) break;
                sent++;
            }
            const rest = q.slice(sent);
            await writeQueue(rest);
            return { sent, remaining: rest.length };
        },
        clear: () => kv.del(key).then(() => undefined),
    };
}
