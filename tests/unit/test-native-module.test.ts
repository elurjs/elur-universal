// ADR-0043/0051/0076 — plugin SDK: defineNativeModule + ModuleRuntime
// con TestHost de referencia (CommandBridge fake que simula el lado
// nativo, incluido el canal de control __elur_module_ctl).
import { describe, it, expect, beforeEach } from "vitest";
import {
    defineNativeModule,
    createModuleRuntime,
    resolveModule,
    declareModule,
    mergeDeclaredModules,
    NATIVE_ABI_VERSION,
    MODULE_CTL,
} from "../../src/native/module";
import { platformView } from "../../src/native/platformView";
import type {
    CommandBridge,
    ModuleHello,
    NativeModuleDef,
} from "../../src/native/module";
import { createEmbeddedHost } from "../../src/backends/android";
import { disposeSharedRegions } from "../../src/native/sharedMemory";

const cameraDef: NativeModuleDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.camera"],
    commands: {
        capture: {
            input: { quality: "number?" },
            output: { uri: "string" },
        },
    },
    events: { shutter: { class: "discrete" } },
};

const HELLO: ModuleHello = {
    sessionId: 1,
    platform: "android",
    primitives: ["commands", "events", "sharedMemory"],
    modules: ["elur.camera"],
    moduleAbi: NATIVE_ABI_VERSION,
};

// ADR-0080 §13 — módulo con platformView "preview" para tests de
// vistas por contrato.
const mapDef: NativeModuleDef = {
    name: "elur.map",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.map"],
    platformViews: {
        map: {
            props: { center: "string", zoom: "number?" },
            events: {
                ready: { class: "discrete" },
                move: { class: "continuous" },
            },
        },
    },
};

// ADR-0079 §7 — módulo con hostObject "session" para tests de handles.
const sessionDef: NativeModuleDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.camera"],
    hostObjects: {
        session: {
            methods: {
                focus: { input: { x: "number", y: "number" }, output: {} },
            },
            events: { photo: { class: "discrete" } },
        },
    },
};

/** TestHost de referencia: simula el registro nativo (ModuleRegistry)
 *  en memoria — responde por dispatchResult como haría el host real
 *  vía __elur_module_result. Con `hello` responde el handshake ctl y
 *  auto-ack subscribe/unsubscribe. */
function createTestHost(hello?: ModuleHello | null) {
    const calls: Array<{
        callId: number; module: string; command: string; args: Record<string, unknown>;
    }> = [];
    const cancelled: number[] = [];
    let responder: ((callId: number, ok: boolean, payload: unknown) => void) | null = null;
    const bridge: CommandBridge = {
        callCommand(callId, module, command, argsJson) {
            const args = JSON.parse(argsJson) as Record<string, unknown>;
            calls.push({ callId, module, command, args });
            if (module !== MODULE_CTL || !responder) return;
            if (command === "handshake" && hello) {
                responder(callId, true, hello);
            } else if (command === "handshake") {
                responder(callId, false, {
                    code: "unknown_command", msg: "ctl no implementado",
                });
            } else if (command === "subscribe" || command === "unsubscribe") {
                responder(callId, true, {});
            }
        },
        cancelCommand(callId) {
            cancelled.push(callId);
        },
    };
    const ctl = () => calls.filter((c) => c.module === MODULE_CTL);
    return {
        bridge,
        calls,
        cancelled,
        ctl,
        bind(rt: { dispatchResult: (i: number, ok: boolean, p: unknown) => void }) {
            responder = rt.dispatchResult;
        },
        respond(callId: number, data: unknown) {
            responder!(callId, true, data);
        },
        fail(callId: number, code: string, msg: string) {
            responder!(callId, false, { code, msg });
        },
    };
}

