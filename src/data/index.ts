// src/data/index.ts — capa ligera de datos cliente (useQuery / useMutation / QueryClient)
// sobre `@elurjs/core/signals` (ADR-0242). 100% DOM-free y compatible con
// Web, Android, Linux y Windows para pantallas locales TS (`--mode hybrid` o app cliente).

import {
    batch,
    computed,
    effect,
    onCleanup,
    signal,
    untrack,
    type Computed,
    type Signal,
} from "@elurjs/core/signals";
import { createInjectionKey, inject, provide } from "../context";

export type QueryKey = string | readonly unknown[];
export type QueryStatus = "idle" | "pending" | "success" | "error";

export function serializeQueryKey(key: QueryKey): string {
    if (typeof key === "string") return JSON.stringify([key]);
    return JSON.stringify(key);
}

function keyParts(key: QueryKey): readonly unknown[] {
    return typeof key === "string" ? [key] : key;
}

function keyMatchesPrefix(candidate: readonly unknown[], prefix: readonly unknown[]): boolean {
    if (prefix.length > candidate.length) return false;
    for (let i = 0; i < prefix.length; i++) {
        if (JSON.stringify(candidate[i]) !== JSON.stringify(prefix[i])) return false;
    }
    return true;
}

export interface QueryClientConfig {
    /** Tiempo en ms durante el cual los datos en caché se consideran frescos (default: 0). */
    staleTimeMs?: number;
    /** Número de reintentos por fallo antes de marcar error (default: 0). */
    retry?: number;
    /** Delay base de retry exponencial en ms (default: 250). */
    retryDelayMs?: number;
}

type CacheEntry<T = unknown> = {
    keyParts: readonly unknown[];
    data: Signal<T | undefined>;
    error: Signal<unknown>;
    status: Signal<QueryStatus>;
    isFetching: Signal<boolean>;
    updatedAt: number;
    inFlight: Promise<T> | null;
    refetchers: Set<() => Promise<T>>;
};

export interface QueryClient {
    readonly config: Required<QueryClientConfig>;
    getQueryData<T = unknown>(key: QueryKey): T | undefined;
    setQueryData<T = unknown>(
        key: QueryKey,
        updater: T | ((prev: T | undefined) => T),
    ): T;
    invalidateQueries(prefix?: QueryKey): Promise<void>;
    removeQueries(prefix?: QueryKey): void;
    clear(): void;
    /** Interno para `useQuery`. */
    _getOrCreateEntry<T>(key: QueryKey, initialData?: T): CacheEntry<T>;
}

/** Crea un `QueryClient` reactivo con caché por clave, deduplicación in-flight e invalidación por prefijo. */
export function createQueryClient(cfg: QueryClientConfig = {}): QueryClient {
    const config: Required<QueryClientConfig> = {
        staleTimeMs: cfg.staleTimeMs ?? 0,
        retry: cfg.retry ?? 0,
        retryDelayMs: cfg.retryDelayMs ?? 250,
    };
    const entries = new Map<string, CacheEntry<unknown>>();

    const getOrCreateEntry = <T>(key: QueryKey, initialData?: T): CacheEntry<T> => {
        const hash = serializeQueryKey(key);
        const existing = entries.get(hash) as CacheEntry<T> | undefined;
        if (existing) return existing;
        const hasInitial = initialData !== undefined;
        const created: CacheEntry<T> = {
            keyParts: keyParts(key),
            data: signal<T | undefined>(initialData),
            error: signal<unknown>(null),
            status: signal<QueryStatus>(hasInitial ? "success" : "idle"),
            isFetching: signal<boolean>(false),
            updatedAt: hasInitial ? Date.now() : 0,
            inFlight: null,
            refetchers: new Set(),
        };
        entries.set(hash, created as CacheEntry<unknown>);
        return created;
    };

    return {
        config,
        getQueryData<T = unknown>(key: QueryKey): T | undefined {
            const e = entries.get(serializeQueryKey(key));
            return e ? (e.data.value as T | undefined) : undefined;
        },
        setQueryData<T = unknown>(
            key: QueryKey,
            updater: T | ((prev: T | undefined) => T),
        ): T {
            const e = getOrCreateEntry<T>(key);
            const next = typeof updater === "function"
                ? (updater as (prev: T | undefined) => T)(e.data.value)
                : updater;
            batch(() => {
                e.data.value = next;
                e.error.value = null;
                e.status.value = "success";
                e.updatedAt = Date.now();
            });
            return next;
        },
        async invalidateQueries(prefix?: QueryKey): Promise<void> {
            const pref = prefix !== undefined ? keyParts(prefix) : null;
            const tasks: Promise<unknown>[] = [];
            for (const entry of entries.values()) {
                if (pref && !keyMatchesPrefix(entry.keyParts, pref)) continue;
                entry.updatedAt = 0;
                const first = entry.refetchers.values().next().value;
                if (first) {
                    tasks.push(first().catch(() => undefined));
                }
            }
            if (tasks.length > 0) await Promise.all(tasks);
        },
        removeQueries(prefix?: QueryKey): void {
            if (prefix === undefined) {
                entries.clear();
                return;
            }
            const pref = keyParts(prefix);
            for (const [h, entry] of entries.entries()) {
                if (keyMatchesPrefix(entry.keyParts, pref)) entries.delete(h);
            }
        },
        clear(): void {
            entries.clear();
        },
        _getOrCreateEntry: getOrCreateEntry,
    };
}

