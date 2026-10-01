// Tests del facade CESM y su contrato en el manifiesto (ADR-0055).
// El host nativo se simula con un stub de globalThis.ElurSharedMemory —
// misma forma que instalan los adapters QuickJS/Hermes.
import { describe, it, expect, afterEach } from "vitest";
import {
    attachSharedRegion,
    attachSharedRing,
    disposeSharedRegions,
    resolveSharedMarker,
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

describe("marcador $cesm en envelopes (ADR-0055)", () => {
    it("resuelve el marcador al objeto de datos del fallback", () => {
        stubHost({
            get: () => 0,
        } as never);
        (globalThis as Record<string, unknown>).ElurSharedMemory = {
            attach: () => ({
                get: () => 0, set: () => { }, version: () => 0,
                dispose: () => { }, writeAll: () => { },
                readAll: () => [120.5, 640],
            }),
        };
        const out = resolveSharedMarker({
            $cesm: "ev:h42:scroll", keys: ["y", "vh"], key: "item-7",
        }) as Record<string, number | string>;
        expect(out.y).toBe(120.5);
        expect(out.vh).toBe(640);
        expect(out.key).toBe("item-7"); // campos extra del marcador se preservan
    });

    it("cachea la proyección y la libera en disposeSharedRegions", () => {
        let attaches = 0;
        let disposed = 0;
        (globalThis as Record<string, unknown>).ElurSharedMemory = {
            attach: () => {
                attaches++;
                return {
                    get: () => 0, set: () => { }, version: () => 0,
                    dispose: () => { disposed++; }, writeAll: () => { },
                    readAll: () => [1],
                };
            },
        };
        resolveSharedMarker({ $cesm: "ev:a:scroll", keys: ["y"] });
        resolveSharedMarker({ $cesm: "ev:a:scroll", keys: ["y"] });
        expect(attaches).toBe(1); // cachea por nombre
        disposeSharedRegions();
        expect(disposed).toBe(1);
    });

    it("marcador sin región posible → fail-loud (host/JS desincronizados)", () => {
        expect(() =>
            resolveSharedMarker({ $cesm: "ev:x:scroll", keys: ["y"] })
        ).toThrow(/desincronizados/);
    });

    it("datos sin marcador pasan intactos", () => {
        const d = { y: 10, vh: 300 };
        expect(resolveSharedMarker(d)).toBe(d);
        expect(resolveSharedMarker(null)).toBeNull();
        expect(resolveSharedMarker("texto")).toBe("texto");
    });
});

describe("attachSharedRing (ADR-0105)", () => {
    it("sin host → null (misma regla de fallback que attach)", () => {
        expect(attachSharedRing("bin")).toBeNull();
    });

    it("región ring → SharedRing con los métodos de bytes", () => {
        (globalThis as Record<string, unknown>).ElurSharedMemory = {
            attach: () => ({
                mode: "ring",
                get: () => 0, set: () => { }, readAll: () => [],
                writeAll: () => { }, version: () => 0, dispose: () => { },
                ringWrite: (b: number[]) => b.length,
                ringRead: (n: number) => new Array(n).fill(0),
                ringAvailable: () => 3, ringFree: () => 5,
                ringCapacity: () => 8,
            }),
        };
        const r = attachSharedRing("bin")!;
        expect(r.mode).toBe("ring");
        expect(r.ringWrite([1, 2, 3])).toBe(3);
        expect(r.ringAvailable()).toBe(3);
    });

    it("región plain → excepción (desajuste de contrato, no fallback)", () => {
        stubHost();
        expect(() => attachSharedRing("anim")).toThrow(/mode:"ring"/);
    });
});

describe("manifiesto: sharedMemory en type-strings DSL (ABI v6, ADR-0092)", () => {
    const base = {
        name: "elur.anim", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
        capabilities: [SHARED_MEMORY_CAPABILITY],
    };

    it("acepta regiones declaradas con la capability", () => {
        const def = defineNativeModule({
            ...base,
            sharedMemory: {
                anim: {
                    byteLength: "number",
                    mode: "'plain'",
                    access: "'readWrite'",
                    workletSafe: "boolean",
                },
            },
        });
        expect(def.sharedMemory!.anim.mode).toBe("'plain'");
    });

    it("rechaza sharedMemory sin la capability", () => {
        expect(() => defineNativeModule({
            ...base, capabilities: ["otra"],
            sharedMemory: { a: { byteLength: "number" } },
        })).toThrow(/elur\.shared-memory/);
    });

    it("rechaza byteLength ausente/no-number; mode ring aceptado (ABI v6)", () => {
        expect(() => defineNativeModule({
            ...base, sharedMemory: { a: { mode: "'plain'" } },
        })).toThrow(/byteLength/);
        expect(() => defineNativeModule({
            ...base, sharedMemory: { a: { byteLength: "string" } },
        })).toThrow(/byteLength/);
        const def = defineNativeModule({
            ...base, sharedMemory: { r: { byteLength: "number", mode: "'ring'" } },
        });
        expect(def.sharedMemory!.r.mode).toBe("'ring'");
    });

    it("rechaza campos fuera del vocabulario y uniones fuera del dominio", () => {
        expect(() => defineNativeModule({
            ...base,
            sharedMemory: { a: { byteLength: "number", peso: "number" } },
        })).toThrow(/vocabulario/);
        expect(() => defineNativeModule({
            ...base,
            sharedMemory: { a: { byteLength: "number", mode: "'dual'" } },
        })).toThrow(/vocabulario/);
        expect(() => defineNativeModule({
            ...base,
            sharedMemory: { a: { byteLength: "number", access: "string" } },
        })).toThrow(/literal/);
    });
});
