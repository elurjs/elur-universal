// @elurjs/camera — módulo nativo opcional de cámara universal (Android, Web,
// Linux, Windows) para captura de foto y video, listo para usarse de forma
// programática o declarativa vía `action.module` en SDUI v2 / A2UI v1.0.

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

export const CAMERA_MODULE = "camera";

export const cameraModuleDef: NativeModuleDef = {
    name: CAMERA_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["camera"],
    platforms: ["android", "web", "linux", "windows"],
    permissions: [
        {
            id: "camera",
            required: true,
            android: "android.permission.CAMERA",
            web: "camera",
        },
    ],
    fallback: { web: "./src/web.ts" },
    commands: {
        isAvailable: {
            input: {},
            output: { available: "boolean", hasFront: "boolean?", hasBack: "boolean?" },
        },
        capturePhoto: {
            input: {
                facing: "string?",
                quality: "number?",
                maxDimension: "number?",
                includeBase64: "boolean?",
            },
            output: {
                canceled: "boolean",
                mimeType: "string?",
                width: "number?",
                height: "number?",
                size: "number?",
                uri: "string?",
                base64: "string?",
                dataUri: "string?",
            },
        },
        captureVideo: {
            input: {
                facing: "string?",
                maxDurationSec: "number?",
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
    },
};

declareModule(cameraModuleDef);

export type CameraFacing = "back" | "front";

export type CameraAvailability = {
    available: boolean;
    hasFront?: boolean;
    hasBack?: boolean;
};

export type CapturePhotoOptions = {
    /** Cámara preferida: `"back"` (default) o `"front"`. */
    facing?: CameraFacing;
    /** Calidad JPEG entre 10 y 100 (default: 85). */
    quality?: number;
    /** Dimensión máxima (ancho o alto en px) para redimensionar opcionalmente. */
    maxDimension?: number;
    /** Incluir `base64` y `dataUri` en la respuesta (default: `true`). */
    includeBase64?: boolean;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type CapturedPhoto = {
    canceled: boolean;
    mimeType?: string;
    width?: number;
    height?: number;
    size?: number;
    uri?: string;
    base64?: string;
    dataUri?: string;
};

export type CaptureVideoOptions = {
    facing?: CameraFacing;
    /** Duración máxima en segundos (default: 30). */
    maxDurationSec?: number;
    includeBase64?: boolean;
    maxBytes?: number;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type CapturedVideo = {
    canceled: boolean;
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
    const resolved = entry !== undefined ? entry : resolveModule(CAMERA_MODULE);
    if (!resolved || !isHandle(resolved)) return null;
    return resolved;
}

/** Comprueba si el dispositivo actual dispone de cámara usable. Fail-closed: `false` si el módulo no está registrado. */
export async function isCameraAvailable(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<CameraAvailability> {
    const handle = getHandle(entry);
    if (!handle) return { available: false };
    try {
        const res = (await handle.invoke("isAvailable", {})) as CameraAvailability | null;
        return {
            available: res?.available === true,
            ...(typeof res?.hasFront === "boolean" ? { hasFront: res.hasFront } : {}),
            ...(typeof res?.hasBack === "boolean" ? { hasBack: res.hasBack } : {}),
        };
    } catch {
        return { available: false };
    }
}

/** Abre la cámara nativa del SO y captura una fotografía. */
export async function capturePhoto(
    options: CapturePhotoOptions = {},
): Promise<CapturedPhoto> {
    const handle = getHandle(options.entry);
    if (!handle) return { canceled: true };
    const args: Record<string, unknown> = {
        facing: options.facing ?? "back",
        quality: typeof options.quality === "number" ? Math.min(100, Math.max(10, Math.round(options.quality))) : 85,
        includeBase64: options.includeBase64 !== false,
    };
    if (typeof options.maxDimension === "number" && options.maxDimension > 0) {
        args.maxDimension = Math.round(options.maxDimension);
    }
    const res = (await handle.invoke("capturePhoto", args)) as CapturedPhoto | null;
    if (!res || res.canceled) return { canceled: true };
    return res;
}

/** Abre la cámara nativa del SO y graba un video corto. */
export async function captureVideo(
    options: CaptureVideoOptions = {},
): Promise<CapturedVideo> {
    const handle = getHandle(options.entry);
    if (!handle) return { canceled: true };
    const args: Record<string, unknown> = {
        facing: options.facing ?? "back",
        maxDurationSec: typeof options.maxDurationSec === "number" && options.maxDurationSec > 0
            ? Math.round(options.maxDurationSec)
            : 30,
        includeBase64: options.includeBase64 === true,
    };
    if (typeof options.maxBytes === "number" && options.maxBytes > 0) {
        args.maxBytes = Math.round(options.maxBytes);
    }
    const res = (await handle.invoke("captureVideo", args)) as CapturedVideo | null;
    if (!res || res.canceled) return { canceled: true };
    return res;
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

/** Convierte una foto capturada con `base64` en un `ElurFile` listo para `ElurFormData`. */
export function capturedPhotoToElurFile(
    photo: CapturedPhoto,
    fileName = `photo-${Date.now()}.jpg`,
): ElurFile | null {
    if (photo.canceled || !photo.base64) return null;
    return new ElurFile([decodeBase64(photo.base64)], fileName, {
        type: photo.mimeType || "image/jpeg",
    });
}

export interface MemoryCameraDriver extends ModuleHandle {
    readonly calls: Array<{ command: string; args: Record<string, unknown> }>;
}

/** Driver determinista en memoria para tests unitarios, SSR y simulaciones. */
export function createMemoryCameraDriver(opts?: {
    available?: boolean;
    photo?: Partial<CapturedPhoto>;
    video?: Partial<CapturedVideo>;
    cancelNext?: boolean;
}): MemoryCameraDriver {
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const defaultB64 = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
    let cancelNext = opts?.cancelNext === true;
    return {
        name: CAMERA_MODULE,
        def: cameraModuleDef,
        calls,
        on: () => () => {},
        createObject: async () => {
            throw new Error("[elur/camera] hostObjects no soportados en driver de memoria");
        },
        requestPermission: async () => true,
        invoke(command: string, args: Record<string, unknown> = {}): Invocation {
            const p = (async () => {
                calls.push({ command, args });
                if (command === "isAvailable") {
                    const av = opts?.available !== false;
                    return { available: av, hasFront: av, hasBack: av };
                }
                if (command === "capturePhoto") {
                    if (cancelNext) {
                        cancelNext = false;
                        return { canceled: true };
                    }
                    const b64 = opts?.photo?.base64 ?? defaultB64;
                    const mime = opts?.photo?.mimeType ?? "image/jpeg";
                    return {
                        canceled: false,
                        mimeType: mime,
                        width: opts?.photo?.width ?? 640,
                        height: opts?.photo?.height ?? 480,
                        size: opts?.photo?.size ?? b64.length,
                        uri: opts?.photo?.uri ?? "memory://photo.jpg",
                        ...(args.includeBase64 !== false
                            ? { base64: b64, dataUri: `data:${mime};base64,${b64}` }
                            : {}),
                    };
                }
                if (command === "captureVideo") {
                    if (cancelNext) {
                        cancelNext = false;
                        return { canceled: true };
                    }
                    return {
                        canceled: false,
                        mimeType: opts?.video?.mimeType ?? "video/mp4",
                        durationMs: opts?.video?.durationMs ?? 3000,
                        size: opts?.video?.size ?? 120_000,
                        uri: opts?.video?.uri ?? "memory://video.mp4",
                    };
                }
                throw new Error(`comando camera desconocido: ${command}`);
            })();
            return Object.assign(p, { cancel() {} });
        },
    };
}
