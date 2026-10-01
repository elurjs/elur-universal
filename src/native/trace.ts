// CONTRATO — traza de módulos (ADR-0106). DOM-free.
// Ring buffer acotado de tráfico JS↔host por el canal de Commands:
// calls salientes, results entrantes y eventos. Pensado para
// `elur debug`/inspección — los canales ya son observables por logcat;
// esto da la vista estructurada con latencias sin tooling nativo.
// Siempre graba (256 entradas ~O(KB) — coste despreciable); el live-
// mirror a console es opt-in por setModuleTraceLive(true).

export type ModuleTraceDir = "call" | "result" | "event" | "error";

export type ModuleTraceEntry = {
    /** ms epoch — Date.now. */
    ts: number;
    dir: ModuleTraceDir;
    /** Presente en call/result/error. */
    callId?: number;
    module: string;
    /** command o nombre de evento. */
    name: string;
    /** args serializados truncados (MAX_ARG_CHARS) — debug, no payload. */
    args?: string;
    /** result: resumen del payload truncado. */
    data?: string;
    /** result: ms desde el call que lo originó. */
    ms?: number;
    /** result !ok: código ModuleErrorCode. */
    code?: string;
};

const MAX_ARG_CHARS = 240;
const DEFAULT_CAPACITY = 256;

export type ModuleTrace = {
    record(e: ModuleTraceEntry): void;
    /** Últimas n entradas (default todas las retenidas). */
    last(n?: number): ModuleTraceEntry[];
    /** Una línea JSON por entrada — consumible por `elur debug`. */
    toNDJSON(n?: number): string;
    clear(): void;
    readonly size: number;
};

function summarize(v: unknown): string {
    let s: string;
    try {
        s = JSON.stringify(v) ?? "undefined";
    } catch {
        s = "[unserializable]";
    }
    return s.length > MAX_ARG_CHARS ? s.slice(0, MAX_ARG_CHARS) + "…" : s;
}

export function createModuleTrace(capacity = DEFAULT_CAPACITY): ModuleTrace {
    let buf: ModuleTraceEntry[] = new Array(capacity);
    let head = 0;   // siguiente posición de escritura
    let count = 0;  // entradas válidas (≤ capacity)

    return {
        record(e) {
            buf[head] = e;
            head = (head + 1) % capacity;
            if (count < capacity) count++;
            if (liveMirror) {
                // console → logcat en Android (el bridge instala console.*);
                // en web/Node cae a la consola habitual.
                console.log("[mod-trace] " + JSON.stringify(e));
            }
        },
        last(n) {
            const k = n === undefined ? count : Math.min(n, count);
            const out: ModuleTraceEntry[] = [];
            for (let i = 0; i < k; i++) {
                // del más viejo al más nuevo dentro de la ventana
                out.push(buf[(head - k + i + capacity) % capacity]);
            }
            return out;
        },
        toNDJSON(n) {
            return this.last(n).map((e) => JSON.stringify(e)).join("\n");
        },
        clear() { count = 0; head = 0; },
        get size() { return count; },
    };
}

/** Trunca un payload para la traza — nunca escribe datos crudos
 *  completos (la traza es diagnóstico, no transporte). */
export function traceSummarize(v: unknown): string {
    return summarize(v);
}

// Live-mirror opt-in: cada entry además sale por console.log (visible
// en logcat como [mod-trace] …) — el interruptor lo puede poner la app
// en dev (p.ej. tras un shake o un flag de build).
let liveMirror = false;
export function setModuleTraceLive(on: boolean): void { liveMirror = !!on; }
export function moduleTraceLive(): boolean { return liveMirror; }
