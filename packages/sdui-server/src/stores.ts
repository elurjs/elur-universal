// packages/sdui-server/src/stores.ts — adaptadores persistentes de producción
// (`SQLite`, `PostgreSQL`, `Redis`) sobre `SduiServerStore` (ADR-0232 §G3/G4).
// Cero dependencias externas obligatorias: usa `bun:sqlite` o `node:sqlite`
// nativo para SQLite, e interfaces duck-typed para `pg`/Neon y `ioredis`/Upstash.

import type {
    SduiEnvelope, SignedA2uiFrame, SignedEpochReset, SignedKeyset,
} from "../../../src/sdui/index";
import type {
    LiveSnapshotItem, SduiServerStore, StoredActionEntry, StoredFrameRecord,
} from "./store";

export interface AsyncKvBackend {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    del(key: string): Promise<void>;
}

/** Construye un `SduiServerStore` completo sobre cualquier backend KV durable. */
export function createKvBackedStore(
    kv: AsyncKvBackend,
    prefix = "elur:sdui:",
): SduiServerStore {
    const k = (suffix: string) => `${prefix}${suffix}`;
    const getJson = async <T>(suffix: string, fallback: T): Promise<T> => {
        const raw = await kv.get(k(suffix));
        if (raw === null) return fallback;
        try { return JSON.parse(raw) as T; } catch { return fallback; }
    };
    const setJson = (suffix: string, value: unknown): Promise<void> =>
        kv.set(k(suffix), JSON.stringify(value));
    // Serializa operaciones read-modify-write locales por clave para evitar carreras.
    const queues = new Map<string, Promise<unknown>>();
    const serialized = <T>(lockKey: string, fn: () => Promise<T>): Promise<T> => {
        const prev = queues.get(lockKey) ?? Promise.resolve();
        const next = prev.then(fn, fn);
        queues.set(lockKey, next.then(() => undefined, () => undefined));
        return next;
    };
    const NONCE_TTL_MS = 10 * 60 * 1000;
    const MAX_NONCES = 4096;

    return {
        getDoc: (docId) => getJson<SduiEnvelope | null>(`doc:${docId}`, null),
        setDoc: (docId, env) => setJson(`doc:${docId}`, env),
        getA2uiHistory: (sid) => getJson<unknown[]>(`a2ui:hist:${sid}`, []),
        setA2uiHistory: (sid, msgs) => setJson(`a2ui:hist:${sid}`, msgs),
        getA2uiFrames: (sid) => getJson<StoredFrameRecord[]>(`a2ui:frames:${sid}`, []),
        setA2uiFrames: (sid, frames) => setJson(`a2ui:frames:${sid}`, frames),
        getA2uiLastHash: (sid) => kv.get(k(`a2ui:hash:${sid}`)),
        setA2uiLastHash: (sid, hash) =>
            hash === null ? kv.del(k(`a2ui:hash:${sid}`)) : kv.set(k(`a2ui:hash:${sid}`), hash),
        getRev: async () => {
            const raw = await kv.get(k("meta:rev"));
            return raw ? Number(raw) || 0 : 0;
        },
        setRev: (rev) => kv.set(k("meta:rev"), String(rev)),
        getSeqFloor: async () => {
            const raw = await kv.get(k("meta:seqFloor"));
            return raw ? Number(raw) || 1 : 1;
        },
        setSeqFloor: (sf) => kv.set(k("meta:seqFloor"), String(sf)),
        getLiveItem: () => getJson<LiveSnapshotItem | null>("meta:liveItem", null),
        setLiveItem: (item) =>
            item === null ? kv.del(k("meta:liveItem")) : setJson("meta:liveItem", item),
        getScopedLiveItem: (sk) => getJson<LiveSnapshotItem | null>(`meta:live:${sk}`, null),
        setScopedLiveItem: (sk, item) =>
            item === null ? kv.del(k(`meta:live:${sk}`)) : setJson(`meta:live:${sk}`, item),
        pushAction: (entry) => serialized("actions", async () => {
            const list = await getJson<StoredActionEntry[]>("meta:actions", []);
            list.push(entry);
            while (list.length > 100) list.shift();
            await setJson("meta:actions", list);
            return list.length;
        }),
        listActions: (clear) => serialized("actions", async () => {
            const list = await getJson<StoredActionEntry[]>("meta:actions", []);
            if (clear) await setJson("meta:actions", []);
            return list;
        }),
        getKeyset: () => getJson<SignedKeyset | null>("meta:keyset", null),
        setKeyset: (ks) => setJson("meta:keyset", ks),
        getLastEpochReset: () => getJson<SignedEpochReset | null>("meta:epochReset", null),
        setLastEpochReset: (r) => setJson("meta:epochReset", r),
        setSessionPubKey: (sid, pk) => kv.set(k(`sess:pub:${sid}`), pk),
        getSessionPubKey: (sid) => kv.get(k(`sess:pub:${sid}`)),
        getSessionActionSeq: async (sid) => {
            const raw = await kv.get(k(`sess:seq:${sid}`));
            return raw === null ? null : Number(raw);
        },
        setSessionActionSeq: (sid, s) => kv.set(k(`sess:seq:${sid}`), String(s)),
        hasNonce: async (n) => {
            const list = await getJson<Array<[string, number]>>("meta:nonces", []);
            const now = Date.now();
            return list.some(([id, ts]) => id === n && now - ts <= NONCE_TTL_MS);
        },
        recordNonce: (n) => serialized("nonces", async () => {
            const now = Date.now();
            const list = (await getJson<Array<[string, number]>>("meta:nonces", []))
                .filter(([, ts]) => now - ts <= NONCE_TTL_MS);
            if (!list.some(([id]) => id === n)) list.push([n, now]);
            if (list.length > MAX_NONCES) list.splice(0, list.length - MAX_NONCES);
            await setJson("meta:nonces", list);
        }),
        addKnownFrameHash: (h) => serialized("hashes", async () => {
            const list = await getJson<string[]>("meta:knownHashes", []);
            if (!list.includes(h)) {
                list.push(h);
                if (list.length > 1024) list.splice(0, list.length - 1024);
                await setJson("meta:knownHashes", list);
            }
        }),
        hasKnownFrameHash: async (h) => {
            const list = await getJson<string[]>("meta:knownHashes", []);
            return list.includes(h);
        },
        knownFrameHashCount: async () => {
            const list = await getJson<string[]>("meta:knownHashes", []);
            return list.length;
        },
    };
}