describe("defineNativeModule", () => {
    it("valida y devuelve el def", () => {
        expect(defineNativeModule(cameraDef).name).toBe("elur.camera");
    });

    it("rechaza abiVersion distinto (fail-loud)", () => {
        expect(() =>
            defineNativeModule({ ...cameraDef, abiVersion: NATIVE_ABI_VERSION + 1 }),
        ).toThrow(/abiVersion/);
    });

    it("rechaza módulo sin primitivas ni capabilities", () => {
        expect(() =>
            defineNativeModule({ ...cameraDef, capabilities: [] }),
        ).toThrow(/capabilities/);
        expect(() =>
            defineNativeModule({ ...cameraDef, commands: undefined, events: undefined }),
        ).toThrow(/ninguna primitiva/);
    });

    it("rechaza evento sin clase discrete|continuous (ABI v3)", () => {
        expect(() =>
            defineNativeModule({
                ...cameraDef,
                events: { shutter: {} } as unknown as NativeModuleDef["events"],
            }),
        ).toThrow(/class/);
    });

    it("rechaza platform fuera del vocabulario canónico", () => {
        expect(() =>
            defineNativeModule({ ...cameraDef, platforms: ["amiga"] }),
        ).toThrow(/vocabulario/);
        expect(() =>
            defineNativeModule({ ...cameraDef, platforms: ["android", "ios"] }),
        ).not.toThrow();
    });

    it("rechaza threading/timeoutMs inválidos en CommandSpec", () => {
        expect(() =>
            defineNativeModule({
                ...cameraDef,
                commands: {
                    capture: {
                        input: {}, output: {},
                        threading: "gpu" as "main",
                    },
                },
            }),
        ).toThrow(/threading/);
        expect(() =>
            defineNativeModule({
                ...cameraDef,
                commands: {
                    capture: { input: {}, output: {}, timeoutMs: 0 },
                },
            }),
        ).toThrow(/timeoutMs/);
    });

    it("rechaza defs no JSON-serializables (funciones, ciclos)", () => {
        expect(() =>
            defineNativeModule({
                ...cameraDef,
                commands: {
                    capture: {
                        input: {}, output: {},
                        onProgress: () => { },
                    } as never,
                },
            }),
        ).toThrow(/serializable/);
        const cyclic: Record<string, unknown> = { input: {}, output: {} };
        cyclic.self = cyclic;
        expect(() =>
            defineNativeModule({
                ...cameraDef,
                commands: { capture: cyclic as never },
            }),
        ).toThrow(/serializable/);
    });
});

describe("ModuleRuntime — invoke/cancel", () => {
    it("invoke → callCommand con args JSON; resolve con data del host", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture", { quality: 80 });
        expect(host.calls).toHaveLength(1);
        expect(host.calls[0]).toMatchObject({
            module: "elur.camera", command: "capture", args: { quality: 80 },
        });
        host.respond(host.calls[0].callId, { uri: "file:///x.jpg" });
        await expect(p).resolves.toEqual({ uri: "file:///x.jpg" });
    });

    it("comando no declarado rechaza unknown_command sin tocar el bridge", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        await expect(cam.invoke("zoom")).rejects.toMatchObject({ code: "unknown_command" });
        expect(host.calls).toHaveLength(0);
    });

    it("error del host rechaza con code/msg", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        host.fail(host.calls[0].callId, "permission_denied", "sin permiso de cámara");
        await expect(p).rejects.toMatchObject({ code: "permission_denied" });
    });

    it("cancel() notifica al host y rechaza cancelled; respuesta tardía se ignora", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        const callId = host.calls[0].callId;
        p.cancel();
        expect(host.cancelled).toEqual([callId]);
        await expect(p).rejects.toMatchObject({ code: "cancelled" });
        host.respond(callId, { uri: "tardío" }); // no debe romper nada
    });

    it("reset() rechaza pendientes con session_reset", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        rt.reset();
        await expect(p).rejects.toMatchObject({ code: "session_reset" });
    });
});

