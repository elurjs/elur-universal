// Codec binario (ADR-0106): round-trip del formato flat LE, el wire
// {$bin:region,len} sobre Commands con host simulado, y el runtime path
// (codecInvoke: marker, reply binaria, cancel temprano, fallback).
import { describe, it, expect } from "vitest";
import {
    BINARY_CODEC_CAPABILITY,
    decodeBin,
    encodeBin,
    isBinMarker,
} from "../../src/native/binaryCodec";
import {
    createModuleRuntime,
    defineNativeModule,
} from "../../src/native/module";
import {
    MODULE_CTL,
    NATIVE_ABI_VERSION,
    SHARED_MEMORY_CAPABILITY,
} from "../../src/native/manifest";
import type { CommandBridge } from "../../src/native/module";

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

// ── Runtime path: codecInvoke con CESM simulado ──────────────────────

type Wire = { callId: number; module: string; command: string; args: any };

/** Rings FIFO compartidos host↔JS por nombre (semántica SPSC del core). */
function makeCesmSim() {
    const rings = new Map<string, { cap: number; buf: number[] }>();
    const writeRaw = (name: string, bytes: number[]) => {
        const r = rings.get(name);
        if (!r) return -1;
        const n = Math.min(r.cap - r.buf.length, bytes.length);
        for (let i = 0; i < n; i++) r.buf.push(bytes[i] & 255);
        return n;
    };
    const readRaw = (name: string, n: number) => {
        const r = rings.get(name);
        if (!r) return null;
        const k = Math.min(n, r.buf.length);
        const out = r.buf.slice(0, k);
        r.buf = r.buf.slice(k);
        return out;
    };
    (globalThis as any).ElurSharedMemory = {
        attach: (name: string) =>
            rings.has(name)
                ? {
                    mode: "ring",
                    ringWrite: (b: number[]) => writeRaw(name, b),
                    ringRead: (n: number) => readRaw(name, n) ?? [],
                    ringAvailable: () => rings.get(name)!.buf.length,
                    ringFree: () => rings.get(name)!.cap - rings.get(name)!.buf.length,
                    ringCapacity: () => rings.get(name)!.cap,
                }
                : null,
    };
    return { rings, writeRaw, readRaw };
}

function makeRuntime(opts?: {
    deferCesm?: boolean;
    onModuleCmd?: (command: string, args: any) => any;
}) {
    const sim = makeCesmSim();
    const calls: Wire[] = [];
    let respond: (id: number, ok: boolean, p: unknown) => void = () => { };
    const HELLO = {
        sessionId: 1, platform: "android",
        primitives: ["commands", "events", "sharedMemory", "binaryCodec"],
        modules: ["elur.codec"], moduleAbi: NATIVE_ABI_VERSION,
    };
    const bridge: CommandBridge = {
        callCommand(callId, module, command, argsJson) {
            const args = JSON.parse(argsJson);
            calls.push({ callId, module, command, args });
            if (module === MODULE_CTL) {
                if (command === "handshake") respond(callId, true, HELLO);
                else if (command === "cesm.create") {
                    if (opts?.deferCesm) return; // respuesta manual
                    sim.rings.set(args.name, { cap: args.byteLength, buf: [] });
                    respond(callId, true, {});
                } else respond(callId, true, {});
                return;
            }
            if (isBinMarker(args)) {
                const raw = sim.readRaw(args.$bin, args.len);
                const decoded = raw && raw.length === args.len ? decodeBin(raw) : null;
                const res = opts?.onModuleCmd?.(command, decoded) ?? { v: (decoded as any)?.v };
                const out = encodeBin(res);
                const outName = args.$bin + "/out";
                if (out && sim.rings.has(outName) &&
                    sim.writeRaw(outName, out) === out.length) {
                    respond(callId, true, { $bin: outName, len: out.length });
                } else {
                    respond(callId, true, res);
                }
                return;
            }
            respond(callId, true, opts?.onModuleCmd?.(command, args) ?? {});
        },
    };
    const rt = createModuleRuntime(bridge);
    respond = rt.dispatchResult;
    return { rt, calls, sim };
}

const codecDef = {
    name: "elur.codec", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
    capabilities: [SHARED_MEMORY_CAPABILITY, BINARY_CODEC_CAPABILITY],
    commands: { transfer: { input: { v: "Payload" }, output: { v: "Payload" } } },
    types: { Payload: { s: "string", n: "number" } },
    sharedMemory: { "codec.bin": { byteLength: "number", mode: "'ring'" } },
    binaryCodec: { region: "codec.bin", byteLength: 4096 },
};

describe("binaryCodec en el runtime (ADR-0106)", () => {
    it("invoke viaja binario: marker $bin + reply por <region>/out", async () => {
        const { rt, calls } = makeRuntime();
        const h = rt.register(codecDef);
        await rt.handshake();
        const res = await h.invoke("transfer", {
            v: { s: "áéí 🚀", n: 7 },
        }) as any;
        const wire = calls.find((c) => c.command === "transfer")!;
        expect(isBinMarker(wire.args)).toBe(true);
        expect(wire.args.$bin).toBe("codec.bin");
        expect(res.v.s).toBe("áéí 🚀");
    });

    it("cancel antes de emitir el wire → cancelled inmediato, sin call", async () => {
        const { rt, calls } = makeRuntime({ deferCesm: true });
        const h = rt.register(codecDef);
        await rt.handshake();
        const p = h.invoke("transfer", { v: { s: "x", n: 1 } });
        p.cancel(); // regiones aún sin responder — el wire no debe salir
        await expect(p).rejects.toMatchObject({ code: "cancelled" });
        expect(calls.filter((c) => c.command === "transfer")).toHaveLength(0);
    });

    it("host sin CESM (cesm.create falla) → fallback JSON transparente", async () => {
        const sim = makeCesmSim();
        const calls: Wire[] = [];
        let respond: any = () => { };
        const bridge: CommandBridge = {
            callCommand(callId, module, command, argsJson) {
                const args = JSON.parse(argsJson);
                calls.push({ callId, module, command, args });
                if (module === MODULE_CTL) {
                    respond(callId, true, command === "handshake"
                        ? {
                            sessionId: 1, platform: "android",
                            primitives: ["commands", "events", "sharedMemory", "binaryCodec"],
                            modules: ["elur.codec"], moduleAbi: NATIVE_ABI_VERSION,
                        }
                        : command === "cesm.create"
                            ? respond(callId, false, { code: "unavailable", msg: "sin cesm" })
                            : {});
                    return;
                }
                respond(callId, true, { v: args.v });
            },
        };
        void sim;
        const rt = createModuleRuntime(bridge);
        respond = rt.dispatchResult;
        const h = rt.register(codecDef);
        await rt.handshake();
        const res = await h.invoke("transfer", { v: { s: "s", n: 2 } }) as any;
        const wire = calls.find((c) => c.command === "transfer")!;
        expect(wire.args.$bin).toBeUndefined();
        expect(wire.args.v.s).toBe("s");
        expect(res.v.n).toBe(2);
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
