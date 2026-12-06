import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
    capturePhoto,
    captureVideo,
    capturedPhotoToElurFile,
    createMemoryCameraDriver,
    isCameraAvailable,
} from "../../packages/camera/src/index";
import {
    createMemoryMicrophoneDriver,
    getMicrophoneStatus,
    isMicrophoneAvailable,
    recordAudio,
    recordedAudioToElurFile,
    startRecording,
    stopRecording,
} from "../../packages/microphone/src/index";
import { createMemoryPermissionEvaluator } from "../../packages/permissions/src/index";
import {
    a2uiActions,
    A2UI_BASIC_CATALOG_V1,
    createA2uiRenderer,
    mountA2uiSurface,
} from "../../src/sdui/index";
import { checkPluginManifestShape } from "../../src/native/pluginManifest";

const flush = () => new Promise<void>((r) => setTimeout(r, 15));

describe("@elurjs/camera", () => {
    it("es fail-closed si el módulo nativo no está registrado", async () => {
        expect(await isCameraAvailable(null)).toEqual({ available: false });
        expect(await capturePhoto({ entry: null })).toEqual({ canceled: true });
        expect(await captureVideo({ entry: null })).toEqual({ canceled: true });
    });

    it("captura foto, video y convierte foto en ElurFile con driver en memoria", async () => {
        const driver = createMemoryCameraDriver({
            photo: { width: 800, height: 600, size: 12345 },
            video: { durationMs: 5200, size: 900_000 },
        });
        expect(await isCameraAvailable(driver)).toEqual({
            available: true,
            hasFront: true,
            hasBack: true,
        });

        const photo = await capturePhoto({ facing: "front", quality: 90, entry: driver });
        expect(photo.canceled).toBe(false);
        expect(photo.width).toBe(800);
        expect(photo.height).toBe(600);
        expect(photo.dataUri?.startsWith("data:image/jpeg;base64,")).toBe(true);

        const file = capturedPhotoToElurFile(photo, "evidencia.jpg");
        expect(file).not.toBeNull();
        expect(file!.name).toBe("evidencia.jpg");
        expect(file!.type).toBe("image/jpeg");
        expect(file!.size).toBeGreaterThan(0);

        const video = await captureVideo({ maxDurationSec: 15, entry: driver });
        expect(video.canceled).toBe(false);
        expect(video.durationMs).toBe(5200);
        expect(driver.calls.map((c) => c.command)).toEqual([
            "isAvailable",
            "capturePhoto",
            "captureVideo",
        ]);
    });

    it("maneja cancelación del usuario limpiamente", async () => {
        const driver = createMemoryCameraDriver({ cancelNext: true });
        const photo = await capturePhoto({ entry: driver });
        expect(photo).toEqual({ canceled: true });
        expect(capturedPhotoToElurFile(photo)).toBeNull();
    });
});

describe("@elurjs/microphone", () => {
    it("es fail-closed si el módulo nativo no está registrado", async () => {
        expect(await isMicrophoneAvailable(null)).toBe(false);
        expect(await startRecording({ entry: null })).toEqual({ recording: false });
        expect(await stopRecording({ entry: null })).toEqual({ recording: false, canceled: true });
        expect(await recordAudio({ entry: null })).toEqual({ canceled: true });
        expect(await getMicrophoneStatus(null)).toEqual({ recording: false, durationMs: 0, amplitude: 0 });
    });

    it("soporta ciclo start -> status -> stop y record acotado + ElurFile", async () => {
        const driver = createMemoryMicrophoneDriver({
            sampleAudio: { durationMs: 3500, size: 44100 },
        });
        expect(await isMicrophoneAvailable(driver)).toBe(true);
        const started = await startRecording({ sampleRate: 44100, entry: driver });
        expect(started.recording).toBe(true);

        const st = await getMicrophoneStatus(driver);
        expect(st.recording).toBe(true);
        expect(st.amplitude).toBeGreaterThan(0);

        const stopped = await stopRecording({ entry: driver });
        expect(stopped.recording).toBe(false);
        expect(stopped.canceled).toBe(false);
        expect(stopped.mimeType).toBe("audio/mp4");
        expect(stopped.durationMs).toBe(3500);

        const file = recordedAudioToElurFile(stopped, "nota.m4a");
        expect(file).not.toBeNull();
        expect(file!.name).toBe("nota.m4a");
        expect(file!.type).toBe("audio/mp4");

        const quick = await recordAudio({ durationMs: 4000, entry: driver });
        expect(quick.canceled).toBe(false);
        expect(quick.size).toBe(44100);
    });
});