// ADR-0093 §10.2 — comando estándar `permission.request {id} → {granted}`:
// existe en todo módulo con `permissions` aunque no figure en `commands`;
// el host corre el flujo de plataforma.
describe("ModuleRuntime — permission.request estándar (ADR-0093)", () => {
    const permDef: NativeModuleDef = {
        ...cameraDef,
        permissions: [{
            id: "camera",
            required: true,
            android: "android.permission.CAMERA",
        }],
    };

    it("requestPermission emite permission.request y resuelve granted", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(permDef);
        const p = cam.requestPermission("camera");
        const call = host.calls.find((c) => c.module === "elur.camera")!;
        expect(call.command).toBe("permission.request");
        expect(call.args).toEqual({ id: "camera" });
        host.respond(call.callId, { granted: true });
        await expect(p).resolves.toBe(true);
    });

    it("granted:false del host resuelve false (denegado no es error)", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(permDef);
        const p = cam.requestPermission("camera");
        host.respond(host.calls[0].callId, { granted: false });
        await expect(p).resolves.toBe(false);
    });

    it("invoke directo de permission.request vale con el id declarado", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(permDef);
        const p = cam.invoke("permission.request", { id: "camera" });
        expect(host.calls[0].command).toBe("permission.request");
        host.respond(host.calls[0].callId, { granted: true });
        await expect(p).resolves.toEqual({ granted: true });
    });

    it("id no declarado → unknown_command sin tocar el bridge", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(permDef);
        await expect(cam.requestPermission("mic"))
            .rejects.toMatchObject({ code: "unknown_command" });
        await expect(cam.invoke("permission.request", { id: "mic" }))
            .rejects.toMatchObject({ code: "unknown_command" });
        expect(host.calls).toHaveLength(0);
    });

    it("módulo sin permissions → unknown_command (fail-loud)", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef); // sin permissions
        await expect(cam.requestPermission("camera"))
            .rejects.toMatchObject({ code: "unknown_command" });
        expect(host.calls).toHaveLength(0);
    });
});

describe("Registro ambient de módulos (ADR-0099)", () => {
    it("negotiate publica handles; resolveModule los resuelve sin mount", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.negotiate({ required: [cameraDef] });
        const entry = resolveModule("elur.camera");
        expect(typeof (entry as { invoke?: unknown }).invoke)
            .toBe("function");
        expect(entry.name ?? "elur.camera").toBe("elur.camera");
    });

    it("nunca negociado → sentinel unavailable/capability", () => {
        const entry = resolveModule("elur.ghost");
        expect(entry).toMatchObject({
            status: "unavailable", reason: "capability",
        });
    });

    it("optional ausente publica sentinel al ambient", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.negotiate({
            optional: [{
                name: "elur.lidar-amb", abiVersion: NATIVE_ABI_VERSION,
                version: "1.0.0", capabilities: ["elur.lidar-amb"],
                commands: { scan: { input: {}, output: {} } },
            }],
        });
        expect(resolveModule("elur.lidar-amb"))
            .toMatchObject({ status: "unavailable" });
    });

    it("reset retira solo las entradas de su runtime", async () => {
        const h1 = createTestHost(HELLO);
        const rt1 = createModuleRuntime(h1.bridge);
        h1.bind(rt1);
        await rt1.negotiate({ required: [cameraDef] });
        const h2 = createTestHost(HELLO);
        const rt2 = createModuleRuntime(h2.bridge);
        h2.bind(rt2);
        await rt2.negotiate({
            required: [{
                name: "elur.otro", abiVersion: NATIVE_ABI_VERSION,
                version: "1.0.0", capabilities: ["elur.otro"],
                platforms: ["android"],
                commands: { go: { input: {}, output: {} } },
            }],
        });
        rt2.reset();
        expect(resolveModule("elur.otro"))
            .toMatchObject({ status: "unavailable" });
        // rt1 sigue vivo — su entrada sobrevive al reset ajeno.
        expect(typeof (resolveModule("elur.camera") as
            { invoke?: unknown }).invoke).toBe("function");
        rt1.reset();
        expect(resolveModule("elur.camera"))
            .toMatchObject({ status: "unavailable" });
    });

    it("override explícito gana sobre el ambient", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.negotiate({ required: [cameraDef] });
        const fake = {
            status: "unavailable", reason: "capability",
            name: "elur.camera"
        } as const;
        expect(resolveModule("elur.camera", fake)).toBe(fake);
    });
});

