// ADR-0043/0051 — plugin SDK: defineNativeModule + ModuleRuntime con
// TestHost de referencia (CommandBridge fake que simula el lado nativo).
import { describe, it, expect } from "vitest";
import {
    defineNativeModule,
    createModuleRuntime,
    NATIVE_ABI_VERSION,
} from "../../src/native/module";
import type { NativeModuleDef, CommandBridge } from "../../src/native/module";
import { createEmbeddedHost } from "../../src/backends/android";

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
    events: ["shutter"],
};

/** TestHost de referencia: simula el registro nativo (ModuleRegistry)
 *  en memoria — responde por dispatchResult como haría el host real
 *  vía __elur_module_result. */
function createTestHost() {
    const calls: Array<{ callId: number; module: string; command: string; args: unknown }> = [];
    const cancelled: number[] = [];
    let responder: ((callId: number, ok: boolean, payload: unknown) => void) | null = null;
    const bridge: CommandBridge = {
        callCommand(callId, module, command, argsJson) {
            calls.push({ callId, module, command, args: JSON.parse(argsJson) });
        },
        cancelCommand(callId) {
            cancelled.push(callId);
        },
    };
    return {
        bridge,
        calls,
        cancelled,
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
});

describe("ModuleRuntime", () => {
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

    it("comando no declarado rechaza ENOENT sin tocar el bridge", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        await expect(cam.invoke("zoom")).rejects.toMatchObject({ code: "ENOENT" });
        expect(host.calls).toHaveLength(0);
    });

    it("error del host rechaza con code/msg", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        host.fail(host.calls[0].callId, "EPERM", "sin permiso de cámara");
        await expect(p).rejects.toMatchObject({ code: "EPERM" });
    });

    it("cancel() notifica al host y rechaza ECANCEL; respuesta tardía se ignora", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        host.bind(rt);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        const callId = host.calls[0].callId;
        p.cancel();
        expect(host.cancelled).toEqual([callId]);
        await expect(p).rejects.toMatchObject({ code: "ECANCEL" });
        host.respond(callId, { uri: "tardío" }); // no debe romper nada
    });

    it("eventos de módulo llegan a suscriptores; unsubscribe corta", () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const seen: unknown[] = [];
        const off = cam.on("shutter", (d) => seen.push(d));
        rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 100 } });
        off();
        rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 200 } });
        expect(seen).toEqual([{ iso: 100 }]);
    });

    it("reset() rechaza pendientes con ERESET", async () => {
        const host = createTestHost();
        const rt = createModuleRuntime(host.bridge);
        const cam = rt.register(cameraDef);
        const p = cam.invoke("capture");
        rt.reset();
        await expect(p).rejects.toMatchObject({ code: "ERESET" });
    });
});

describe("embedded host — routing de módulos", () => {
    function hostWithBridge() {
        const sent: Array<{ callId: number; module: string; command: string }> = [];
        (globalThis as Record<string, unknown>).ElurBridge = {
            flush: () => {},
            callCommand(callId: number, module: string, command: string, argsJson: string) {
                sent.push({ callId, module, command });
            },
            cancelCommand: () => {},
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

    it("close() rechaza invocaciones pendientes (ERESET)", async () => {
        const { host } = hostWithBridge();
        const cam = host.modules.register(cameraDef);
        const p = cam.invoke("capture");
        host.close();
        await expect(p).rejects.toMatchObject({ code: "ERESET" });
    });

    it("sin callCommand en el bridge, invoke rechaza EUNAVAILABLE-ish", async () => {
        (globalThis as Record<string, unknown>).ElurBridge = { flush: () => {} };
        const host = createEmbeddedHost({});
        const cam = host.modules.register(cameraDef);
        await expect(cam.invoke("capture")).rejects.toThrow(/callCommand/);
        host.close();
    });
});