const QUERY_CLIENT_KEY = createInjectionKey<QueryClient>("elur.queryClient");
let defaultQueryClient: QueryClient | null = null;

/** Registra un `QueryClient` en el árbol de contexto actual (y como fallback ambient si no hay owner). */
export function provideQueryClient(client: QueryClient): void {
    defaultQueryClient = client;
    try {
        provide(QUERY_CLIENT_KEY, client);
    } catch {
        // Sin owner activo: queda registrado en defaultQueryClient.
    }
}

/** Obtiene el `QueryClient` inyectado o crea uno compartido por defecto. */
export function getQueryClient(): QueryClient {
    try {
        const injected = inject(QUERY_CLIENT_KEY);
        if (injected) return injected;
    } catch {
        // Sin contexto activo
    }
    if (!defaultQueryClient) defaultQueryClient = createQueryClient();
    return defaultQueryClient;
}

export interface UseQueryOptions<T> {
    /** Clave de caché estática o reactiva (`() => ["todos", filter.value]`). */
    key: QueryKey | (() => QueryKey);
    /** Función que obtiene los datos (recibe `AbortSignal` para cancelación). */
    queryFn: (ctx: { signal: AbortSignal }) => Promise<T>;
    /** Tiempo de frescura en ms (sobreescribe `QueryClient.config.staleTimeMs`). */
    staleTimeMs?: number;
    /** Número de reintentos por error (sobreescribe `QueryClient.config.retry`). */
    retry?: number;
    /** Delay base entre reintentos en ms. */
    retryDelayMs?: number;
    /** Habilitar o pausar la ejecución automática (booleano o getter reactivo). */
    enabled?: boolean | (() => boolean);
    /** Dato inicial optimista antes del primer fetch. */
    initialData?: T;
    /** `QueryClient` explícito (opcional). */
    client?: QueryClient;
}

export interface UseQueryResult<T> {
    readonly data: Signal<T | undefined>;
    readonly error: Signal<unknown>;
    readonly status: Signal<QueryStatus>;
    readonly isLoading: Computed<boolean>;
    readonly isFetching: Signal<boolean>;
    readonly isError: Computed<boolean>;
    readonly isSuccess: Computed<boolean>;
    refetch(): Promise<T | undefined>;
    invalidate(): Promise<void>;
    dispose(): void;
}

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

/**
 * Consulta reactiva con caché compartida, deduplicación in-flight, retry exponencial
 * e invalidación por clave (`useQuery`).
 */
