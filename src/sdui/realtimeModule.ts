// src/sdui/realtimeModule.ts — contrato de transporte realtime nativo
// (SSE/WebSocket multiplexado, ADR-0235 §A7) con reconexión exponencial +
// `Last-Event-ID` y degradación automática a long-polling. DOM-free.

import {
    declareModule, NATIVE_ABI_VERSION, resolveModule,
    type ModuleEntry, type ModuleHandle, type NativeModuleDef,
} from "../native/module";
import type { SduiTransport } from "./client";

export const REALTIME_MODULE = "realtime";

/** Contrato del módulo nativo opcional `"realtime"` (Android OkHttp,
 *  Linux libsoup-3.0, Windows WinHttp/WinRT) sobre el bus de eventos de
 *  módulos (ADR-0076 / ADR-0235). */
export const realtimeModuleDef: NativeModuleDef = {
    name: REALTIME_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["sse-stream", "websocket"],
    platforms: ["android", "linux", "windows"],
    commands: {
        open: {
            input: {
                url: "string",
                protocol: "string",
                lastEventId: "string",
            },
            output: { streamId: "string" },
        },
        close: {
            input: { streamId: "string" },
            output: { ok: "boolean" },
        },
    },
    events: {
        message: { class: "discrete" },
        error: { class: "discrete" },
        closed: { class: "discrete" },
    },
};

declareModule(realtimeModuleDef);

export type RealtimeClientOpts = {
    baseUrl: string;
    /** Callback para cada evento JSON recibido (SSE o poll fallback). */
    onEvent: (ev: Record<string, unknown>, eventId?: string) => void | Promise<void>;
    onStatus?: (status: "connected" | "reconnecting" | "polling" | "closed") => void;
    /** Transporte HTTP para fallback a polling si el entorno bloquea streams. */
    pollTransport?: SduiTransport;
    /** Módulo nativo `"realtime"` (default: `resolveModule("realtime")`). */
    nativeEntry?: ModuleEntry | ModuleHandle | null;
    /** Intervalo inicial de backoff en ms (default 500, máx 15000). */
    baseBackoffMs?: number;
    /** Intervalo del fallback long-poll en ms cuando no hay SSE/WS (default 2000). */
    pollIntervalMs?: number;
};

export type RealtimeClientHandle = {
    mode(): "native-sse" | "web-sse" | "poll-fallback" | "stopped";
    lastEventId(): string;
    close(): void;
};

function isHandle(e: ModuleEntry | ModuleHandle | null | undefined): e is ModuleHandle {
    return !!e && typeof (e as ModuleHandle).invoke === "function";
}

/** Calcula retardo de reconexión con backoff exponencial acotado + jitter. */
export function computeBackoffMs(attempt: number, baseMs = 500, maxMs = 15000): number {
    const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.min(attempt, 8)));
    const jitter = Math.floor(exp * 0.2 * Math.random());
    return Math.min(maxMs, exp + jitter);
}

/** Inicia una conexión realtime multiplexada con preferencia:
 *  1) Módulo nativo `"realtime"` (SSE/WS sin polling 400 ms en Android/Linux/Win)
 *  2) Web `EventSource` con reconexión y `Last-Event-ID`
 *  3) Degradación automática a polling HTTP solo si el entorno bloquea streams. */
export function createRealtimeClient(opts: RealtimeClientOpts): RealtimeClientHandle {
    const base = opts.baseUrl.replace(/\/+$/, "");
    let stopped = false;
    let lastId = "";
    let rev = 0;
    let curMode: "native-sse" | "web-sse" | "poll-fallback" | "stopped" = "stopped";
    let timer: ReturnType<typeof setTimeout> | null = null;
    let nativeStreamId = "";
    let unsubNative: (() => void) | null = null;
    let webEs: { close(): void } | null = null;

    const entry = opts.nativeEntry !== undefined
        ? opts.nativeEntry : resolveModule(REALTIME_MODULE);

    if (isHandle(entry)) {
        curMode = "native-sse";
        const onMsg = (payload: unknown) => {
            if (stopped || !payload || typeof payload !== "object") return;
            const p = payload as { streamId?: string; id?: string; data?: string };
            if (nativeStreamId && p.streamId && p.streamId !== nativeStreamId) return;
            if (typeof p.id === "string" && p.id) lastId = p.id;
            if (typeof p.data === "string") {
                try {
                    const parsed = JSON.parse(p.data) as Record<string, unknown>;
                    if (typeof parsed.rev === "number") rev = parsed.rev;
                    void opts.onEvent(parsed, lastId || undefined);
                } catch { /* ignorar frame malformado */ }
            }
        };
        if (typeof entry.on === "function") {
            unsubNative = entry.on("message", onMsg);
        }
        void entry.invoke("open", {
            url: `${base}/stream`,
            protocol: "sse",
            lastEventId: lastId,
        }).then((r) => {
            const o = r as { streamId?: string } | null;
            if (o && typeof o.streamId === "string") nativeStreamId = o.streamId;
            opts.onStatus?.("connected");
        }).catch(() => {
            if (!stopped) startPollFallback();
        });
    } else if (typeof (globalThis as { EventSource?: unknown }).EventSource === "function") {
        curMode = "web-sse";
        const ES = (globalThis as unknown as {
            EventSource: new (u: string) => {
                onmessage: ((e: { data: string; lastEventId?: string }) => void) | null;
                onopen: (() => void) | null;
                onerror: (() => void) | null;
                close(): void;
            };
        }).EventSource;
        const es = new ES(`${base}/stream`);
        webEs = es;
        es.onopen = () => { opts.onStatus?.("connected"); };
        es.onmessage = (msg) => {
            if (stopped) return;
            if (msg.lastEventId) lastId = msg.lastEventId;
            try {
                const parsed = JSON.parse(msg.data) as Record<string, unknown>;
                if (typeof parsed.rev === "number") rev = parsed.rev;
                void opts.onEvent(parsed, lastId || undefined);
            } catch { /* ignorar */ }
        };
        es.onerror = () => { opts.onStatus?.("reconnecting"); };
    } else {
        startPollFallback();
    }

    function startPollFallback(): void {
        if (stopped || !opts.pollTransport) return;
        curMode = "poll-fallback";
        opts.onStatus?.("polling");
        let attempt = 0;
        const interval = opts.pollIntervalMs ?? 2000;
        const tick = () => {
            if (stopped || !opts.pollTransport) return;
            void opts.pollTransport({
                method: "GET",
                url: `${base}/poll?since=${rev}`,
            }).then((r) => {
                attempt = 0;
                if (r.status === 200 && r.body) {
                    const parsed = JSON.parse(r.body) as Record<string, unknown>;
                    if (typeof parsed.rev === "number") rev = parsed.rev;
                    void opts.onEvent(parsed);
                }
            }).catch(() => {
                attempt++;
            }).finally(() => {
                if (!stopped) {
                    const delay = attempt > 0
                        ? computeBackoffMs(attempt, opts.baseBackoffMs ?? 500)
                        : interval;
                    timer = setTimeout(tick, delay);
                }
            });
        };
        tick();
    }

    return {
        mode: () => (stopped ? "stopped" : curMode),
        lastEventId: () => lastId,
        close() {
            if (stopped) return;
            stopped = true;
            curMode = "stopped";
            if (timer) clearTimeout(timer);
            webEs?.close();
            unsubNative?.();
            if (isHandle(entry) && nativeStreamId) {
                void entry.invoke("close", { streamId: nativeStreamId }).catch(() => {});
            }
            opts.onStatus?.("closed");
        },
    };
}
