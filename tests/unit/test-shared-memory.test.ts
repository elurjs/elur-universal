// Tests del facade CESM y su contrato en el manifiesto (ADR-0055).
// El host nativo se simula con un stub de globalThis.ElurSharedMemory —
// misma forma que instalan los adapters QuickJS/Hermes.
import { describe, it, expect, afterEach } from "vitest";
import {
    attachSharedRegion,
    sharedMemoryAvailable,
    SHARED_MEMORY_CAPABILITY,
} from "../../src/native/sharedMemory";
import { defineNativeModule } from "../../src/native/module";
import { NATIVE_ABI_VERSION } from "../../src/native/manifest";

function stubHost(region?: { get(i: number): number }) {
    const g = globalThis as Record<string, unknown>;
    g.ElurSharedMemory = {
        attach(name: string) {
            if (name === "missing") throw new Error("shared_memory_not_found");
            return region ?? {
                get: () => 1, set: () => { }, readAll: () => [1],
                writeAll: () => { }, version: () => 0, dispose: () => { },
            };
        },
    };
}

afterEach(() => {
    delete (globalThis as Record<string, unknown>).ElurSharedMemory;
});

describe("facade CESM", () => {
    it("sin host → attachSharedRegion devuelve null (fallback §6.4.10)", () => {
        expect(sharedMemoryAvailable()).toBe(false);
        expect(attachSharedRegion("anim")).toBeNull();
    });

    it("con host → devuelve la proyección tipada", () => {
        stubHost({ get: () => 42 });
        expect(sharedMemoryAvailable()).toBe(true);
        const r = attachSharedRegion("anim")!;
        expect(r.get(0)).toBe(42);
    });

    it("errores del host propagan (fail-loud), no se tragan", () => {
        stubHost();
        expect(() => attachSharedRegion("missing")).toThrow(/not_found/);
    });

    it("nombre inválido falla antes de llamar al host", () => {
        stubHost();
        expect(() => attachSharedRegion("")).toThrow(/nombre requerido/);
    });
});

describe("manifiesto: sharedMemory (ABI v2)", () => {
    const base = {
        name: "elur.anim", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
        capabilities: [SHARED_MEMORY_CAPABILITY],
    };

    it("acepta regiones declaradas con la capability", () => {
        const def = defineNativeModule({
            ...base,
            sharedMemory: { anim: { byteLength: 64, workletSafe: true } },
        });
        expect(def.sharedMemory!.anim.workletSafe).toBe(true);
    });

    it("rechaza sharedMemory sin la capability", () => {
        expect(() => defineNativeModule({
            ...base, capabilities: ["otra"],
            sharedMemory: { a: { byteLength: 8 } },
        })).toThrow(/elur\.shared-memory/);
    });

    it("rechaza byteLength <= 0 y mode ring (sin implementar)", () => {
        expect(() => defineNativeModule({
            ...base, sharedMemory: { a: { byteLength: 0 } },
        })).toThrow(/byteLength/);
        expect(() => defineNativeModule({
            ...base, sharedMemory: { a: { byteLength: 8, mode: "ring" } },
        })).toThrow(/ring/);
    });
});
