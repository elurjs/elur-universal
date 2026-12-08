// @elurjs/camera/web — binding Web del módulo "camera" sobre
// `navigator.mediaDevices.getUserMedia` + overlay nativo de captura en canvas/MediaRecorder.

import { registerWebModule } from "@elurjs/universal/native";
import type { CapturedPhoto, CapturedVideo } from "./index";

async function capturePhotoWeb(args: {
    facing?: string;
    quality?: number;
    maxDimension?: number;
    includeBase64?: boolean;
}): Promise<CapturedPhoto> {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    const doc = (globalThis as { document?: Document }).document;
    if (!nav?.mediaDevices?.getUserMedia || !doc?.body) {
        return { canceled: true };
    }
    const facingMode = args.facing === "front" ? "user" : "environment";
    const quality = typeof args.quality === "number"
        ? Math.min(1, Math.max(0.1, args.quality / 100))
        : 0.85;
    let stream: MediaStream;
    try {
        stream = await nav.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } },
            audio: false,
        });
    } catch {
        return { canceled: true };
    }

    return new Promise<CapturedPhoto>((resolve) => {
        const overlay = doc.createElement("div");
        overlay.setAttribute("data-elur-camera-modal", "1");
        overlay.style.cssText = [
            "position:fixed", "inset:0", "z-index:999999",
            "background:rgba(8,15,28,0.94)", "display:flex",
            "flex-direction:column", "align-items:center", "justify-content:center",
            "gap:16px", "padding:20px", "font-family:system-ui,sans-serif",
        ].join(";");

        const video = doc.createElement("video");
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        video.srcObject = stream;
        video.style.cssText = "max-width:92vw;max-height:70vh;border-radius:14px;background:#000;";

        const bar = doc.createElement("div");
        bar.style.cssText = "display:flex;gap:12px;";

        const btnSnap = doc.createElement("button");
        btnSnap.type = "button";
        btnSnap.textContent = "Tomar Foto";
        btnSnap.style.cssText = "padding:12px 24px;border-radius:999px;border:none;background:#1A56DB;color:#fff;font-weight:600;font-size:15px;cursor:pointer;";

        const btnCancel = doc.createElement("button");
        btnCancel.type = "button";
        btnCancel.textContent = "Cancelar";
        btnCancel.style.cssText = "padding:12px 20px;border-radius:999px;border:1px solid #475569;background:#1E293B;color:#fff;font-size:15px;cursor:pointer;";

        bar.appendChild(btnSnap);
        bar.appendChild(btnCancel);
        overlay.appendChild(video);
        overlay.appendChild(bar);
        doc.body.appendChild(overlay);

        const cleanup = () => {
            for (const t of stream.getTracks()) t.stop();
            overlay.remove();
        };

        btnCancel.onclick = () => {
            cleanup();
            resolve({ canceled: true });
        };

        btnSnap.onclick = () => {
            let w = video.videoWidth || 640;
            let h = video.videoHeight || 480;
            if (typeof args.maxDimension === "number" && args.maxDimension > 0) {
                const maxSide = Math.max(w, h);
                if (maxSide > args.maxDimension) {
                    const scale = args.maxDimension / maxSide;
                    w = Math.max(1, Math.round(w * scale));
                    h = Math.max(1, Math.round(h * scale));
                }
            }
            const canvas = doc.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
                cleanup();
                resolve({ canceled: true });
                return;
            }
            ctx.drawImage(video, 0, 0, w, h);
            const dataUri = canvas.toDataURL("image/jpeg", quality);
            const comma = dataUri.indexOf(",");
            const base64 = comma >= 0 ? dataUri.slice(comma + 1) : "";
            const size = Math.floor((base64.length * 3) / 4);
            cleanup();
            resolve({
                canceled: false,
                mimeType: "image/jpeg",
                width: w,
                height: h,
                size,
                ...(args.includeBase64 !== false ? { base64, dataUri } : {}),
            });
        };
    });
}