export function useQuery<T>(opts: UseQueryOptions<T>): UseQueryResult<T> {
    const client = opts.client ?? getQueryClient();
    const staleTimeMs = opts.staleTimeMs ?? client.config.staleTimeMs;
    const maxRetries = opts.retry ?? client.config.retry;
    const baseDelay = opts.retryDelayMs ?? client.config.retryDelayMs;

    const readKey = (): QueryKey => (typeof opts.key === "function" ? opts.key() : opts.key);
    const isEnabled = (): boolean => (typeof opts.enabled === "function" ? opts.enabled() : opts.enabled !== false);

    const data = signal<T | undefined>(opts.initialData);
    const error = signal<unknown>(null);
    const status = signal<QueryStatus>(opts.initialData !== undefined ? "success" : "idle");
    const isFetching = signal<boolean>(false);
    const isLoading = computed(() => status.value === "pending" && data.value === undefined);
    const isError = computed(() => status.value === "error");
    const isSuccess = computed(() => status.value === "success");

    let disposed = false;
    let activeAbort: AbortController | null = null;
    let currentEntry: CacheEntry<T> | null = null;
    let currentRefetcher: (() => Promise<T>) | null = null;

    const syncFromEntry = (e: CacheEntry<T>): void => {
        batch(() => {
            data.value = e.data.value;
            error.value = e.error.value;
            status.value = e.status.value;
            isFetching.value = e.isFetching.value;
        });
    };

    const runFetch = async (entry: CacheEntry<T>, force: boolean): Promise<T> => {
        const fresh = !force && entry.updatedAt > 0 && (Date.now() - entry.updatedAt) < staleTimeMs;
        if (fresh && entry.status.value === "success") {
            syncFromEntry(entry);
            return entry.data.value as T;
        }
        if (entry.inFlight && !force) {
            isFetching.value = true;
            try {
                const res = await entry.inFlight;
                if (!disposed && currentEntry === entry) syncFromEntry(entry);
                return res;
            } catch (err) {
                if (!disposed && currentEntry === entry) syncFromEntry(entry);
                throw err;
            }
        }

        const ac = new AbortController();
        activeAbort?.abort();
        activeAbort = ac;

        const exec = (async (): Promise<T> => {
            batch(() => {
                entry.isFetching.value = true;
                if (entry.data.value === undefined) entry.status.value = "pending";
            });
            if (!disposed && currentEntry === entry) syncFromEntry(entry);

            let lastErr: unknown;
            for (let attempt = 0; attempt <= maxRetries; attempt++) {
                if (ac.signal.aborted) {
                    throw new Error("query aborted");
                }
                try {
                    const val = await opts.queryFn({ signal: ac.signal });
                    batch(() => {
                        entry.data.value = val;
                        entry.error.value = null;
                        entry.status.value = "success";
                        entry.isFetching.value = false;
                        entry.updatedAt = Date.now();
                    });
                    if (!disposed && currentEntry === entry) syncFromEntry(entry);
                    return val;
                } catch (err) {
                    lastErr = err;
                    if (attempt < maxRetries && !ac.signal.aborted) {
                        await sleep(baseDelay * Math.pow(2, attempt));
                        continue;
                    }
                }
            }
            batch(() => {
                entry.error.value = lastErr;
                entry.status.value = "error";
                entry.isFetching.value = false;
            });
            if (!disposed && currentEntry === entry) syncFromEntry(entry);
            throw lastErr;
        })();

        entry.inFlight = exec;
        void exec.then(
            () => { if (entry.inFlight === exec) entry.inFlight = null; },
            () => { if (entry.inFlight === exec) entry.inFlight = null; },
        );
        return exec;
    };

    const activeEntrySig = signal<CacheEntry<T> | null>(null);

    const stopWatch = effect(() => {
        if (disposed) return;
        const k = readKey();
        const enabled = isEnabled();
        untrack(() => {
            const entry = client._getOrCreateEntry<T>(k, opts.initialData);
            if (currentEntry && currentRefetcher && currentEntry !== entry) {
                currentEntry.refetchers.delete(currentRefetcher);
            }
            currentEntry = entry;
            activeEntrySig.value = entry;
            const refetcher = () => runFetch(entry, true);
            currentRefetcher = refetcher;
            entry.refetchers.add(refetcher);

            syncFromEntry(entry);
            if (enabled) {
                void runFetch(entry, false).catch(() => undefined);
            }
        });
    });

    // Propaga cambios externos en la caché (p.ej. `client.setQueryData`) al handle local.
    const stopCacheMirror = effect(() => {
        if (disposed) return;
        const entry = activeEntrySig.value;
        if (!entry) return;
        const d = entry.data.value;
        const e = entry.error.value;
        const st = entry.status.value;
        const f = entry.isFetching.value;
        untrack(() => {
            batch(() => {
                data.value = d;
                error.value = e;
                status.value = st;
                isFetching.value = f;
            });
        });
    });

    const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        activeAbort?.abort();
        stopWatch();
        stopCacheMirror();
        if (currentEntry && currentRefetcher) {
            currentEntry.refetchers.delete(currentRefetcher);
        }
    };

    try {
        onCleanup(dispose);
    } catch {
        // Sin owner activo: el consumidor puede invocar `dispose()` manualmente.
    }

    return {
        data,
        error,
        status,
        isLoading,
        isFetching,
        isError,
        isSuccess,
        refetch: async () => {
            if (!currentEntry) return undefined;
            try {
                return await runFetch(currentEntry, true);
            } catch {
                return undefined;
            }
        },
        invalidate: async () => {
            await client.invalidateQueries(readKey());
        },
        dispose,
    };
}

