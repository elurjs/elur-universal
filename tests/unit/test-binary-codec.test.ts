// Codec binario (ADR-0106): round-trip del formato flat LE y el wire
// {$bin:region,len} sobre el canal de Commands — host simulado.
import { describe, it, expect } from "vitest";
import {
    BINARY_CODEC_CAPABILITY,
    decodeBin,
    encodeBin,
    isBinMarker,
} from "../../src/native/binaryCodec";
import { defineNativeModule } from "../../src/native/module";
import { NATIVE_ABI_VERSION, SHARED_MEMORY_CAPABILITY } from "../../src/native/manifest";

function roundTrip(v: unknown) {
    const bytes = encodeBin(v);
    expect(bytes).not.toBeNull();
    return decodeBin(bytes!);
}

describe("binaryCodec — round-trip del formato", () => {
    it("primitivas", () => {
        expect(roundTrip(null)).toBeNull();
        expect(roundTrip(false)).toBe(false);
        expect(roundTrip(true)).toBe(true);
        expect(roundTrip(0)).toBe(0);
        expect(Object.is(roundTrip(-0), -0)).toBe(true); // signo preservado
        expect(roundTrip(3.14159)).toBeCloseTo(3.14159, 10);
        expect(roundTrip(-1e300)).toBe(-1e300);
        expect(roundTrip(2 ** 53 - 1)).toBe(2 ** 53 - 1);
        expect(roundTrip(5e-324)).toBe(5e-324); // subnormal mínimo
        expect(roundTrip(NaN)).toBeNaN();
        expect(roundTrip(Infinity)).toBe(Infinity);
        expect(roundTrip(-Infinity)).toBe(-Infinity);
    });

    it("strings con UTF-8 real (multi-byte + surrogate pairs)", () => {
        expect(roundTrip("")).toBe("");
        expect(roundTrip("hola")).toBe("hola");
        expect(roundTrip("áéíóú ñ ç")).toBe("áéíóú ñ ç");
        expect(roundTrip("中文 日本語 한국어")).toBe("中文 日本語 한국어");
        expect(roundTrip("🎉🚀 emoji")).toBe("🎉🚀 emoji");
    });

    it("arrays y objetos anidados", () => {
        expect(roundTrip([])).toEqual([]);
        expect(roundTrip([1, "dos", true, null])).toEqual([1, "dos", true, null]);
        expect(roundTrip({})).toEqual({});
        const nested = { a: { b: { c: [1, { d: "x" }] } }, list: [NaN] };
        const out = roundTrip(nested) as typeof nested;
        expect(out.a.b.c[1]).toEqual({ d: "x" });
        expect(out.list[0]).toBeNaN();
    });

    it("undefined → null (modelo JSON); function → encode null (caller cae a JSON)", () => {
        expect(roundTrip(undefined)).toBeNull();
        expect(roundTrip({ a: undefined })).toEqual({ a: null });
        expect(encodeBin(() => 1)).toBeNull();
        expect(encodeBin({ f: () => 1 })).toBeNull();
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(encodeBin(cyclic)).toBeNull();
    });

    it("decode malformed → throw (fail-loud)", () => {
        expect(() => decodeBin([99])).toThrow(/tag desconocido/);
        expect(() => decodeBin([4, 10, 0, 0, 0])).toThrow(); // string truncado
        expect(() => decodeBin([3])).toThrow(/fin de buffer/);
        const ok = encodeBin(5)!;
        expect(() => decodeBin(ok.concat([7]))).toThrow(/trailing/);
    });

    it("isBinMarker", () => {
        expect(isBinMarker({ $bin: "r", len: 4 })).toBe(true);
        expect(isBinMarker({ $bin: "r" })).toBe(false);
        expect(isBinMarker(null)).toBe(false);
        expect(isBinMarker("x")).toBe(false);
    });
});

describe("binaryCodec en el def (ADR-0106)", () => {
    const base = {
        name: "elur.cam", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
        capabilities: [SHARED_MEMORY_CAPABILITY, BINARY_CODEC_CAPABILITY],
        commands: { shoot: { input: {}, output: {} } },
        sharedMemory: { bin: { byteLength: "number", mode: "'ring'" } },
    };

    it("acepta binaryCodec con capability + región ring", () => {
        const def = defineNativeModule({ ...base, binaryCodec: { region: "bin" } });
        expect(def.binaryCodec!.region).toBe("bin");
    });

    it("rechaza sin capability, región inexistente o no-ring", () => {
        expect(() => defineNativeModule({
            ...base,
            capabilities: [SHARED_MEMORY_CAPABILITY],
            binaryCodec: { region: "bin" },
        })).toThrow(/binary-codec/);
        expect(() => defineNativeModule({
            ...base, binaryCodec: { region: "nope" },
        })).toThrow(/sharedMemory/);
        expect(() => defineNativeModule({
            ...base,
            sharedMemory: { bin: { byteLength: "number", mode: "'plain'" } },
            binaryCodec: { region: "bin" },
        })).toThrow(/ring/);
    });
});