// ---------------------------------------------------------------------------
// 1. SQLite Store (usa `node:sqlite` en Node 22+ o `bun:sqlite` en Bun)
// ---------------------------------------------------------------------------

export type SqliteSduiStore = SduiServerStore & {
    close(): void;
};

type SqliteStmtLike = {
    get(...args: unknown[]): Record<string, unknown> | null | undefined;
    run(...args: unknown[]): unknown;
};

type SqliteDbLike = {
    exec(sql: string): unknown;
    prepare(sql: string): SqliteStmtLike;
    close(): void;
};

async function openNativeSqlite(dbPath: string): Promise<SqliteDbLike> {
    if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
        const modName = "bun:sqlite";
        const mod = await import(/* @vite-ignore */ modName) as {
            Database: new (p: string) => SqliteDbLike;
        };
        return new mod.Database(dbPath);
    }
    const modName = "node:sqlite";
    const mod = await import(/* @vite-ignore */ modName) as {
        DatabaseSync: new (p: string) => SqliteDbLike;
    };
    return new mod.DatabaseSync(dbPath);
}

/** Almacén SQLite durable (WAL) sin dependencias npm externas. */
export async function createSqliteStore(
    dbPath: string,
    opts?: { prefix?: string },
): Promise<SqliteSduiStore> {
    const db = await openNativeSqlite(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(
        "CREATE TABLE IF NOT EXISTS elur_sdui_kv (" +
        "k TEXT PRIMARY KEY, " +
        "v TEXT NOT NULL, " +
        "updated_at INTEGER NOT NULL" +
        ");",
    );
    const stmtGet = db.prepare("SELECT v FROM elur_sdui_kv WHERE k = ?");
    const stmtSet = db.prepare(
        "INSERT INTO elur_sdui_kv (k, v, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at",
    );
    const stmtDel = db.prepare("DELETE FROM elur_sdui_kv WHERE k = ?");

    const store = createKvBackedStore(
        {
            get: async (key) => {
                const row = stmtGet.get(key);
                return row && typeof row.v === "string" ? row.v : null;
            },
            set: async (key, value) => {
                stmtSet.run(key, value, Date.now());
            },
            del: async (key) => {
                stmtDel.run(key);
            },
        },
        opts?.prefix ?? "elur:sdui:",
    );
    return {
        ...store,
        close: () => db.close(),
    };
}

// ---------------------------------------------------------------------------
// 2. PostgreSQL Store (compatible con `pg.Pool`, Neon, Vercel Postgres)
// ---------------------------------------------------------------------------

export const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS elur_sdui_kv (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    updated_at BIGINT NOT NULL
);
`.trim();

export interface PostgresQueryable {
    query(
        sql: string,
        params?: unknown[],
    ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export type PostgresSduiStore = SduiServerStore & {
    init(): Promise<void>;
};

const SAFE_TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function createPostgresStore(
    pool: PostgresQueryable,
    opts?: { table?: string; prefix?: string },
): PostgresSduiStore {
    const table = opts?.table ?? "elur_sdui_kv";
    if (!SAFE_TABLE_RE.test(table)) {
        throw new Error(`nombre de tabla SQL inválido: ${table}`);
    }
    const store = createKvBackedStore(
        {
            get: async (key) => {
                const r = await pool.query(`SELECT v FROM ${table} WHERE k = $1`, [key]);
                const v = r.rows?.[0]?.v;
                return typeof v === "string" ? v : null;
            },
            set: async (key, value) => {
                await pool.query(
                    `INSERT INTO ${table} (k, v, updated_at) VALUES ($1, $2, $3) ` +
                    `ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = EXCLUDED.updated_at`,
                    [key, value, Date.now()],
                );
            },
            del: async (key) => {
                await pool.query(`DELETE FROM ${table} WHERE k = $1`, [key]);
            },
        },
        opts?.prefix ?? "elur:sdui:",
    );
    return {
        ...store,
        async init() {
            await pool.query(
                `CREATE TABLE IF NOT EXISTS ${table} (` +
                `k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at BIGINT NOT NULL)`,
            );
        },
    };
}

// ---------------------------------------------------------------------------
// 3. Redis Store (compatible con `ioredis`, `node-redis`, Upstash)
// ---------------------------------------------------------------------------

export interface RedisLike {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<unknown>;
    del(key: string): Promise<unknown>;
}

export function createRedisStore(
    client: RedisLike,
    opts?: { prefix?: string },
): SduiServerStore {
    return createKvBackedStore(
        {
            get: (key) => client.get(key),
            set: async (key, value) => { await client.set(key, value); },
            del: async (key) => { await client.del(key); },
        },
        opts?.prefix ?? "elur:sdui:",
    );
}
