// src/sdui/telemetry.ts — observabilidad end-to-end OpenTelemetry + W3C Trace
// Context (`traceparent`, ADR-0238 §E2). Opt-in (desactivado por defecto con
// muestreo configurable `samplingRate`), 100 % DOM-free.

export type ParsedTraceparent = {
    version: string;
    traceId: string;
    parentId: string;
    traceFlags: string;
    sampled: boolean;
};

const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE = "00000000000000000000000000000000";
const ZERO_SPAN = "0000000000000000";

function randomHex(len: number): string {
    const hex = "0123456789abcdef";
    let out = "";
    const g = globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } };
    if (g.crypto && typeof g.crypto.getRandomValues === "function") {
        try {
            const buf = new Uint8Array(Math.ceil(len / 2));
            g.crypto.getRandomValues(buf);
            for (let i = 0; i < buf.length && out.length < len; i++) {
                out += hex[buf[i] >>> 4];
                if (out.length < len) out += hex[buf[i] & 0xf];
            }
            return out;
        } catch {
            // ADR-0198: en motores embebidos sin CSPRNG host, los trace/span IDs
            // de correlación OTel (no criptográficos) degradan a PRNG determinista.
        }
    }
    for (let i = 0; i < len; i++) {
        out += hex[Math.floor(Math.random() * 16)];
    }
    return out;
}

/** Parsea una cabecera W3C Trace Context `traceparent`. Devuelve `null` si es inválida. */
export function parseTraceparent(header: string | null | undefined): ParsedTraceparent | null {
    if (typeof header !== "string") return null;
    const m = TRACEPARENT_RE.exec(header.trim().toLowerCase());
    if (!m) return null;
    if (m[2] === ZERO_TRACE || m[3] === ZERO_SPAN) return null;
    const flags = parseInt(m[4], 16);
    return {
        version: m[1],
        traceId: m[2],
        parentId: m[3],
        traceFlags: m[4],
        sampled: (flags & 1) === 1,
    };
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
    return `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`;
}

/** Crea un span hijo W3C propagando `traceId` si hay `parentTraceparent` válido. */
export function createChildTraceparent(
    parentTraceparent?: string | null,
    samplingRate = 1.0,
): { traceId: string; spanId: string; parentSpanId?: string; traceparent: string; sampled: boolean } {
    const parsed = parseTraceparent(parentTraceparent);
    const traceId = parsed ? parsed.traceId : randomHex(32);
    const spanId = randomHex(16);
    const sampled = parsed ? parsed.sampled : Math.random() < samplingRate;
    return {
        traceId,
        spanId,
        ...(parsed ? { parentSpanId: parsed.parentId } : {}),
        traceparent: formatTraceparent(traceId, spanId, sampled),
        sampled,
    };
}

export type TelemetrySpanRecord = {
    name: string;
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    startMs: number;
    endMs: number;
    durationMs: number;
    status: "ok" | "error";
    attributes: Record<string, string | number | boolean>;
};

export interface ActiveTelemetrySpan {
    readonly traceparent: string;
    readonly traceId: string;
    readonly spanId: string;
    setAttribute(key: string, value: string | number | boolean): void;
    end(status?: "ok" | "error"): void;
}

export type SduiMetricsSnapshot = {
    inspectCount: number;
    inspectTotalMs: number;
    signCount: number;
    signTotalMs: number;
    publishCount: number;
    patchO1Count: number;
    remountCount: number;
    activeClients: number;
    rejectsByRule: Record<string, number>;
};

export interface SduiTelemetry {
    readonly enabled: boolean;
    startSpan(
        name: string,
        parentTraceparent?: string | null,
        attrs?: Record<string, string | number | boolean>,
    ): ActiveTelemetrySpan;
    recordInspect(durationMs: number): void;
    recordSign(durationMs: number): void;
    recordPublish(kind: "sdui" | "a2ui-patch" | "a2ui-remount"): void;
    recordReject(rule: string): void;
    setActiveClients(count: number): void;
    metrics(): SduiMetricsSnapshot;
    exportSpans(): TelemetrySpanRecord[];
    reset(): void;
}

/** Colector OpenTelemetry-compatible ligero (opt-in: `enabled: false` por
 *  defecto para coste cero cuando no se activa). */
export function createSduiTelemetry(opts?: {
    enabled?: boolean;
    samplingRate?: number;
    maxSpans?: number;
}): SduiTelemetry {
    const enabled = opts?.enabled === true;
    const samplingRate = opts?.samplingRate ?? 1.0;
    const maxSpans = opts?.maxSpans ?? 500;

    const spans: TelemetrySpanRecord[] = [];
    const m: SduiMetricsSnapshot = {
        inspectCount: 0,
        inspectTotalMs: 0,
        signCount: 0,
        signTotalMs: 0,
        publishCount: 0,
        patchO1Count: 0,
        remountCount: 0,
        activeClients: 0,
        rejectsByRule: {},
    };

    return {
        enabled,
        startSpan(name, parentTraceparent, attrs) {
            const ctx = createChildTraceparent(parentTraceparent, enabled ? samplingRate : 0);
            const startMs = Date.now();
            const attributes: Record<string, string | number | boolean> = { ...(attrs ?? {}) };
            let ended = false;
            return {
                traceparent: ctx.traceparent,
                traceId: ctx.traceId,
                spanId: ctx.spanId,
                setAttribute(k, v) {
                    attributes[k] = v;
                },
                end(status = "ok") {
                    if (ended || !enabled || !ctx.sampled) return;
                    ended = true;
                    const endMs = Date.now();
                    spans.push({
                        name,
                        traceId: ctx.traceId,
                        spanId: ctx.spanId,
                        ...(ctx.parentSpanId ? { parentSpanId: ctx.parentSpanId } : {}),
                        startMs,
                        endMs,
                        durationMs: Math.max(0, endMs - startMs),
                        status,
                        attributes,
                    });
                    if (spans.length > maxSpans) spans.splice(0, spans.length - maxSpans);
                },
            };
        },
        recordInspect(durationMs) {
            if (!enabled) return;
            m.inspectCount++;
            m.inspectTotalMs += Math.max(0, durationMs);
        },
        recordSign(durationMs) {
            if (!enabled) return;
            m.signCount++;
            m.signTotalMs += Math.max(0, durationMs);
        },
        recordPublish(kind) {
            if (!enabled) return;
            m.publishCount++;
            if (kind === "a2ui-patch") m.patchO1Count++;
            else if (kind === "a2ui-remount") m.remountCount++;
        },
        recordReject(rule) {
            if (!enabled) return;
            m.rejectsByRule[rule] = (m.rejectsByRule[rule] ?? 0) + 1;
        },
        setActiveClients(count) {
            m.activeClients = Math.max(0, count);
        },
        metrics() {
            return {
                ...m,
                rejectsByRule: { ...m.rejectsByRule },
            };
        },
        exportSpans() {
            return spans.slice();
        },
        reset() {
            spans.length = 0;
            m.inspectCount = 0;
            m.inspectTotalMs = 0;
            m.signCount = 0;
            m.signTotalMs = 0;
            m.publishCount = 0;
            m.patchO1Count = 0;
            m.remountCount = 0;
            m.rejectsByRule = {};
        },
    };
}
