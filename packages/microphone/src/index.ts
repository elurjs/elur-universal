// @elurjs/microphone — módulo nativo opcional de grabación de audio universal
// (Android MediaRecorder, Web MediaRecorder, Linux pw-record/arecord, Windows WinMM)
// listo para uso programático o declarativo vía `action.module` en SDUI v2 / A2UI v1.0.

import { ElurFile } from "@elurjs/universal";
import type {
    Invocation,
    ModuleEntry,
    ModuleHandle,
    NativeModuleDef,
} from "@elurjs/universal/native";
import {
    declareModule,
    NATIVE_ABI_VERSION,
    resolveModule,
} from "@elurjs/universal/native";

export const MICROPHONE_MODULE = "microphone";

export const microphoneModuleDef: NativeModuleDef = {
    name: MICROPHONE_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["microphone", "audio-record"],
    platforms: ["android", "web", "linux", "windows"],
    permissions: [
        {
            id: "microphone",
            required: true,
            android: "android.permission.RECORD_AUDIO",
            web: "microphone",
        },
    ],
    fallback: { web: "./src/web.ts" },
    commands: {
        isAvailable: {
            input: {},
            output: { available: "boolean" },
        },
        start: {
            input: {
                sampleRate: "number?",
                maxDurationMs: "number?",
            },
            output: {
                recording: "boolean",
                startedAt: "number?",
                uri: "string?",
            },
        },
        stop: {
            input: {
                includeBase64: "boolean?",
                maxBytes: "number?",
            },
            output: {
                recording: "boolean",
                canceled: "boolean?",
                mimeType: "string?",
                durationMs: "number?",
                size: "number?",
                uri: "string?",
                base64: "string?",
            },
        },
        record: {
            input: {
                durationMs: "number?",
                sampleRate: "number?",
                includeBase64: "boolean?",
                maxBytes: "number?",
            },
            output: {
                canceled: "boolean",
                mimeType: "string?",
                durationMs: "number?",
                size: "number?",
                uri: "string?",
                base64: "string?",
            },
        },
        status: {
            input: {},
            output: {
                recording: "boolean",
                durationMs: "number",
                amplitude: "number?",
            },
        },
    },
};

declareModule(microphoneModuleDef);

export type MicrophoneStatus = {
    recording: boolean;
    durationMs: number;
    amplitude?: number;
};

