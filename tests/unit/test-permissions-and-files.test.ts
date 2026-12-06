import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as universalCore from "../../src/index";
import {
    ElurFormData,
    setHttpAdapter,
    universalFetch,
    verifyPluginManifest,
} from "../../src/index";
import {
    a2uiActions,
    createA2uiRenderer,
    evaluatePermissionRequirement,
    getPermissionEvaluator,
    mountA2uiSurface,
    mountEnvelope,
    registerPermissionEvaluator,
    validateEnvelope,
    type MountedSdui,
    type SduiEnvelope,
} from "../../src/sdui/index";
import {
    appPermissionsToAndroidRefs,
    mergeAndroidManifestPermissions,
} from "../../src/native/hostArtifacts";
import { createWebModuleRuntime } from "../../src/native/webModule";
import {
    checkPermission,
    checkPermissions,
    createMemoryPermissionEvaluator,
    createPermissionEvaluator,
    openAppSettings,
    PERMISSIONS_MODULE,
    permissionsModuleDef,
    requestPermission,
    requestPermissions,
} from "../../packages/permissions/src/index";
import "../../packages/permissions/src/web";
import {
    base64ToBytes,
    FILES_MODULE,
    filesModuleDef,
    pickedFileToElurFile,
    pickFiles,
    pickImage,
} from "../../packages/files/src/index";
import "../../packages/files/src/web";

const ROOT = resolve(__dirname, "../..");

/** Encuentra el handler `press`/`onPress` en `mounted.document.root` + `mounted.handlers` por id de nodo. */
function findButtonHandler(
    mounted: MountedSdui,
    buttonId: string,
): ((ev?: unknown) => Promise<void> | void) | undefined {
    const walk = (n: Record<string, unknown> | undefined): ((ev?: unknown) => Promise<void> | void) | undefined => {
        if (!n || typeof n !== "object") return undefined;
        if (n.id === buttonId) {
            const events = n.events as Record<string, string | { handler?: string }> | undefined;
            const raw = events?.press ?? events?.onPress;
            const hid = typeof raw === "string" ? raw : raw?.handler;
            if (hid && typeof mounted.handlers[hid] === "function") {
                return mounted.handlers[hid];
            }
        }
        const children = n.children as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(children)) {
            for (const ch of children) {
                const found = walk(ch);
                if (found) return found;
            }
        }
        return undefined;
    };
    return walk(mounted.document.root as unknown as Record<string, unknown>);
}

function flushMicrotasks(): Promise<void> {
    return new Promise((r) => setTimeout(r, 15));
}

afterEach(() => {
    registerPermissionEvaluator(createPermissionEvaluator());
    setHttpAdapter(undefined);
});