export interface UseMutationOptions<TData, TVars = void, TContext = unknown> {
    mutationFn: (variables: TVars) => Promise<TData>;
    /** Ejecutado antes de `mutationFn` (ideal para actualización optimista y devolver snapshot de rollback). */
    onMutate?: (variables: TVars) => TContext | Promise<TContext>;
    onSuccess?: (data: TData, variables: TVars, context: TContext | undefined) => void | Promise<void>;
    onError?: (error: unknown, variables: TVars, context: TContext | undefined) => void | Promise<void>;
    onSettled?: (
        data: TData | undefined,
        error: unknown,
        variables: TVars,
        context: TContext | undefined,
    ) => void | Promise<void>;
    /** Claves de consulta a invalidar automáticamente tras `onSuccess`. */
    invalidateKeys?: QueryKey[];
    retry?: number;
    retryDelayMs?: number;
    client?: QueryClient;
}

export interface UseMutationResult<TData, TVars = void> {
    readonly data: Signal<TData | undefined>;
    readonly error: Signal<unknown>;
    readonly status: Signal<QueryStatus>;
    readonly isPending: Computed<boolean>;
    readonly isError: Computed<boolean>;
    readonly isSuccess: Computed<boolean>;
    mutate(variables: TVars): void;
    mutateAsync(variables: TVars): Promise<TData>;
    reset(): void;
}

/**
 * Mutación reactiva (`POST`/`PUT`/`PATCH`/`DELETE`) con ciclo `idle → pending → success | error`,
 * contexto optimista + rollback (`onMutate` → `onError`) e invalidación automática de caché.
 */
export function useMutation<TData = unknown, TVars = void, TContext = unknown>(
    opts: UseMutationOptions<TData, TVars, TContext>,
): UseMutationResult<TData, TVars> {
    const client = opts.client ?? getQueryClient();
    const maxRetries = opts.retry ?? 0;
    const baseDelay = opts.retryDelayMs ?? client.config.retryDelayMs;

    const data = signal<TData | undefined>(undefined);
    const error = signal<unknown>(null);
    const status = signal<QueryStatus>("idle");
    const isPending = computed(() => status.value === "pending");
    const isError = computed(() => status.value === "error");
    const isSuccess = computed(() => status.value === "success");

    const mutateAsync = async (variables: TVars): Promise<TData> => {
        batch(() => {
            status.value = "pending";
            error.value = null;
        });
        let ctx: TContext | undefined;
        if (opts.onMutate) {
            ctx = await opts.onMutate(variables);
        }
        let lastErr: unknown;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const res = await opts.mutationFn(variables);
                batch(() => {
                    data.value = res;
                    error.value = null;
                    status.value = "success";
                });
                if (opts.onSuccess) await opts.onSuccess(res, variables, ctx);
                if (opts.invalidateKeys && opts.invalidateKeys.length > 0) {
                    await Promise.all(opts.invalidateKeys.map((k) => client.invalidateQueries(k)));
                }
                if (opts.onSettled) await opts.onSettled(res, null, variables, ctx);
                return res;
            } catch (err) {
                lastErr = err;
                if (attempt < maxRetries) {
                    await sleep(baseDelay * Math.pow(2, attempt));
                    continue;
                }
            }
        }
        batch(() => {
            error.value = lastErr;
            status.value = "error";
        });
        if (opts.onError) await opts.onError(lastErr, variables, ctx);
        if (opts.onSettled) await opts.onSettled(undefined, lastErr, variables, ctx);
        throw lastErr;
    };

    return {
        data,
        error,
        status,
        isPending,
        isError,
        isSuccess,
        mutate: (variables: TVars) => {
            void mutateAsync(variables).catch(() => undefined);
        },
        mutateAsync,
        reset: () => {
            batch(() => {
                data.value = undefined;
                error.value = null;
                status.value = "idle";
            });
        },
    };
}