export type StartRecordingOptions = {
    sampleRate?: number;
    maxDurationMs?: number;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type StopRecordingOptions = {
    includeBase64?: boolean;
    maxBytes?: number;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type RecordAudioOptions = {
    /** Duración fija de la grabación en ms (default: 3000, rango 500..120000). */
    durationMs?: number;
    sampleRate?: number;
    includeBase64?: boolean;
    maxBytes?: number;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type RecordedAudio = {
    canceled?: boolean;
    recording?: boolean;
    mimeType?: string;
    durationMs?: number;
    size?: number;
    uri?: string;
    base64?: string;
};

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

function getHandle(entry?: ModuleEntry | ModuleHandle | null): ModuleHandle | null {
    const resolved = entry !== undefined ? entry : resolveModule(MICROPHONE_MODULE);
    if (!resolved || !isHandle(resolved)) return null;
    return resolved;
}

/** Comprueba si existe micrófono disponible en el dispositivo actual. */
export async function isMicrophoneAvailable(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<boolean> {
    const handle = getHandle(entry);
    if (!handle) return false;
    try {
        const res = (await handle.invoke("isAvailable", {})) as { available?: unknown } | null;
        return res?.available === true;
    } catch {
        return false;
    }
}

/** Inicia grabación continua del micrófono (pide permiso `RECORD_AUDIO` si es necesario). */
export async function startRecording(
    options: StartRecordingOptions = {},
): Promise<{ recording: boolean; startedAt?: number; uri?: string }> {
    const handle = getHandle(options.entry);
    if (!handle) return { recording: false };
    const args: Record<string, unknown> = {};
    if (typeof options.sampleRate === "number" && options.sampleRate > 0) {
        args.sampleRate = Math.round(options.sampleRate);
    }
    if (typeof options.maxDurationMs === "number" && options.maxDurationMs > 0) {
        args.maxDurationMs = Math.round(options.maxDurationMs);
    }
    const res = (await handle.invoke("start", args)) as {
        recording?: boolean;
        startedAt?: number;
        uri?: string;
    } | null;
    return {
        recording: res?.recording === true,
        ...(typeof res?.startedAt === "number" ? { startedAt: res.startedAt } : {}),
        ...(typeof res?.uri === "string" ? { uri: res.uri } : {}),
    };
}

/** Detiene la grabación activa y devuelve metadatos + audio opcional en Base64. */
export async function stopRecording(
    options: StopRecordingOptions = {},
): Promise<RecordedAudio> {
    const handle = getHandle(options.entry);
    if (!handle) return { recording: false, canceled: true };
    const args: Record<string, unknown> = {
        includeBase64: options.includeBase64 !== false,
    };
    if (typeof options.maxBytes === "number" && options.maxBytes > 0) {
        args.maxBytes = Math.round(options.maxBytes);
    }
    const res = (await handle.invoke("stop", args)) as RecordedAudio | null;
    return res ?? { recording: false, canceled: true };
}

/** Graba una nota de voz de duración acotada en un solo paso (`durationMs`, default 3000ms). */
export async function recordAudio(
    options: RecordAudioOptions = {},
): Promise<RecordedAudio> {
    const handle = getHandle(options.entry);
    if (!handle) return { canceled: true };
    const durationMs = typeof options.durationMs === "number"
        ? Math.min(120_000, Math.max(500, Math.round(options.durationMs)))
        : 3000;
    const args: Record<string, unknown> = {
        durationMs,
        includeBase64: options.includeBase64 !== false,
    };
    if (typeof options.sampleRate === "number" && options.sampleRate > 0) {
        args.sampleRate = Math.round(options.sampleRate);
    }
    if (typeof options.maxBytes === "number" && options.maxBytes > 0) {
        args.maxBytes = Math.round(options.maxBytes);
    }
    const res = (await handle.invoke("record", args)) as RecordedAudio | null;
    return res ?? { canceled: true };
}

/** Consulta si hay una grabación activa, su duración transcurrida y nivel de amplitud. */
export async function getMicrophoneStatus(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<MicrophoneStatus> {
    const handle = getHandle(entry);
    if (!handle) return { recording: false, durationMs: 0, amplitude: 0 };
    try {
        const res = (await handle.invoke("status", {})) as MicrophoneStatus | null;
        return {
            recording: res?.recording === true,
            durationMs: typeof res?.durationMs === "number" ? res.durationMs : 0,
            amplitude: typeof res?.amplitude === "number" ? res.amplitude : 0,
        };
    } catch {
        return { recording: false, durationMs: 0, amplitude: 0 };
    }
}

function decodeBase64(b64: string): Uint8Array {
    const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
    if (!clean.length) return new Uint8Array(0);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const lookup = new Int16Array(128).fill(-1);
    for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i;
    const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    const out = new Uint8Array(Math.max(0, Math.floor((clean.length * 3) / 4) - pad));
    let j = 0;
    for (let i = 0; i < clean.length; i += 4) {
        const a = Math.max(0, lookup[clean.charCodeAt(i)] ?? 0);
        const b = Math.max(0, lookup[clean.charCodeAt(i + 1)] ?? 0);
        const c = clean[i + 2] === "=" ? 0 : Math.max(0, lookup[clean.charCodeAt(i + 2)] ?? 0);
        const d = clean[i + 3] === "=" ? 0 : Math.max(0, lookup[clean.charCodeAt(i + 3)] ?? 0);
        const n = (a << 18) | (b << 12) | (c << 6) | d;
        if (j < out.length) out[j++] = (n >> 16) & 0xff;
        if (j < out.length) out[j++] = (n >> 8) & 0xff;
        if (j < out.length) out[j++] = n & 0xff;
    }
    return out;
}

/** Convierte un audio grabado con `base64` en un `ElurFile` listo para `ElurFormData`. */
export function recordedAudioToElurFile(
    audio: RecordedAudio,
    fileName = `audio-${Date.now()}.m4a`,
): ElurFile | null {
    if (audio.canceled || !audio.base64) return null;
    return new ElurFile([decodeBase64(audio.base64)], fileName, {
        type: audio.mimeType || "audio/mp4",
    });
}

export interface MemoryMicrophoneDriver extends ModuleHandle {
    readonly calls: Array<{ command: string; args: Record<string, unknown> }>;
}

/** Driver determinista en memoria para tests unitarios, SSR y simulaciones. */
export function createMemoryMicrophoneDriver(opts?: {
    available?: boolean;
    sampleAudio?: Partial<RecordedAudio>;
}): MemoryMicrophoneDriver {
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    let recording = false;
    let startedAt = 0;
    const defaultB64 = "UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";
    return {
        name: MICROPHONE_MODULE,
        def: microphoneModuleDef,
        calls,
        on: () => () => {},
        createObject: async () => {
            throw new Error("[elur/microphone] hostObjects no soportados en driver de memoria");
        },
        requestPermission: async () => true,
        invoke(command: string, args: Record<string, unknown> = {}): Invocation {
            const p = (async () => {
                calls.push({ command, args });
                if (command === "isAvailable") {
                    return { available: opts?.available !== false };
                }
                if (command === "start") {
                    recording = true;
                    startedAt = Date.now();
                    return { recording: true, startedAt, uri: "memory://rec.m4a" };
                }
                if (command === "status") {
                    return {
                        recording,
                        durationMs: recording ? Math.max(100, Date.now() - startedAt) : 0,
                        amplitude: recording ? 0.42 : 0,
                    };
                }
                if (command === "stop") {
                    if (!recording) return { recording: false, canceled: true };
                    const dur = Math.max(250, Date.now() - startedAt);
                    recording = false;
                    const b64 = opts?.sampleAudio?.base64 ?? defaultB64;
                    return {
                        recording: false,
                        canceled: false,
                        mimeType: opts?.sampleAudio?.mimeType ?? "audio/mp4",
                        durationMs: opts?.sampleAudio?.durationMs ?? dur,
                        size: opts?.sampleAudio?.size ?? b64.length,
                        uri: opts?.sampleAudio?.uri ?? "memory://rec.m4a",
                        ...(args.includeBase64 !== false ? { base64: b64 } : {}),
                    };
                }
                if (command === "record") {
                    const dur = typeof args.durationMs === "number" ? args.durationMs : 3000;
                    const b64 = opts?.sampleAudio?.base64 ?? defaultB64;
                    return {
                        canceled: false,
                        mimeType: opts?.sampleAudio?.mimeType ?? "audio/mp4",
                        durationMs: opts?.sampleAudio?.durationMs ?? dur,
                        size: opts?.sampleAudio?.size ?? b64.length,
                        uri: opts?.sampleAudio?.uri ?? "memory://voice-note.m4a",
                        ...(args.includeBase64 !== false ? { base64: b64 } : {}),
                    };
                }
                throw new Error(`comando microphone desconocido: ${command}`);
            })();
            return Object.assign(p, { cancel() {} });
        },
    };
}
