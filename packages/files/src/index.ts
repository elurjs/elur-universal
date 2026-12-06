// @elurjs/files — selector universal opcional de archivos e imágenes (ADR-0242).
// Contrato DOM-free compatible con Android (`ACTION_OPEN_DOCUMENT` sobre
// `ElurActivityResultGate`), Web (`<input type="file">`), Linux (`zenity`) y
// Windows (`GetOpenFileNameW`), listo para integrarse con `ElurFormData`.

import { ElurFile } from "@elurjs/universal";
import type {
    ModuleEntry,
    ModuleHandle,
    NativeModuleDef,
} from "@elurjs/universal/native";
import {
    declareModule,
    NATIVE_ABI_VERSION,
    resolveModule,
} from "@elurjs/universal/native";

export const FILES_MODULE = "files";

export const filesModuleDef: NativeModuleDef = {
    name: FILES_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["file-picker", "image-picker"],
    platforms: ["android", "web", "linux", "windows"],
    fallback: { web: "./src/web.ts" },
    commands: {
        pick: {
            input: {
                accept: "string[]?",
                multiple: "boolean?",
                source: "string?",
                includeBase64: "boolean?",
                maxBytes: "number?",
            },
            output: {
                canceled: "boolean",
                files: "PickedFile[]",
            },
        },
    },
};

declareModule(filesModuleDef);

export type PickFileSource = "files" | "gallery" | "camera";

export type PickFilesOptions = {
    /** Tipos MIME o extensiones permitidas (p.ej. `["image/*"]`, `[".pdf"]`). */
    accept?: string[];
    /** Permitir selección múltiple (default: `false`). */
    multiple?: boolean;
    /** Origen sugerido en móvil (`"files"` | `"gallery"` | `"camera"`, default: `"files"`). */
    source?: PickFileSource;
    /** Devolver contenido en Base64 para subir con `ElurFormData` (default: `true`). */
    includeBase64?: boolean;
    /** Límite de tamaño por archivo en bytes (default: 10 MiB). */
    maxBytes?: number;
    entry?: ModuleEntry | ModuleHandle | null;
};

export type PickedFile = {
    name: string;
    mimeType: string;
    size: number;
    uri?: string;
    base64?: string;
};

export type PickFilesResult = {
    canceled: boolean;
    files: PickedFile[];
};

export function base64ToBytes(b64: string): Uint8Array {
    const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const lookup = new Int16Array(128).fill(-1);
    for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i;
    const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    const out = new Uint8Array(Math.max(0, (clean.length * 3) / 4 - pad));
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

/** Convierte un `PickedFile` (con `base64`) en un `ElurFile` listo para `ElurFormData`. */
export function pickedFileToElurFile(f: PickedFile): ElurFile {
    const bytes = f.base64 ? base64ToBytes(f.base64) : new Uint8Array(0);
    return new ElurFile([bytes], f.name, { type: f.mimeType || "application/octet-stream" });
}

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/** Abre el selector nativo de archivos o imágenes (`files.pick`) con fallback DOM en Web. */
export async function pickFiles(opts?: PickFilesOptions): Promise<PickFilesResult> {
    const entry = opts?.entry !== undefined ? opts.entry : resolveModule(FILES_MODULE);
    if (entry && isHandle(entry)) {
        const r = (await entry.invoke("pick", {
            accept: opts?.accept ?? ["*/*"],
            multiple: opts?.multiple ?? false,
            source: opts?.source ?? "files",
            includeBase64: opts?.includeBase64 !== false,
            maxBytes: opts?.maxBytes ?? 10 * 1024 * 1024,
        })) as { canceled?: unknown; files?: unknown } | null;
        if (!r || r.canceled) return { canceled: true, files: [] };
        const files = Array.isArray(r.files) ? (r.files as PickedFile[]) : [];
        return { canceled: files.length === 0, files };
    }

    // Fallback Web DOM (`<input type="file">`) cuando existe `document`.
    const doc = (globalThis as { document?: Document }).document;
    if (doc && typeof doc.createElement === "function") {
        return pickFilesViaDom(doc, opts);
    }

    return { canceled: true, files: [] };
}

/** Helper DOM reutilizado tanto en fallback directo como en `@elurjs/files/web`. */
export function pickFilesViaDom(
    doc: Document,
    opts?: PickFilesOptions,
): Promise<PickFilesResult> {
    return new Promise<PickFilesResult>((resolve) => {
        const input = doc.createElement("input");
        input.type = "file";
        if (opts?.accept?.length) input.accept = opts.accept.join(",");
        if (opts?.multiple) input.multiple = true;
        if (opts?.source === "camera") input.setAttribute("capture", "environment");
        input.style.display = "none";
        let settled = false;
        const finish = (res: PickFilesResult) => {
            if (settled) return;
            settled = true;
            input.remove();
            resolve(res);
        };
        input.addEventListener("change", async () => {
            const list = input.files;
            if (!list || list.length === 0) {
                finish({ canceled: true, files: [] });
                return;
            }
            const out: PickedFile[] = [];
            const wantB64 = opts?.includeBase64 !== false;
            const maxBytes = opts?.maxBytes ?? 10 * 1024 * 1024;
            for (let i = 0; i < list.length; i++) {
                const f = list.item(i);
                if (!f) continue;
                let base64: string | undefined;
                if (wantB64 && f.size <= maxBytes && typeof f.arrayBuffer === "function") {
                    const ab = await f.arrayBuffer();
                    const bytes = new Uint8Array(ab);
                    let bin = "";
                    for (let k = 0; k < bytes.length; k++) bin += String.fromCharCode(bytes[k]);
                    base64 = typeof btoa === "function" ? btoa(bin) : undefined;
                }
                out.push({
                    name: f.name,
                    mimeType: f.type || "application/octet-stream",
                    size: f.size,
                    ...(base64 !== undefined ? { base64 } : {}),
                });
            }
            finish({ canceled: out.length === 0, files: out });
        });
        input.addEventListener("cancel", () => finish({ canceled: true, files: [] }));
        doc.body?.appendChild(input);
        input.click();
    });
}

/** Conveniencia para seleccionar una o varias imágenes de galería o cámara. */
export function pickImage(
    opts?: Omit<PickFilesOptions, "accept" | "source"> & { source?: "gallery" | "camera" },
): Promise<PickFilesResult> {
    return pickFiles({
        ...opts,
        accept: ["image/*"],
        source: opts?.source ?? "gallery",
    });
}