describe("Permisos declarativos (SDUI v2 + A2UI v1.0) y @elurjs/permissions", () => {
    it("1. App arranca en Home pero el mapa está en pantalla alterna: onMount pide ubicación al iniciar (1 sola vez) y Mapa la recibe lista", async () => {
        const evaluator = createMemoryPermissionEvaluator(
            { location: "prompt" },
            { onRequest: () => "granted" },
        );
        const renderer = createA2uiRenderer();
        let homeMounted: MountedSdui | null = null;
        const homeSurface = mountA2uiSurface(renderer, "home", {
            permissions: evaluator,
            mount: (m) => { homeMounted = m; },
        });

        homeSurface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "home",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                onMount: [
                    { permission: { action: "request", name: "location", statusPath: "/perms/location" } },
                ],
            },
        });
        homeSurface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "home",
                components: [
                    { id: "root", component: "Column", children: ["t1"] },
                    { id: "t1", component: "Text", text: { "@path": "/perms/location" } },
                ],
            },
        });
        await flushMicrotasks();

        expect(homeMounted).not.toBeNull();
        expect(homeMounted!.signals["perms.location"]?.value).toBe("granted");
        expect(evaluator.calls).toEqual([{ action: "request", permission: "location" }]);

        // Actualizaciones posteriores de datos o estructura NO deben volver a disparar onMount
        homeSurface.apply({
            version: "1.0",
            updateDataModel: { surfaceId: "home", path: "/banner", value: "Bienvenido" },
        });
        homeSurface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "home",
                components: [
                    { id: "root", component: "Column", children: ["t1", "t2"] },
                    { id: "t1", component: "Text", text: { "@path": "/perms/location" } },
                    { id: "t2", component: "Text", text: { "@path": "/banner" } },
                ],
            },
        });
        await flushMicrotasks();
        expect(evaluator.calls.filter((c) => c.action === "request")).toHaveLength(1);

        // Ahora el usuario navega a la pantalla alterna "map": solo consulta (check) y arranca lista sin diálogo
        let mapMounted: MountedSdui | null = null;
        const mapSurface = mountA2uiSurface(renderer, "map", {
            permissions: evaluator,
            mount: (m) => { mapMounted = m; },
        });
        mapSurface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "map",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                onMount: [
                    { permission: { action: "check", name: "location", statusPath: "/perms/location" } },
                ],
            },
        });
        mapSurface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "map",
                components: [
                    { id: "root", component: "Column", children: ["status"] },
                    { id: "status", component: "Text", text: { "@path": "/perms/location" } },
                ],
            },
        });
        await flushMicrotasks();

        expect(mapMounted!.signals["perms.location"]?.value).toBe("granted");
        expect(evaluator.calls).toEqual([
            { action: "request", permission: "location" },
            { action: "check", permission: "location" },
        ]);
    });

    it("2. Pantalla alterna Mapa pide permiso al entrar, usuario deniega 1ª vez y luego concede con botón de reintento", async () => {
        let attempts = 0;
        const evaluator = createMemoryPermissionEvaluator(
            { location: "prompt" },
            {
                onRequest: () => {
                    attempts += 1;
                    return attempts === 1 ? "denied" : "granted";
                },
            },
        );
        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;
        const surface = mountA2uiSurface(renderer, "map", {
            permissions: evaluator,
            mount: (m) => { mounted = m; },
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "map",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                sendDataModel: true,
                onMount: [
                    { permission: { action: "request", name: "location", statusPath: "/perms/location" } },
                ],
            },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "map",
                components: [
                    { id: "root", component: "Column", children: ["btnRetry"] },
                    { id: "lblRetry", component: "Text", text: "Permitir ubicación" },
                    {
                        id: "btnRetry",
                        component: "Button",
                        child: "lblRetry",
                        action: {
                            permission: { action: "request", name: "location", statusPath: "/perms/location" },
                        },
                    },
                ],
            },
        });
        await flushMicrotasks();

        expect(mounted!.signals["perms.location"]?.value).toBe("denied");
        expect((surface.syncModel() as { perms?: { location?: string } })?.perms?.location).toBe("denied");

        const pressRetry = findButtonHandler(mounted!, "btnRetry");
        expect(pressRetry).toBeTypeOf("function");
        await pressRetry!();
        await flushMicrotasks();

        expect(mounted!.signals["perms.location"]?.value).toBe("granted");
        expect((surface.syncModel() as { perms?: { location?: string } })?.perms?.location).toBe("granted");
        expect(attempts).toBe(2);
    });

    it("3. Permanently denied bloquea botón con requiresPermission → Abrir Ajustes → volver con notifyFocus (onFocus) desbloquea la acción", async () => {
        const evaluator = createMemoryPermissionEvaluator({ camera: "permanently_denied" });
        const emitted: Array<Record<string, unknown>> = [];
        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;

        const surface = mountA2uiSurface(renderer, "scanner", {
            permissions: evaluator,
            actions: a2uiActions({ onAction: (a) => emitted.push(a) }),
            mount: (m) => { mounted = m; },
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "scanner",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                onFocus: [
                    { permission: { action: "check", name: "camera", statusPath: "/perms/camera" } },
                ],
            },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "scanner",
                components: [
                    { id: "root", component: "Column", children: ["btnSnap", "btnSettings"] },
                    { id: "lblSnap", component: "Text", text: "Tomar foto" },
                    {
                        id: "btnSnap",
                        component: "Button",
                        child: "lblSnap",
                        action: {
                            requiresPermission: { permission: "camera", statusPath: "/perms/camera" },
                            event: { name: "capture.photo", context: { mode: "qr" } },
                        },
                    },
                    { id: "lblSettings", component: "Text", text: "Abrir Ajustes" },
                    {
                        id: "btnSettings",
                        component: "Button",
                        child: "lblSettings",
                        action: { permission: { action: "openSettings" } },
                    },
                ],
            },
        });
        await flushMicrotasks();

        // 1) Tap en "Tomar foto" con permiso permanently_denied → BLOQUEADO, sin emitir evento al agente
        const pressSnap = findButtonHandler(mounted!, "btnSnap")!;
        expect(pressSnap).toBeTypeOf("function");
        await pressSnap();
        await flushMicrotasks();
        expect(emitted).toHaveLength(0);
        expect(mounted!.signals["perms.camera"]?.value).toBe("permanently_denied");

        // 2) Usuario toca "Abrir Ajustes"
        const pressSettings = findButtonHandler(mounted!, "btnSettings")!;
        expect(pressSettings).toBeTypeOf("function");
        await pressSettings();
        await flushMicrotasks();
        expect(evaluator.calls.some((c) => c.action === "openSettings")).toBe(true);

        // 3) Usuario habilita la cámara en Ajustes del SO y vuelve a la app → notifyFocus() dispara onFocus
        evaluator.setStatus("camera", "granted");
        await surface.notifyFocus();
        expect(mounted!.signals["perms.camera"]?.value).toBe("granted");

        // 4) Ahora tocar "Tomar foto" SÍ dispara capture.photo hacia el agente
        await pressSnap();
        await flushMicrotasks();
        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toMatchObject({ name: "capture.photo", surface: "scanner", mode: "qr" });
    });

    it("4. Agente pide permiso en mitad de un chat vivo (push requestPermission) y recibe onResultEvent con el resultado", async () => {
        const evaluator = createMemoryPermissionEvaluator(
            { location: "prompt", microphone: "prompt" },
            {
                onRequest: (perm) => (perm === "location" ? "granted" : "denied"),
            },
        );
        const agentEvents: Array<Record<string, unknown>> = [];
        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;
        const surface = mountA2uiSurface(renderer, "chat", {
            permissions: evaluator,
            actions: a2uiActions({ onAction: (a) => agentEvents.push(a) }),
            mount: (m) => { mounted = m; },
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "chat",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                sendDataModel: true,
            },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "chat",
                components: [
                    { id: "root", component: "Column", children: ["msg"] },
                    { id: "msg", component: "Text", text: "Chat con asistente" },
                ],
            },
        });

        // Caso A: el usuario pide "farmacias cerca" y el agente empuja requestPermission("location") → concedido
        surface.apply({
            version: "1.0",
            requestPermission: {
                surfaceId: "chat",
                permission: "location",
                mode: "request",
                statusPath: "/perms/location",
                deniedMessage: "Necesitamos tu ubicación para buscar farmacias cercanas",
                onResultEvent: "agent.location.resolved",
            },
        });
        await flushMicrotasks();

        expect((surface.model()?.perms as Record<string, unknown>)?.location).toBe("granted");
        expect((surface.model()?.perms as Record<string, unknown>)?.locationMessage ?? null).toBeNull();
        expect(agentEvents).toHaveLength(1);
        expect(agentEvents[0]).toMatchObject({
            name: "agent.location.resolved",
            surface: "chat",
            permission: "location",
            status: "granted",
            allowed: true,
        });

        // Caso B: el agente empuja requestPermission("microphone") → denegado, escribe deniedMessage y avisa al agente
        surface.apply({
            version: "1.0",
            requestPermission: {
                surfaceId: "chat",
                permission: "microphone",
                mode: "request",
                statusPath: "/perms/mic",
                deniedMessage: "Sin micrófono no puedo grabar notas de voz",
                onResultEvent: "agent.mic.resolved",
            },
        });
        await flushMicrotasks();

        expect(mounted).not.toBeNull();
        expect((surface.model()?.perms as Record<string, unknown>)?.mic).toBe("denied");
        expect((surface.model()?.perms as Record<string, unknown>)?.micMessage).toBe(
            "Sin micrófono no puedo grabar notas de voz",
        );
        expect(agentEvents).toHaveLength(2);
        expect(agentEvents[1]).toMatchObject({
            name: "agent.mic.resolved",
            surface: "chat",
            permission: "microphone",
            status: "denied",
            allowed: false,
        });
    });

    it("5. SDUI v2: doc.onMount, doc.onFocus, abortIfDenied, mode static y grants.permissions fail-closed", async () => {
        const evaluator = createMemoryPermissionEvaluator(
            { location: "granted", microphone: "prompt" },
            { onRequest: () => "denied" },
        );
        const emitted: Array<Record<string, unknown>> = [];

        const validEnv: SduiEnvelope = {
            sdui: 1,
            signals: { locStatus: "prompt", micStatus: "prompt" },
            doc: {
                onMount: [
                    { permission: { action: "check", name: "location", statusSignal: "locStatus" } },
                ],
                onFocus: [
                    { permission: { action: "check", name: "microphone", statusSignal: "micStatus" } },
                ],
                root: {
                    type: "button",
                    id: "recBtn",
                    text: "Grabar",
                    events: {
                        press: {
                            do: [
                                {
                                    permission: {
                                        action: "request",
                                        name: "microphone",
                                        statusSignal: "micStatus",
                                        abortIfDenied: true,
                                    },
                                },
                                { emit: "record.start" },
                            ],
                        },
                    },
                },
            },
        };

        const grants = { permissions: ["location", "microphone"] };
        const checkOk = validateEnvelope(validEnv, { grants });
        expect(checkOk.ok).toBe(true);

        const mounted = mountEnvelope(
            validEnv,
            {
                permissions: evaluator,
                actions: { "record.start": (a) => emitted.push(a) },
            },
            { grants },
        );

        await mounted.runOnMount?.();
        expect(mounted.signals.locStatus.value).toBe("granted");

        // Presionar con micrófono denegado → abortIfDenied detiene emit("record.start")
        const press = findButtonHandler(mounted, "recBtn")!;
        expect(press).toBeTypeOf("function");
        await press();
        await flushMicrotasks();
        expect(mounted.signals.micStatus.value).toBe("denied");
        expect(emitted).toHaveLength(0);

        // Conceder en ajustes + runOnFocus + presionar de nuevo → ahora sí dispara record.start
        evaluator.setStatus("microphone", "granted");
        await mounted.runOnFocus?.();
        expect(mounted.signals.micStatus.value).toBe("granted");
        await press();
        await flushMicrotasks();
        expect(emitted).toHaveLength(1);

        // En mode: "static", onMount/onFocus no se exponen ni ejecutan permisos
        const staticEvaluator = createMemoryPermissionEvaluator({ location: "prompt" });
        const staticMounted = mountEnvelope(
            validEnv,
            { permissions: staticEvaluator },
            { mode: "static", grants },
        );
        expect(staticMounted.runOnMount).toBeUndefined();
        expect(staticMounted.runOnFocus).toBeUndefined();
        expect(staticEvaluator.calls).toHaveLength(0);

        // Fail-closed: envelope que pide "contacts" fuera de grants.permissions es RECHAZADO
        const unauthorizedEnv: SduiEnvelope = {
            sdui: 1,
            signals: { c: "prompt" },
            doc: {
                onMount: [{ permission: { action: "request", name: "contacts", statusSignal: "c" } }],
                root: { type: "text", text: "X" },
            },
        };
        const checkFail = validateEnvelope(unauthorizedEnv, { grants: { permissions: ["location"] } });
        expect(checkFail.ok).toBe(false);
        expect(checkFail.diagnostics.some((d) => d.rule === "sdui.grant.permission")).toBe(true);

        // Wildcard grants.permissions: "*" permite cualquier permiso
        expect(validateEnvelope(unauthorizedEnv, { grants: { permissions: "*" } }).ok).toBe(true);
    });

    it("6. Fail-closed sin @elurjs/permissions instalado (evaluador null): unavailable sin crash", async () => {
        registerPermissionEvaluator(null);
        expect(getPermissionEvaluator()).toBeNull();

        const res = await evaluatePermissionRequirement({
            permission: "camera",
            deniedMessage: "Instala @elurjs/permissions",
        });
        expect(res).toEqual({
            allowed: false,
            status: "unavailable",
            deniedMessage: "Instala @elurjs/permissions",
        });

        const emitted: unknown[] = [];
        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;
        const surface = mountA2uiSurface(renderer, "no-plugin", {
            actions: a2uiActions({ onAction: (a) => emitted.push(a) }),
            mount: (m) => { mounted = m; },
        });
        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "no-plugin",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
            },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "no-plugin",
                components: [
                    { id: "root", component: "Column", children: ["btn"] },
                    { id: "lbl", component: "Text", text: "Escanear" },
                    {
                        id: "btn",
                        component: "Button",
                        child: "lbl",
                        action: {
                            requiresPermission: { permission: "camera", statusPath: "/perms/cam" },
                            event: { name: "scan" },
                        },
                    },
                ],
            },
        });

        const press = findButtonHandler(mounted!, "btn")!;
        expect(press).toBeTypeOf("function");
        await press();
        await flushMicrotasks();
        expect(emitted).toHaveLength(0);
        expect(mounted!.signals["perms.cam"]?.value).toBe("unavailable");

        const live = await surface.requestPermission({ permission: "location", statusPath: "/perms/loc" });
        expect(live).toEqual({ allowed: false, status: "unavailable" });
    });

    it("7. API programática de @elurjs/permissions (check/request/batch/openSettings) + Web runtime", async () => {
        // Sin handle → fail-closed
        expect(await checkPermission("location", null)).toBe("unavailable");
        expect(await requestPermission("camera", null)).toBe("unavailable");
        expect(await openAppSettings(null)).toBe(false);

        // Mock de módulo nativo para verificar orden secuencial en requestPermissions
        const order: string[] = [];
        const fakeEntry = {
            invoke: async (cmd: string, args: Record<string, unknown>) => {
                if (cmd === "openSettings") return { opened: true };
                const perm = String(args.permission);
                order.push(`${cmd}:${perm}`);
                if (cmd === "check") return { status: perm === "notifications" ? "granted" : "prompt" };
                if (cmd === "request") {
                    await new Promise((r) => setTimeout(r, 5));
                    return { status: perm === "camera" ? "granted" : "denied" };
                }
                return { status: "unavailable" };
            },
        } as unknown as Parameters<typeof checkPermission>[1];

        const batchCheck = await checkPermissions(["notifications", "camera"], fakeEntry);
        expect(batchCheck).toEqual({ notifications: "granted", camera: "prompt" });

        order.length = 0;
        const batchReq = await requestPermissions(["camera", "microphone"], fakeEntry);
        expect(batchReq).toEqual({ camera: "granted", microphone: "denied" });
        expect(order).toEqual(["request:camera", "request:microphone"]);
        expect(await openAppSettings(fakeEntry)).toBe(true);

        // Web module runtime (@elurjs/permissions/web) con navegador simulado
        let trackStopped = false;
        const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        const prevNotif = Object.getOwnPropertyDescriptor(globalThis, "Notification");
        Object.defineProperty(globalThis, "navigator", {
            configurable: true,
            value: {
                permissions: {
                    query: async ({ name }: { name: string }) => ({
                        state: name === "geolocation" ? "granted" : "prompt",
                    }),
                },
                geolocation: {
                    getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: 4.6, longitude: -74.0 } }),
                },
                mediaDevices: {
                    getUserMedia: async ({ video }: { video?: boolean }) => {
                        if (video) {
                            return { getTracks: () => [{ stop: () => { trackStopped = true; } }] };
                        }
                        const err = new Error("denied");
                        err.name = "NotAllowedError";
                        throw err;
                    },
                },
            },
        });
        Object.defineProperty(globalThis, "Notification", {
            configurable: true,
            value: {
                permission: "default",
                requestPermission: async () => "granted",
            },
        });

        try {
            const rt = createWebModuleRuntime();
            const neg = await rt.negotiate({ optional: [permissionsModuleDef] });
            const handle = (neg as unknown as Record<string, Parameters<typeof checkPermission>[1]>)[PERMISSIONS_MODULE];
            expect(await checkPermission("location", handle)).toBe("granted");
            expect(await requestPermission("camera", handle)).toBe("granted");
            expect(trackStopped).toBe(true);
            expect(await requestPermission("microphone", handle)).toBe("denied");
            expect(await requestPermission("notifications", handle)).toBe("granted");
            expect(await checkPermission("contacts", handle)).toBe("unavailable");
            expect(await openAppSettings(handle)).toBe(false);
        } finally {
            if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
            else delete (globalThis as { navigator?: unknown }).navigator;
            if (prevNotif) Object.defineProperty(globalThis, "Notification", prevNotif);
            else delete (globalThis as { Notification?: unknown }).Notification;
        }
    });
});

