// @elurjs/permissions/web — implementación Web del módulo nativo "permissions"
// usando Permissions API (`navigator.permissions`), Notification API,
// Geolocation API y `navigator.mediaDevices.getUserMedia`.

import { registerWebModule } from "@elurjs/universal/native";
import { PERMISSIONS_MODULE, type PermissionStatus } from "./index";

const WEB_PERMISSION_MAP: Record<string, string> = {
    location: "geolocation",
    location_precise: "geolocation",
    camera: "camera",
    microphone: "microphone",
    notifications: "notifications",
};

function mapBrowserState(state: string | undefined): PermissionStatus {
    if (state === "granted") return "granted";
    if (state === "denied") return "denied";
    if (state === "prompt" || state === "default") return "prompt";
    return "unavailable";
}

async function webCheck(permission: string): Promise<PermissionStatus> {
    if (permission === "notifications") {
        const Notif = (globalThis as { Notification?: { permission?: string } }).Notification;
        if (Notif && typeof Notif.permission === "string") {
            return Notif.permission === "denied"
                ? "permanently_denied"
                : mapBrowserState(Notif.permission);
        }
    }
    const webName = WEB_PERMISSION_MAP[permission];
    if (!webName) return "unavailable";
    const nav = (globalThis as {
        navigator?: {
            permissions?: { query?: (desc: { name: string }) => Promise<{ state: string }> };
        };
    }).navigator;
    if (nav?.permissions && typeof nav.permissions.query === "function") {
        try {
            const res = await nav.permissions.query({ name: webName });
            return mapBrowserState(res?.state);
        } catch {
            // Algunos navegadores (p.ej. Safari/Firefox) no soportan query() para camera/microphone.
            return "prompt";
        }
    }
    return "unavailable";
}

async function webRequest(permission: string): Promise<PermissionStatus> {
    if (permission === "notifications") {
        const Notif = (globalThis as {
            Notification?: {
                permission?: string;
                requestPermission?: () => Promise<string>;
            };
        }).Notification;
        if (!Notif || typeof Notif.requestPermission !== "function") return "unavailable";
        const res = await Notif.requestPermission();
        if (res === "granted") return "granted";
        if (res === "denied") return "permanently_denied";
        return "denied";
    }
    if (permission === "location" || permission === "location_precise") {
        const nav = (globalThis as {
            navigator?: {
                geolocation?: {
                    getCurrentPosition: (
                        ok: (pos: unknown) => void,
                        err: (e: { code?: number }) => void,
                        opts?: { enableHighAccuracy?: boolean; timeout?: number },
                    ) => void;
                };
            };
        }).navigator;
        if (!nav?.geolocation) return "unavailable";
        return new Promise<PermissionStatus>((resolve) => {
            nav.geolocation!.getCurrentPosition(
                () => resolve("granted"),
                (err) => resolve(err?.code === 1 ? "denied" : "unavailable"),
                { enableHighAccuracy: permission === "location_precise", timeout: 10_000 },
            );
        });
    }
    if (permission === "camera" || permission === "microphone") {
        const nav = (globalThis as {
            navigator?: {
                mediaDevices?: {
                    getUserMedia?: (constraints: { video?: boolean; audio?: boolean }) => Promise<{
                        getTracks?: () => Array<{ stop(): void }>;
                    }>;
                };
            };
        }).navigator;
        if (!nav?.mediaDevices || typeof nav.mediaDevices.getUserMedia !== "function") {
            return "unavailable";
        }
        try {
            const stream = await nav.mediaDevices.getUserMedia(
                permission === "camera" ? { video: true } : { audio: true },
            );
            for (const track of stream?.getTracks?.() ?? []) track.stop();
            return "granted";
        } catch (err) {
            const name = (err as { name?: string } | null)?.name ?? "";
            if (name === "NotAllowedError" || name === "PermissionDeniedError") return "denied";
            return "unavailable";
        }
    }
    return "unavailable";
}

export function registerPermissionsWebModule(): void {
    registerWebModule({
        name: PERMISSIONS_MODULE,
        onCommand(_callId, command, argsJson, reply) {
            const args = (argsJson ? JSON.parse(argsJson) : {}) as Record<string, unknown>;
            const perm = typeof args.permission === "string" ? args.permission.trim() : "";
            const run = async (): Promise<unknown> => {
                if (command === "check") {
                    return { status: await webCheck(perm) };
                }
                if (command === "request") {
                    return { status: await webRequest(perm) };
                }
                if (command === "openSettings") {
                    // Los navegadores no exponen apertura programática de ajustes de sitio.
                    return { opened: false };
                }
                throw new Error(`comando permissions desconocido: ${command}`);
            };
            run().then(
                (out) => reply.ok(JSON.stringify(out)),
                (err) => reply.err("internal", err instanceof Error ? err.message : String(err)),
            );
        },
    });
}

registerPermissionsWebModule();