describe("Auto-declaración por import (ADR-0100)", () => {
    it("declareModule encola; mergeDeclaredModules los une como optional", () => {
        const def = {
            name: "elur.auto", abiVersion: NATIVE_ABI_VERSION,
            version: "1.0.0", capabilities: ["elur.auto"],
            commands: { go: { input: {}, output: {} } },
        };
        declareModule(def);
        declareModule(def); // idempotente por nombre
        const merged = mergeDeclaredModules(undefined);
        expect(merged?.optional?.filter((d) => d.name === "elur.auto"))
            .toHaveLength(1);
    });

    it("required explícito gana sobre la auto-declaración", () => {
        const merged = mergeDeclaredModules({
            required: [cameraDef],
        });
        expect(merged?.required?.map((d) => d.name))
            .toContain("elur.camera");
        // auto-declarado previamente → entra como optional
        expect(merged?.optional?.map((d) => d.name))
            .toContain("elur.auto");
        // y un required nunca se duplica como optional
        expect(merged?.optional?.filter((d) => d.name === "elur.camera"))
            .toHaveLength(0);
    });

    it("negotiate consume los auto-declarados y los publica al ambient", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        // elur.auto fue declareModule'd arriba; el host no lo lista →
        // sentinel, pero la declaración recorrió el camino real.
        const merged = mergeDeclaredModules(undefined);
        const n = await rt.negotiate(merged!);
        expect(n.handles["elur.auto"])
            .toMatchObject({ status: "unavailable" });
        expect(resolveModule("elur.auto"))
            .toMatchObject({ status: "unavailable" });
    });
});

describe("ModuleRuntime — suscripciones por ctl (ADR-0076)", () => {
    it("on() emite subscribe por __elur_module_ctl; off() emite unsubscribe", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const off = cam.on("shutter", () => { });
        expect(host.ctl()).toHaveLength(1);
        expect(host.ctl()[0]).toMatchObject({
            command: "subscribe",
            args: { module: "elur.camera", event: "shutter" },
        });
        off();
        expect(host.ctl()).toHaveLength(2);
        expect(host.ctl()[1].command).toBe("unsubscribe");
    });

    it("la baja es idempotente: dos off() emiten un solo unsubscribe", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const off = cam.on("shutter", () => { });
        off();
        off();
        expect(host.ctl().filter((c) => c.command === "unsubscribe")).toHaveLength(1);
    });

    it("segundo listener no re-suscribe; la última baja desuscribe", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const off1 = cam.on("shutter", () => { });
        const off2 = cam.on("shutter", () => { });
        expect(host.ctl()).toHaveLength(1); // un solo subscribe
        off1();
        expect(host.ctl()).toHaveLength(1); // aún hay un listener vivo
        off2();
        expect(host.ctl().filter((c) => c.command === "unsubscribe")).toHaveLength(1);
    });

    it("on() de evento no declarado lanza (fail-loud)", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        expect(() => cam.on("iso", () => { })).toThrow(/no declarado/);
    });

    it("reset() desuscribe del host (best-effort) y purga listeners", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const seen: unknown[] = [];
        cam.on("shutter", (d) => seen.push(d));
        rt.reset();
        expect(host.ctl().map((c) => c.command)).toContain("unsubscribe");
        rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: 1 });
        expect(seen).toEqual([]);
    });

    it("el subscribe lleva el sessionId del handshake una vez resuelto", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.handshake();
        const cam = rt.register(cameraDef);
        cam.on("shutter", () => { });
        const sub = host.ctl().filter((c) => c.command === "subscribe").pop();
        expect(sub!.args).toMatchObject({ sessionId: 1 });
    });
});