describe("@elurjs/files (paquete extraído del core) + flujos end-to-end", () => {
    it("8. @elurjs/universal core ya NO exporta pickFiles/pickImage y elur.plugin.json de permissions y files verifican", () => {
        expect("pickFiles" in universalCore).toBe(false);
        expect("pickImage" in universalCore).toBe(false);
        expect("filesModuleDef" in universalCore).toBe(false);

        const permManifest = JSON.parse(
            readFileSync(resolve(ROOT, "packages/permissions/elur.plugin.json"), "utf8"),
        );
        const filesManifest = JSON.parse(
            readFileSync(resolve(ROOT, "packages/files/elur.plugin.json"), "utf8"),
        );
        expect(verifyPluginManifest(permManifest, permissionsModuleDef)).toEqual([]);
        expect(verifyPluginManifest(filesManifest, filesModuleDef)).toEqual([]);
    });

    it("9. pickFiles (múltiple + cancelación), pickImage, base64ToBytes con padding y subida multipart ElurFormData", async () => {
        // Sin handle ni DOM → cancelado limpiamente
        expect(await pickFiles({ entry: null })).toEqual({ canceled: true, files: [] });

        // PNG (8 bytes → padding '==') y PDF (10 bytes → padding '==')
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const pdfBytes = new TextEncoder().encode("%PDF-1.7\n%");
        const pngB64 = Buffer.from(pngBytes).toString("base64");
        const pdfB64 = Buffer.from(pdfBytes).toString("base64");
        expect(Array.from(base64ToBytes(pngB64))).toEqual(Array.from(pngBytes));
        expect(Array.from(base64ToBytes(pdfB64))).toEqual(Array.from(pdfBytes));

        const receivedArgs: Array<Record<string, unknown>> = [];
        const mockEntry = {
            invoke: async (_cmd: string, args: Record<string, unknown>) => {
                receivedArgs.push(args);
                if (args.source === "camera") {
                    return {
                        canceled: false,
                        files: [
                            { name: "receipt.png", mimeType: "image/png", size: pngBytes.length, base64: pngB64 },
                        ],
                    };
                }
                if (args.multiple) {
                    return {
                        canceled: false,
                        files: [
                            { name: "avatar.png", mimeType: "image/png", size: pngBytes.length, base64: pngB64 },
                            { name: "invoice.pdf", mimeType: "application/pdf", size: pdfBytes.length, base64: pdfB64 },
                        ],
                    };
                }
                return { canceled: true, files: [] };
            },
        } as unknown as NonNullable<Parameters<typeof pickFiles>[0]>["entry"];

        // Cancelación explícita
        expect(await pickFiles({ multiple: false, entry: mockEntry })).toEqual({ canceled: true, files: [] });

        // Selección múltiple + integridad binaria
        const multi = await pickFiles({
            accept: ["image/*", "application/pdf"],
            multiple: true,
            entry: mockEntry,
        });
        expect(multi.canceled).toBe(false);
        expect(multi.files).toHaveLength(2);

        const efPng = pickedFileToElurFile(multi.files[0]);
        const efPdf = pickedFileToElurFile(multi.files[1]);
        expect(Array.from(efPng.bytes())).toEqual(Array.from(pngBytes));
        expect(Array.from(efPdf.bytes())).toEqual(Array.from(pdfBytes));

        // Subida real end-to-end por universalFetch con ElurFormData
        let capturedContentType = "";
        let capturedBodyBase64 = "";
        setHttpAdapter(async (req) => {
            capturedContentType = req.headers?.["content-type"] ?? req.headers?.["Content-Type"] ?? "";
            capturedBodyBase64 = req.bodyBase64 ?? "";
            return { status: 201, headers: { "content-type": "application/json" }, body: '{"uploaded":2}' };
        });

        const fd = new ElurFormData();
        fd.append("userId", "u-42");
        fd.append("avatar", efPng);
        fd.append("invoice", efPdf);

        const uploadRes = await universalFetch("https://api.example.com/upload", {
            method: "POST",
            body: fd,
        });
        expect(uploadRes.status).toBe(201);
        expect(capturedContentType).toMatch(/^multipart\/form-data; boundary=/);
        const bodyBuf = Buffer.from(capturedBodyBase64, "base64");
        const bodyText = bodyBuf.toString("utf8");
        expect(bodyText).toContain('name="userId"');
        expect(bodyText).toContain("u-42");
        expect(bodyText).toContain('filename="avatar.png"');
        expect(bodyText).toContain("Content-Type: image/png");
        expect(bodyBuf.includes(Buffer.from(pngBytes))).toBe(true);
        expect(bodyText).toContain('filename="invoice.pdf"');
        expect(bodyText).toContain("%PDF-1.7");

        // pickImage helper
        const imgRes = await pickImage({ source: "camera", entry: mockEntry });
        expect(imgRes.canceled).toBe(false);
        expect(imgRes.files[0].name).toBe("receipt.png");
        expect(receivedArgs[receivedArgs.length - 1]).toMatchObject({
            accept: ["image/*"],
            source: "camera",
        });
    });

    it("10. Flujo integrado realista: botón A2UI protegido por permiso camera → pickImage → upload multipart", async () => {
        const evaluator = createMemoryPermissionEvaluator({ camera: "denied" }, {
            onRequest: (_p, cur) => (cur === "denied" ? "denied" : "granted"),
        });
        let pickCalls = 0;
        let uploadedCount = 0;
        const fakeFilesEntry = {
            invoke: async () => {
                pickCalls += 1;
                return {
                    canceled: false,
                    files: [{
                        name: "comprobante.png",
                        mimeType: "image/png",
                        size: 4,
                        base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
                    }],
                };
            },
        } as unknown as NonNullable<Parameters<typeof pickImage>[0]>["entry"];

        setHttpAdapter(async () => {
            uploadedCount += 1;
            return { status: 200, headers: {}, body: '{"ok":true}' };
        });

        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;
        const surface = mountA2uiSurface(renderer, "receipts", {
            permissions: evaluator,
            actions: a2uiActions({
                onAction: async (action) => {
                    if (action.name === "receipt.upload") {
                        const res = await pickImage({ source: "camera", entry: fakeFilesEntry });
                        if (!res.canceled && res.files[0]) {
                            const fd = new ElurFormData();
                            fd.append("file", pickedFileToElurFile(res.files[0]));
                            await universalFetch("https://api.example.com/receipts", { method: "POST", body: fd });
                        }
                    }
                },
            }),
            mount: (m) => { mounted = m; },
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "receipts",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
            },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "receipts",
                components: [
                    { id: "root", component: "Column", children: ["btnUpload"] },
                    { id: "lblUpload", component: "Text", text: "Subir comprobante" },
                    {
                        id: "btnUpload",
                        component: "Button",
                        child: "lblUpload",
                        action: {
                            requiresPermission: { permission: "camera", statusPath: "/perms/camera" },
                            event: { name: "receipt.upload" },
                        },
                    },
                ],
            },
        });

        const pressUpload = findButtonHandler(mounted!, "btnUpload")!;
        expect(pressUpload).toBeTypeOf("function");
        // Con cámara denegada: ni pickImage ni upload corren
        await pressUpload();
        await flushMicrotasks();
        expect(pickCalls).toBe(0);
        expect(uploadedCount).toBe(0);
        expect(mounted!.signals["perms.camera"]?.value).toBe("denied");

        // Usuario concede cámara → ahora el flujo completo (permiso → pickImage → upload) completa
        evaluator.setStatus("camera", "granted");
        await pressUpload();
        await flushMicrotasks();
        expect(pickCalls).toBe(1);
        expect(uploadedCount).toBe(1);
        expect(mounted!.signals["perms.camera"]?.value).toBe("granted");
    });

    it("11. Integridad Android host: MainActivity desacoplado vía ElurActivityResultGate y registrar descubre ambos plugins", () => {
        const mainActivity = readFileSync(
            resolve(ROOT, "targets/android/app/src/main/java/com/elur/universal/MainActivity.kt"),
            "utf8",
        );
        const registrar = readFileSync(
            resolve(ROOT, "targets/android/app/src/main/java/com/elur/universal/ElurModuleRegistrar.kt"),
            "utf8",
        );
        const gate = readFileSync(
            resolve(ROOT, "targets/android/app/src/main/java/com/elur/universal/ElurActivityResultGate.kt"),
            "utf8",
        );

        expect(mainActivity).not.toContain("ElurFilesModule");
        expect(mainActivity).toContain("ElurActivityResultGate.dispatch(requestCode, resultCode, data)");
        expect(gate).toContain("object ElurActivityResultGate");
        expect(registrar).toContain("com.elurjs.permissions.ElurPermissionsModule(activity)");
        expect(registrar).toContain("com.elurjs.files.ElurFilesModule(activity)");
        expect(FILES_MODULE).toBe("files");

        // elur.app.json permissions → AndroidManifest.xml auto-inyectado
        const refs = appPermissionsToAndroidRefs(["location", "camera", "microphone", "android.permission.VIBRATE"]);
        const baseXml = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application />\n</manifest>\n`;
        const merged = mergeAndroidManifestPermissions(baseXml, refs);
        expect(merged).toContain('android:name="android.permission.ACCESS_COARSE_LOCATION"');
        expect(merged).toContain('android:name="android.permission.CAMERA"');
        expect(merged).toContain('android:name="android.permission.RECORD_AUDIO"');
        expect(merged).toContain('android:name="android.permission.VIBRATE"');
        expect(merged).toContain("<!-- elur.app.json -->");
    });

    it("12. Combinación real: botón A2UI con requiresPermission + mutation optimista (denegado NO aplica optimismo ni pending; concedido SÍ)", async () => {
        const evaluator = createMemoryPermissionEvaluator(
            { camera: "prompt" },
            { onRequest: () => "denied" },
        );
        let resolveServer!: () => void;
        const renderer = createA2uiRenderer();
        let mounted: MountedSdui | null = null;
        const surface = mountA2uiSurface(renderer, "mut-perm", {
            permissions: evaluator,
            actions: a2uiActions({
                onAction: () => new Promise<void>((res) => { resolveServer = res; }),
            }),
            mount: (m) => { mounted = m; },
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "mut-perm",
                catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
            },
        });
        surface.apply({
            version: "1.0",
            updateDataModel: { surfaceId: "mut-perm", value: { banner: "Listo" } },
        });
        surface.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "mut-perm",
                components: [
                    { id: "root", component: "Column", children: ["btnPost"] },
                    { id: "lblPost", component: "Text", text: "Publicar foto" },
                    {
                        id: "btnPost",
                        component: "Button",
                        child: "lblPost",
                        action: {
                            requiresPermission: { permission: "camera", statusPath: "/perms/camera" },
                            event: { name: "photo.publish" },
                            mutation: {
                                id: "publish",
                                statusPath: "/mut/publish",
                                optimistic: { "/banner": "Publicando..." },
                            },
                        },
                    },
                ],
            },
        });

        const pressPost = findButtonHandler(mounted!, "btnPost")!;
        // 1) Cámara denegada → mutación JAMÁS entra a pending ni aplica el parche optimista
        await pressPost();
        await flushMicrotasks();
        expect(mounted!.signals["perms.camera"]?.value).toBe("denied");
        expect(mounted!.signals["mut.publish.status"]?.value).toBe("idle");
        expect(mounted!.signals["mut.publish.pending"]?.value).toBe(false);
        expect(mounted!.signals["banner"]?.value).toBe("Listo");

        // 2) Cámara concedida → ahora SÍ entra a pending, aplica optimismo y confirma success
        evaluator.setStatus("camera", "granted");
        await pressPost();
        await flushMicrotasks();
        expect(mounted!.signals["mut.publish.status"]?.value).toBe("pending");
        expect(mounted!.signals["mut.publish.pending"]?.value).toBe(true);
        expect(mounted!.signals["banner"]?.value).toBe("Publicando...");
        resolveServer();
        await flushMicrotasks();
        expect(mounted!.signals["mut.publish.status"]?.value).toBe("success");
        expect(mounted!.signals["mut.publish.pending"]?.value).toBe(false);
    });

    it("13. SDUI v2: { permission } encadena `result` hacia { set, from: 'result' } (tanto status como boolean de openSettings)", async () => {
        const evaluator = createMemoryPermissionEvaluator({ bluetooth: "restricted" }, {
            onOpenSettings: () => true,
        });
        const env: SduiEnvelope = {
            sdui: 1,
            signals: { bt: "prompt", opened: false },
            doc: {
                onMount: [
                    { permission: { action: "check", name: "bluetooth" } },
                    { set: "bt", from: "result" },
                ],
                root: {
                    type: "button",
                    id: "openBtn",
                    text: "Ajustes",
                    events: {
                        press: {
                            do: [
                                { permission: { action: "openSettings" } },
                                { set: "opened", from: "result" },
                            ],
                        },
                    },
                },
            },
        };
        const mounted = mountEnvelope(env, { permissions: evaluator });
        await mounted.runOnMount?.();
        expect(mounted.signals.bt.value).toBe("restricted");

        const press = findButtonHandler(mounted, "openBtn")!;
        await press();
        await flushMicrotasks();
        expect(mounted.signals.opened.value).toBe(true);
    });

    it("14. Videollamada multi-permiso (camera + microphone) usando evaluador ambient conectado al WebModule @elurjs/permissions/web", async () => {
        const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        Object.defineProperty(globalThis, "navigator", {
            configurable: true,
            value: {
                permissions: {
                    query: async ({ name }: { name: string }) => ({
                        state: name === "camera" ? "granted" : "prompt",
                    }),
                },
                mediaDevices: {
                    getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
                },
            },
        });
        try {
            const rt = createWebModuleRuntime();
            const neg = await rt.negotiate({ optional: [permissionsModuleDef] });
            const handle = (neg as unknown as Record<string, Parameters<typeof createPermissionEvaluator>[0]>)[PERMISSIONS_MODULE];
            // Registrar como evaluador ambient (SIN pasar `permissions:` al mountA2uiSurface)
            registerPermissionEvaluator(createPermissionEvaluator(handle));

            const renderer = createA2uiRenderer();
            let mounted: MountedSdui | null = null;
            const surface = mountA2uiSurface(renderer, "videocall", {
                mount: (m) => { mounted = m; },
            });
            surface.apply({
                version: "1.0",
                createSurface: {
                    surfaceId: "videocall",
                    catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                    onMount: [
                        { permission: { action: "check", name: "camera", statusPath: "/perms/cam" } },
                        { permission: { action: "request", name: "microphone", statusPath: "/perms/mic" } },
                    ],
                },
            });
            surface.apply({
                version: "1.0",
                updateComponents: {
                    surfaceId: "videocall",
                    components: [
                        { id: "root", component: "Column", children: ["t"] },
                        { id: "t", component: "Text", text: "Sala de video" },
                    ],
                },
            });
            await flushMicrotasks();

            expect(mounted!.signals["perms.cam"]?.value).toBe("granted");
            expect(mounted!.signals["perms.mic"]?.value).toBe("granted");
        } finally {
            if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
            else delete (globalThis as { navigator?: unknown }).navigator;
        }
    });

    it("15. @elurjs/files/web WebModule sobre DOM <input type='file'> (múltiples archivos, maxBytes y evento cancel)", async () => {
        type Listener = () => void | Promise<void>;
        let mode: "select" | "cancel" = "select";
        let lastAttrs: Record<string, unknown> = {};
        const smallBytes = new Uint8Array([1, 2, 3, 4]);
        const bigBytes = new Uint8Array(2048);

        const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
        Object.defineProperty(globalThis, "document", {
            configurable: true,
            value: {
                body: { appendChild: () => {} },
                createElement: () => {
                    const listeners: Record<string, Listener[]> = {};
                    const el = {
                        type: "",
                        accept: "",
                        multiple: false,
                        style: { display: "" },
                        files: null as unknown,
                        setAttribute: (k: string, v: string) => { lastAttrs[k] = v; },
                        addEventListener: (ev: string, fn: Listener) => {
                            (listeners[ev] ??= []).push(fn);
                        },
                        remove: () => {},
                        click: () => {
                            lastAttrs = { ...lastAttrs, accept: el.accept, multiple: el.multiple };
                            if (mode === "cancel") {
                                for (const fn of listeners.cancel ?? []) void fn();
                                return;
                            }
                            const items = [
                                {
                                    name: "tiny.bin",
                                    type: "application/octet-stream",
                                    size: smallBytes.length,
                                    arrayBuffer: async () => smallBytes.buffer,
                                },
                                {
                                    name: "huge.bin",
                                    type: "application/octet-stream",
                                    size: bigBytes.length,
                                    arrayBuffer: async () => bigBytes.buffer,
                                },
                            ];
                            el.files = { length: items.length, item: (i: number) => items[i] ?? null };
                            for (const fn of listeners.change ?? []) void fn();
                        },
                    };
                    return el;
                },
            },
        });

        try {
            const rt = createWebModuleRuntime();
            const neg = await rt.negotiate({ optional: [filesModuleDef] });
            const handle = (neg as unknown as Record<string, NonNullable<Parameters<typeof pickFiles>[0]>["entry"]>)[FILES_MODULE];

            // Selección múltiple con maxBytes=100 → tiny.bin incluye base64, huge.bin solo metadata
            mode = "select";
            const picked = await pickFiles({
                accept: [".bin"],
                multiple: true,
                source: "camera",
                maxBytes: 100,
                entry: handle,
            });
            expect(picked.canceled).toBe(false);
            expect(picked.files).toHaveLength(2);
            expect(picked.files[0].name).toBe("tiny.bin");
            expect(picked.files[0].base64).toBe(Buffer.from(smallBytes).toString("base64"));
            expect(picked.files[1].name).toBe("huge.bin");
            expect(picked.files[1].base64).toBeUndefined();
            expect(lastAttrs).toMatchObject({ accept: ".bin", multiple: true, capture: "environment" });

            // Evento cancel → canceled: true
            mode = "cancel";
            const canceled = await pickFiles({ entry: handle });
            expect(canceled).toEqual({ canceled: true, files: [] });
        } finally {
            if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
            else delete (globalThis as { document?: unknown }).document;
        }
    });
});