async function captureVideoWeb(args: {
    facing?: string;
    maxDurationSec?: number;
    includeBase64?: boolean;
    maxBytes?: number;
}): Promise<CapturedVideo> {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    const doc = (globalThis as { document?: Document }).document;
    const Rec = (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
    if (!nav?.mediaDevices?.getUserMedia || !doc?.body || !Rec) {
        return { canceled: true };
    }
    const facingMode = args.facing === "front" ? "user" : "environment";
    const maxSec = typeof args.maxDurationSec === "number" && args.maxDurationSec > 0 ? args.maxDurationSec : 30;
    let stream: MediaStream;
    try {
        stream = await nav.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } },
            audio: true,
        });
    } catch {
        return { canceled: true };
    }

    return new Promise<CapturedVideo>((resolve) => {
        const chunks: Blob[] = [];
        const recorder = new Rec(stream);
        const startedAt = Date.now();
        let finished = false;
        let canceled = false;

        const overlay = doc.createElement("div");
        overlay.setAttribute("data-elur-camera-modal", "1");
        overlay.style.cssText = "position:fixed;inset:0;z-index:999999;background:rgba(8,15,28,0.94);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:20px;font-family:system-ui,sans-serif;";
        const video = doc.createElement("video");
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        video.srcObject = stream;
        video.style.cssText = "max-width:92vw;max-height:70vh;border-radius:14px;background:#000;";
        const bar = doc.createElement("div");
        bar.style.cssText = "display:flex;gap:12px;";
        const btnStop = doc.createElement("button");
        btnStop.type = "button";
        btnStop.textContent = "Detener Grabación";
        btnStop.style.cssText = "padding:12px 24px;border-radius:999px;border:none;background:#DC2626;color:#fff;font-weight:600;cursor:pointer;";
        const btnCancel = doc.createElement("button");
        btnCancel.type = "button";
        btnCancel.textContent = "Cancelar";
        btnCancel.style.cssText = "padding:12px 20px;border-radius:999px;border:1px solid #475569;background:#1E293B;color:#fff;cursor:pointer;";
        bar.appendChild(btnStop);
        bar.appendChild(btnCancel);
        overlay.appendChild(video);
        overlay.appendChild(bar);
        doc.body.appendChild(overlay);

        const timer = setTimeout(() => {
            if (recorder.state === "recording") recorder.stop();
        }, maxSec * 1000);

        const cleanup = () => {
            clearTimeout(timer);
            for (const t of stream.getTracks()) t.stop();
            overlay.remove();
        };

        recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
            if (finished) return;
            finished = true;
            const durationMs = Math.max(0, Date.now() - startedAt);
            cleanup();
            if (canceled || chunks.length === 0) {
                resolve({ canceled: true });
                return;
            }
            const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
            const uri = typeof URL !== "undefined" && URL.createObjectURL ? URL.createObjectURL(blob) : undefined;
            let base64: string | undefined;
            const maxBytes = typeof args.maxBytes === "number" && args.maxBytes > 0 ? args.maxBytes : 15 * 1024 * 1024;
            if (args.includeBase64 && blob.size <= maxBytes) {
                const buf = new Uint8Array(await blob.arrayBuffer());
                const parts: string[] = [];
                for (let i = 0; i < buf.length; i += 8192) {
                    parts.push(String.fromCharCode(...buf.subarray(i, Math.min(i + 8192, buf.length))));
                }
                base64 = btoa(parts.join(""));
            }
            resolve({
                canceled: false,
                mimeType: blob.type || "video/webm",
                durationMs,
                size: blob.size,
                ...(uri ? { uri } : {}),
                ...(base64 ? { base64 } : {}),
            });
        };

        btnStop.onclick = () => {
            if (recorder.state === "recording") recorder.stop();
        };
        btnCancel.onclick = () => {
            canceled = true;
            if (recorder.state === "recording") recorder.stop();
            else {
                cleanup();
                resolve({ canceled: true });
            }
        };
        recorder.start();
    });
}

export function registerCameraWebModule(): void {
    registerWebModule({
        name: "camera",
        onCommand(_callId, command, argsJson, reply) {
            const args = (argsJson ? JSON.parse(argsJson) : {}) as Record<string, unknown>;
            const run = async (): Promise<unknown> => {
                if (command === "isAvailable") {
                    const nav = (globalThis as { navigator?: Navigator }).navigator;
                    const available = Boolean(nav?.mediaDevices && typeof nav.mediaDevices.getUserMedia === "function");
                    return { available };
                }
                if (command === "capturePhoto") {
                    return capturePhotoWeb(args as Parameters<typeof capturePhotoWeb>[0]);
                }
                if (command === "captureVideo") {
                    return captureVideoWeb(args as Parameters<typeof captureVideoWeb>[0]);
                }
                throw new Error(`comando camera desconocido: ${command}`);
            };
            run().then(
                (out) => reply.ok(JSON.stringify(out)),
                (err) => reply.err("internal", err instanceof Error ? err.message : String(err)),
            );
        },
    });
}

registerCameraWebModule();