describe("ModuleRuntime — handshake + negociación", () => {
    it("handshake entrega sessionId/platform/primitives/modules", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const hello = await rt.handshake();
        expect(hello).toEqual(HELLO);
        expect(rt.sessionInfo()).toEqual(HELLO);
    });

    it("host sin ctl → handshake null (no verificable) y required falla cerrado", async () => {
        const host = createTestHost(); // sin hello → handshake err
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        expect(await rt.handshake()).toBeNull();
        const n = await rt.negotiate({ required: [cameraDef] });
        expect(n.ok).toBe(false);
        expect(n.missing).toEqual(["elur.camera"]);
        expect(n.handles["elur.camera"]).toEqual({
            status: "unavailable", reason: "capability",
            name: "elur.camera",
        });
    });

    it("negotiate: presente → handle vivo; optional ausente → sentinel", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const n = await rt.negotiate({
            required: [cameraDef],
            optional: [{
                ...cameraDef,
                name: "elur.lidar",
                capabilities: ["elur.lidar"],
            }],
        });
        expect(n.ok).toBe(true);
        expect(typeof (n.handles["elur.camera"] as { invoke?: unknown }).invoke)
            .toBe("function");
        expect(n.handles["elur.lidar"]).toEqual({
            status: "unavailable", reason: "capability",
            name: "elur.lidar",
        });
    });

    it("required ausente → ok:false con missing", async () => {
        const host = createTestHost({ ...HELLO, modules: [] });
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const n = await rt.negotiate({ required: [cameraDef] });
        expect(n.ok).toBe(false);
        expect(n.missing).toEqual(["elur.camera"]);
    });

    it("platforms excluye la plataforma actual → unavailable", async () => {
        const host = createTestHost(HELLO); // platform "android"
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const n = await rt.negotiate({
            optional: [{ ...cameraDef, platforms: ["ios"] }],
        });
        expect(n.handles["elur.camera"]).toEqual({
            status: "unavailable", reason: "capability",
            name: "elur.camera",
        });
    });

    it("host sin moduleAbi en el hello → abi_mismatch (ABI v5)", async () => {
        const host = createTestHost({
            sessionId: 1, platform: "android",
            primitives: ["commands", "events"], modules: ["elur.camera"],
        }); // hello pre-v5: no declara moduleAbi
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const n = await rt.negotiate({ required: [cameraDef] });
        expect(n.ok).toBe(false);
        expect(n.missing).toEqual(["elur.camera"]);
        expect(n.handles["elur.camera"]).toEqual({
            status: "unavailable", reason: "abi_mismatch",
            name: "elur.camera",
        });
    });

    it("host con moduleAbi distinto → abi_mismatch en ambos sentidos", async () => {
        const host = createTestHost({
            ...HELLO, moduleAbi: NATIVE_ABI_VERSION + 9,
        });
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const n = await rt.negotiate({ optional: [cameraDef] });
        expect(n.handles["elur.camera"]).toEqual({
            status: "unavailable", reason: "abi_mismatch",
            name: "elur.camera",
        });
    });
});

