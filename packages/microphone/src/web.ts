// @elurjs/microphone/web — binding Web del módulo "microphone" sobre
// `navigator.mediaDevices.getUserMedia({ audio: true })` y `MediaRecorder`.

import { registerWebModule } from "@elurjs/universal/native";
import type { RecordedAudio } from "./index";

type ActiveSession = {
    stream: MediaStream;
    recorder: MediaRecorder;
    chunks: Blob[];
    startedAt: number;
};

let active: ActiveSession | null = null;

function stopTracks(stream: MediaStream): void {
    for (const t of stream.getTracks()) t.stop();
}

async function blobToBase64(blob: Blob, maxBytes: number): Promise<string | undefined> {
    if (blob.size > maxBytes) return undefined;
    const buf = new Uint8Array(await blob.arrayBuffer());
    const parts: string[] = [];
    for (let i = 0; i < buf.length; i += 8192) {
        parts.push(String.fromCharCode(...buf.subarray(i, Math.min(i + 8192, buf.length))));
    }
    return btoa(parts.join(""));
}

async function webStart(): Promise<{ recording: boolean; startedAt?: number }> {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    const Rec = (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
    if (!nav?.mediaDevices?.getUserMedia || !Rec) {
        return { recording: false };
    }
    if (active) {
        return { recording: true, startedAt: active.startedAt };
    }
    const stream = await nav.mediaDevices.getUserMedia({ audio: true, video: false });
    const chunks: Blob[] = [];
    const recorder = new Rec(stream);
    recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const startedAt = Date.now();
    recorder.start();
    active = { stream, recorder, chunks, startedAt };
    return { recording: true, startedAt };
}

async function webStop(args: { includeBase64?: boolean; maxBytes?: number }): Promise<RecordedAudio> {
    const sess = active;
    if (!sess) return { recording: false, canceled: true };
    active = null;
    const maxBytes = typeof args.maxBytes === "number" && args.maxBytes > 0 ? args.maxBytes : 10 * 1024 * 1024;
    const includeBase64 = args.includeBase64 !== false;

    return new Promise<RecordedAudio>((resolve) => {
        sess.recorder.onstop = async () => {
            const durationMs = Math.max(0, Date.now() - sess.startedAt);
            stopTracks(sess.stream);
            const blob = new Blob(sess.chunks, { type: sess.recorder.mimeType || "audio/webm" });
            const uri = typeof URL !== "undefined" && URL.createObjectURL ? URL.createObjectURL(blob) : undefined;
            const base64 = includeBase64 ? await blobToBase64(blob, maxBytes) : undefined;
            resolve({
                recording: false,
                canceled: blob.size === 0,
                mimeType: blob.type || "audio/webm",
                durationMs,
                size: blob.size,
                ...(uri ? { uri } : {}),
                ...(base64 ? { base64 } : {}),
            });
        };
        if (sess.recorder.state === "recording") {
            sess.recorder.stop();
        } else {
            stopTracks(sess.stream);
            resolve({ recording: false, canceled: true });
        }
    });
}

async function webRecord(args: { durationMs?: number; includeBase64?: boolean; maxBytes?: number }): Promise<RecordedAudio> {
    const dur = typeof args.durationMs === "number" ? Math.min(120_000, Math.max(500, args.durationMs)) : 3000;
    const started = await webStart();
    if (!started.recording) return { canceled: true };
    await new Promise<void>((r) => setTimeout(r, dur));
    return webStop(args);
}

export function registerMicrophoneWebModule(): void {
    registerWebModule({
        name: "microphone",
        onCommand(_callId, command, argsJson, reply) {
            const args = (argsJson ? JSON.parse(argsJson) : {}) as Record<string, unknown>;
            const run = async (): Promise<unknown> => {
                if (command === "isAvailable") {
                    const nav = (globalThis as { navigator?: Navigator }).navigator;
                    const Rec = (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
                    return { available: Boolean(nav?.mediaDevices?.getUserMedia && Rec) };
                }
                if (command === "start") return webStart();
                if (command === "stop") return webStop(args as { includeBase64?: boolean; maxBytes?: number });
                if (command === "record") return webRecord(args as { durationMs?: number; includeBase64?: boolean; maxBytes?: number });
                if (command === "status") {
                    return {
                        recording: active !== null,
                        durationMs: active ? Math.max(0, Date.now() - active.startedAt) : 0,
                        amplitude: 0,
                    };
                }
                throw new Error(`comando microphone desconocido: ${command}`);
            };
            run().then(
                (out) => reply.ok(JSON.stringify(out)),
                (err) => reply.err("internal", err instanceof Error ? err.message : String(err)),
            );
        },
    });
}

registerMicrophoneWebModule();