describe("SDUI / A2UI action.module + requiresPermission", () => {
    function buildSurfaceMessages() {
        return [
            {
                version: "1.0",
                createSurface: {
                    surfaceId: "hw",
                    catalogId: A2UI_BASIC_CATALOG_V1,
                    sendDataModel: true,
                },
            },
            {
                version: "1.0",
                updateDataModel: {
                    surfaceId: "hw",
                    path: "/",
                    value: {
                        permissions: { camera: "prompt", microphone: "prompt" },
                        capture: {
                            cameraStatus: "idle",
                            micStatus: "idle",
                            lastPhoto: { dataUri: "", width: 0, height: 0, size: 0 },
                            lastAudio: { durationMs: 0, size: 0, mimeType: "" },
                        },
                    },
                },
            },
            {
                version: "1.0",
                updateComponents: {
                    surfaceId: "hw",
                    components: [
                        { id: "root", component: "Column", children: ["btn_cam", "btn_mic", "btn_missing"] },
                        { id: "lbl_cam", component: "Text", text: "Foto" },
                        {
                            id: "btn_cam",
                            component: "Button",
                            child: "lbl_cam",
                            action: {
                                requiresPermission: {
                                    permission: "camera",
                                    mode: "request",
                                    statusPath: "/permissions/camera",
                                },
                                module: {
                                    call: "camera.capturePhoto",
                                    args: { quality: 80 },
                                    resultPath: "/capture/lastPhoto",
                                    statusPath: "/capture/cameraStatus",
                                    onResultEvent: "capture_evidence",
                                },
                            },
                        },
                        { id: "lbl_mic", component: "Text", text: "Audio" },
                        {
                            id: "btn_mic",
                            component: "Button",
                            child: "lbl_mic",
                            action: {
                                requiresPermission: {
                                    permission: "microphone",
                                    mode: "request",
                                    statusPath: "/permissions/microphone",
                                },
                                module: {
                                    call: "microphone.record",
                                    args: { durationMs: 4000 },
                                    resultPath: "/capture/lastAudio",
                                    statusPath: "/capture/micStatus",
                                    onResultEvent: "record_voice_note",
                                },
                            },
                        },
                        { id: "lbl_missing", component: "Text", text: "Missing" },
                        {
                            id: "btn_missing",
                            component: "Button",
                            child: "lbl_missing",
                            action: {
                                module: {
                                    call: "nonexistent.ping",
                                    statusPath: "/capture/missingStatus",
                                },
                            },
                        },
                    ],
                },
            },
        ];
    }

    it("bloquea la cámara si el usuario deniega el permiso y la abre cuando se concede", async () => {
        const camDriver = createMemoryCameraDriver({
            photo: { width: 480, height: 640, size: 22000 },
        });
        const micDriver = createMemoryMicrophoneDriver({
            sampleAudio: { durationMs: 4000, size: 32000 },
        });
        const permEv = createMemoryPermissionEvaluator(
            { camera: "prompt", microphone: "prompt" },
            { onRequest: (p) => (p === "camera" ? "denied" : "granted") },
        );
        const emitted: Array<Record<string, unknown>> = [];
        const renderer = createA2uiRenderer();
        const surface = mountA2uiSurface(renderer, "hw", {
            permissions: permEv,
            invoke: async (mod, cmd, args) => {
                if (mod === "camera") return camDriver.invoke(cmd, args);
                if (mod === "microphone") return micDriver.invoke(cmd, args);
                throw new Error(`módulo ${mod} no instalado`);
            },
            actions: a2uiActions({
                onAction: (a) => emitted.push(a),
            }),
            mount: () => {},
        });

        for (const msg of buildSurfaceMessages()) {
            const diags = surface.apply(msg);
            expect(diags.filter((d) => d.severity === "error")).toEqual([]);
        }
        const m = surface.mounted()!;
        const handlers = Object.values(m.handlers);
        expect(handlers.length).toBeGreaterThanOrEqual(3);

        // 1) Permiso camera denegado → NO invoca cámara
        handlers[0]!({ v: 1, event: "press", origin: "user", ts: 1, data: {} });
        await flush();
        expect(camDriver.calls.length).toBe(0);
        expect(m.signals["permissions.camera"].value).toBe("denied");

        // 2) Usuario concede permiso camera → invoca cámara y actualiza signals anidadas O(1)
        permEv.setStatus("camera", "granted");
        handlers[0]!({ v: 1, event: "press", origin: "user", ts: 2, data: {} });
        await flush();
        expect(camDriver.calls.length).toBe(1);
        expect(m.signals["capture.cameraStatus"].value).toBe("success");
        expect(String(m.signals["capture.lastPhoto.dataUri"].value)).toContain("data:image/jpeg;base64,");
        expect(m.signals["capture.lastPhoto.width"].value).toBe(480);
        expect(m.signals["capture.lastPhoto.size"].value).toBe(22000);
        expect(emitted.some((e) => e.name === "capture_evidence")).toBe(true);

        // 3) Micrófono: solicita permiso → granted → graba y actualiza señales
        handlers[1]!({ v: 1, event: "press", origin: "user", ts: 3, data: {} });
        await flush();
        expect(micDriver.calls.length).toBe(1);
        expect(m.signals["permissions.microphone"].value).toBe("granted");
        expect(m.signals["capture.micStatus"].value).toBe("success");
        expect(m.signals["capture.lastAudio.durationMs"].value).toBe(4000);
        expect(emitted.some((e) => e.name === "record_voice_note")).toBe(true);

        // 4) Módulo no instalado → fail-closed sin romper el reconciler
        handlers[2]!({ v: 1, event: "press", origin: "user", ts: 4, data: {} });
        await flush();
        expect(m.signals["capture.missingStatus"].value).toBe("error");
        expect(String(m.signals["capture.missingStatusError"].value)).toContain("nonexistent");

        surface.destroy();
    });
});

describe("elur.plugin.json de @elurjs/camera y @elurjs/microphone", () => {
    it("cumplen el esquema de manifiesto de plugin nativo", () => {
        for (const pkg of ["camera", "microphone"]) {
            const raw = JSON.parse(
                readFileSync(resolve(__dirname, `../../packages/${pkg}/elur.plugin.json`), "utf8"),
            );
            const errs = checkPluginManifestShape(raw);
            expect(errs).toEqual([]);
        }
    });
});