describe("ModuleRuntime — eventos (epoch + marcadores)", () => {
    it("evento con sessionId de otra sesión se descarta (epoch)", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.handshake();
        const cam = rt.register(cameraDef);
        const seen: unknown[] = [];
        cam.on("shutter", (d) => seen.push(d));
        rt.dispatchEvent({
            module: "elur.camera", event: "shutter", sessionId: 99, data: 1,
        });
        rt.dispatchEvent({
            module: "elur.camera", event: "shutter", sessionId: 1, data: 2,
        });
        expect(seen).toEqual([2]);
    });

    it("sin handshake previo no hay filtro de epoch (compat)", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const seen: unknown[] = [];
        cam.on("shutter", (d) => seen.push(d));
        rt.dispatchEvent({
            module: "elur.camera", event: "shutter", sessionId: 7, data: 3,
        });
        expect(seen).toEqual([3]);
    });

    const continuousDef: NativeModuleDef = {
        name: "elur.sensor",
        abiVersion: NATIVE_ABI_VERSION,
        version: "1.0.0",
        capabilities: ["elur.sensor", "elur.shared-memory"],
        events: { tick: { class: "continuous" } },
        sharedMemory: { tickbuf: { byteLength: "number" } },
    };

    beforeEach(() => {
        disposeSharedRegions();
        delete (globalThis as Record<string, unknown>).ElurSharedMemory;
    });

    it("evento continuous con marcador CESM resuelve la región", () => {
        (globalThis as Record<string, unknown>).ElurSharedMemory = {
            attach: () => ({
                get: (i: number) => [10.5, 20.5][i],
                set: () => { },
                readAll: () => [10.5, 20.5],
                writeAll: () => { },
                version: () => 2,
                dispose: () => { },
            }),
        };
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const sensor = rt.register(continuousDef);
        const seen: unknown[] = [];
        sensor.on("tick", (d) => seen.push(d));
        rt.dispatchEvent({
            module: "elur.sensor",
            event: "tick",
            data: { $cesm: "tickbuf", keys: ["x", "y"], id: "s1" },
        });
        expect(seen).toEqual([{ x: 10.5, y: 20.5, id: "s1" }]);
    });

    it("marcador en evento discrete lanza (host deshonesto, fail-loud)", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef); // shutter = discrete
        cam.on("shutter", () => { });
        expect(() => rt.dispatchEvent({
            module: "elur.camera",
            event: "shutter",
            data: { $cesm: "x", keys: ["a"] },
        })).toThrow(/no-continuous/);
    });

    it("marcador de región no declarada en el def lanza", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const sensor = rt.register(continuousDef);
        sensor.on("tick", () => { });
        expect(() => rt.dispatchEvent({
            module: "elur.sensor",
            event: "tick",
            data: { $cesm: "otra", keys: ["a"] },
        })).toThrow(/no declarada/);
    });
});

describe("ModuleRuntime — host objects por handle (ADR-0079)", () => {
    it("createObject emite <obj>/create y envuelve {handleId,…props}", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session", { mode: "auto" });
        const call = host.calls.find((c) => c.module === "elur.camera");
        expect(call!.command).toBe("session/create");
        host.respond(call!.callId, { handleId: "h-1", state: "ready" });
        const h = await p;
        expect(h.id).toBe("h-1");
        expect(h.object).toBe("session");
        expect(h.props).toEqual({ state: "ready" });
    });

    it("método viaja como <obj>/<método> con handleId primer campo", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-7" });
        const h = await p;
        const focus = h.invoke("focus", { x: 1, y: 2 });
        const call = host.calls.find((c) => c.command === "session/focus")!;
        expect(call.args).toEqual({ handleId: "h-7", x: 1, y: 2 });
        host.respond(call.callId, {});
        await expect(focus).resolves.toEqual({});
    });

    it("método no declarado en hostObjects → unknown_command sin viajar", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        await expect(h.invoke("zoom")).rejects.toMatchObject({
            code: "unknown_command",
        });
        expect(host.calls.filter((c) => c.command === "session/zoom")).toHaveLength(0);
    });

    it("release emite comando release con handleId y es idempotente", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        const r1 = h.release();
        const rel = host.calls.find((c) => c.command === "release")!;
        expect(rel.args).toEqual({ handleId: "h-1" });
        host.respond(rel.callId, {});
        await expect(r1).resolves.toEqual({});
        await expect(h.release()).resolves.toBeUndefined();   // idempotente
        expect(host.calls.filter((c) => c.command === "release")).toHaveLength(1);
    });

    it("handle liberado rechaza métodos sin viajar (handle_invalid)", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        const rel = h.release();
        const relCall = host.calls.find((c) => c.command === "release")!;
        host.respond(relCall.callId, {});
        await rel;
        await expect(h.invoke("focus", { x: 0, y: 0 })).rejects.toMatchObject({
            code: "unavailable",
        });
        expect(host.calls.filter((c) => c.command === "session/focus")).toHaveLength(0);
    });

    it("createObject de objeto no declarado → unknown_command", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        await expect(cam.createObject("ghost")).rejects.toMatchObject({
            code: "unknown_command",
        });
    });

    it("create sin handleId en la reply → internal (host fuera de spec)", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { state: "ready" });
        await expect(p).rejects.toMatchObject({ code: "internal" });
    });

    it("reset() invalida handles y pide release-all al ctl", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        await rt.handshake();
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        rt.reset();
        expect(host.ctl().some((c) => c.command === "release-all" &&
            c.args.sessionId === 1)).toBe(true);
        await expect(h.invoke("focus", { x: 0, y: 0 })).rejects.toMatchObject({
            code: "unavailable",
        });
        await expect(h.release()).resolves.toBeUndefined();
    });

    it("eventos del objeto se filtran por handleId", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        const seen: unknown[] = [];
        h.on("photo", (d) => seen.push(d));
        rt.dispatchEvent({
            module: "elur.camera", event: "photo",
            data: { handleId: "h-9", uri: "ajena" },
        });
        rt.dispatchEvent({
            module: "elur.camera", event: "photo",
            data: { handleId: "h-1", uri: "propia" },
        });
        expect(seen).toEqual([{ handleId: "h-1", uri: "propia" }]);
    });

    it("evento no declarado en hostObjects.events lanza", async () => {
        const host = createTestHost(HELLO);
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(sessionDef);
        const p = cam.createObject("session");
        const create = host.calls.find((c) => c.command === "session/create")!;
        host.respond(create.callId, { handleId: "h-1" });
        const h = await p;
        expect(() => h.on("zoom", () => { })).toThrow(/no declarado/);
    });

    it("defineNativeModule rechaza nombres con '/' (separador del wire)", () => {
        expect(() => defineNativeModule({
            ...sessionDef,
            hostObjects: {
                "x/y": { methods: { m: { input: {}, output: {} } } },
            },
        })).toThrow(/'\/' reservado/);
        expect(() => defineNativeModule({
            ...sessionDef,
            hostObjects: {
                ok: { methods: { "a/b": { input: {}, output: {} } } },
            },
        })).toThrow(/'\/' reservado/);
    });
});

describe("platformView() — vista por contrato (ADR-0080 §13)", () => {
    it("emite nodo platform-view validado contra el def", () => {
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        const r = platformView(h, "map", {
            props: { center: "0,0", zoom: 3 },
            events: { ready: () => { } },
            style: { width: 100 },
        });
        const root = r.document.root;
        expect(root.type).toBe("platform-view");
        expect(root.module).toBe("elur.map");
        expect(root.view).toBe("map");
        expect(root.props).toEqual({ center: "0,0", zoom: 3 });
        // la clase del evento la fija el spec, no la app
        expect(root.events!.ready.class).toBe("discrete");
        expect(r.handlers[root.events!.ready.handler]).toBeTypeOf("function");
        expect(r.document.handlers![root.events!.ready.handler].kind).toBe("js");
    });

    it("vista no declarada en platformViews → unknown_command", () => {
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        expect(() => platformView(h, "ghost")).toThrow(/no declarado/);
    });

    it("prop fuera del spec → throw", () => {
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        expect(() => platformView(h, "map", { props: { hack: 1 } }))
            .toThrow(/fuera del spec/);
    });

    it("evento no declarado → throw", () => {
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        expect(() => platformView(h, "map", { events: { fly: () => { } } }))
            .toThrow(/platformViews.events/);
    });

    it("evento continuous hereda su clase del spec", () => {
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        const r = platformView(h, "map", { events: { move: () => { } } });
        expect(r.document.root.events!.move.class).toBe("continuous");
    });

    it("sentinel unavailable → nodo emitido sin validar (placeholder)", () => {
        const r = platformView(
            { status: "unavailable", reason: "capability", name: "elur.map" },
            "map",
            { props: { center: "9,9" } },
        );
        expect(r.document.root.module).toBe("elur.map");
        expect(r.document.root.view).toBe("map");
        expect(r.document.root.props).toEqual({ center: "9,9" });
        expect(r.document.root.events).toBeUndefined();
    });

    it("fragmento se mergea en ui`` sin colisión de handlers", async () => {
        const { ui } = await import("../../src/ir/ui");
        const rt = createModuleRuntime(createTestHost(HELLO).bridge);
        const h = rt.register(mapDef);
        const frag = platformView(h, "map", { events: { ready: () => { } } });
        const out = ui`<column>${frag}</column>`;
        expect(out.document.root.children![0].type).toBe("platform-view");
        const names = Object.keys(out.handlers);
        // el handler del fragmento convive con los del template
        expect(names).toContain(frag.document.root.events!.ready.handler);
    });
});

describe("embedded host — routing de módulos", () => {
    function hostWithBridge() {
        const sent: Array<{ callId: number; module: string; command: string }> = [];
        (globalThis as Record<string, unknown>).ElurBridge = {
            flush: () => { },
            callCommand(callId: number, module: string, command: string, argsJson: string) {
                sent.push({ callId, module, command });
                void argsJson;
            },
            cancelCommand: () => { },
        };
        const host = createEmbeddedHost({});
        return { host, sent };
    }

    it("invoke viaja por ElurBridge.callCommand y vuelve por __elur_module_result", async () => {
        const { host, sent } = hostWithBridge();
        const cam = host.modules.register(cameraDef);
        const p = cam.invoke("capture", { quality: 50 });
        expect(sent).toHaveLength(1);
        host.dispatchEvent("__elur_module_result",
            JSON.stringify({ callId: sent[0].callId, ok: true, data: { uri: "x" } }));
        await expect(p).resolves.toEqual({ uri: "x" });
        host.close();
    });

    it("__elur_module_event llega a los suscriptores del handle", () => {
        const { host } = hostWithBridge();
        const cam = host.modules.register(cameraDef);
        const seen: unknown[] = [];
        cam.on("shutter", (d) => seen.push(d));
        host.dispatchEvent("__elur_module_event",
            JSON.stringify({ module: "elur.camera", event: "shutter", data: 1 }));
        expect(seen).toEqual([1]);
        host.close();
    });

    it("__elur_module_event propaga sessionId al runtime", async () => {
        const { host, sent } = hostWithBridge();
        // handshake por el carril reservado → hello sessionId 3
        const helloP = host.modules.handshake();
        const ctl = sent.find((c) => c.module === MODULE_CTL);
        expect(ctl).toBeDefined();
        host.dispatchEvent("__elur_module_result", JSON.stringify({
            callId: ctl!.callId,
            ok: true,
            data: {
                sessionId: 3, platform: "android",
                primitives: ["commands", "events"], modules: ["elur.camera"],
            },
        }));
        expect(await helloP).toMatchObject({ sessionId: 3 });
        const cam = host.modules.register(cameraDef);
        const seen: unknown[] = [];
        cam.on("shutter", (d) => seen.push(d));
        host.dispatchEvent("__elur_module_event", JSON.stringify({
            module: "elur.camera", event: "shutter", sessionId: 99, data: 1,
        }));
        host.dispatchEvent("__elur_module_event", JSON.stringify({
            module: "elur.camera", event: "shutter", sessionId: 3, data: 2,
        }));
        expect(seen).toEqual([2]);
        host.close();
    });

    it("close() rechaza invocaciones pendientes (session_reset)", async () => {
        const { host } = hostWithBridge();
        const cam = host.modules.register(cameraDef);
        const p = cam.invoke("capture");
        host.close();
        await expect(p).rejects.toMatchObject({ code: "session_reset" });
    });

    it("sin callCommand en el bridge, invoke rechaza unavailable", async () => {
        (globalThis as Record<string, unknown>).ElurBridge = { flush: () => { } };
        const host = createEmbeddedHost({});
        const cam = host.modules.register(cameraDef);
        await expect(cam.invoke("capture")).rejects.toMatchObject({
            code: "unavailable",
        });
        host.close();
    });
});
