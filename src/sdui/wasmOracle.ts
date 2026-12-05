// src/sdui/wasmOracle.ts — cargador WebAssembly in-process para `layout_oracle.wasm`
// (Taffy 0.14 sin WASI ~422 KB, compatible también con `yoga_oracle.wasm` WASI)
// (ADR-0231): ejecuta el mismo motor Yoga 3.2.1 C++ en <1 ms en Node, Bun,
// Deno y Cloudflare Workers sin spawnSync ni subprocesos. DOM-free.

import { utf8Decode, utf8Encode } from "./hash";
import { parseOracleRects, type OracleRect } from "./oracle";

export type WasmOracleExports = {
    memory: WebAssembly.Memory;
    elur_oracle_eval: (inPtr: number, inLen: number, outPtr: number, outCap: number) => number;
    elur_oracle_alloc: (size: number) => number;
    elur_oracle_free: (ptr: number) => void;
    elur_oracle_abi_version?: () => number;
    elur_oracle_engine_id?: () => number;
    _initialize?: () => void;
};

export type OracleEvaluator = {
    readonly abiVersion: number;
    readonly engine: "taffy" | "yoga";
    readonly supportsGrid: boolean;
    evalRaw(program: string): string;
    evalRects(program: string): Record<string, OracleRect>;
};

/** Instancia un evaluador in-process sobre los bytes de `layout_oracle.wasm`
 *  (Taffy wasm32 sin acceso a filesystem ni red — sandbox puro; también acepta
 *  `yoga_oracle.wasm` WASI legacy como fallback). */
export async function createWasmOracle(
    wasmBytes: Uint8Array | ArrayBuffer,
): Promise<OracleEvaluator> {
    let memRef: WebAssembly.Memory | null = null;
    // Stubs WASI preview1 mínimos para un reactor C++ puro de cómputo.
    const wasiStubs = {
        wasi_snapshot_preview1: {
            proc_exit: (code: number) => {
                throw new Error(`layout_oracle.wasm proc_exit(${code})`);
            },
            fd_write: () => 0,
            fd_close: () => 0,
            fd_seek: () => 0,
            fd_read: () => 0,
            fd_fdstat_get: () => 8,
            fd_prestat_get: () => 8,
            fd_prestat_dir_name: () => 8,
            environ_sizes_get: (countPtr: number, bufSizePtr: number) => {
                if (memRef) {
                    const dv = new DataView(memRef.buffer);
                    dv.setUint32(countPtr, 0, true);
                    dv.setUint32(bufSizePtr, 0, true);
                }
                return 0;
            },
            environ_get: () => 0,
            clock_time_get: (_id: number, _prec: unknown, outPtr: number) => {
                if (memRef) {
                    const dv = new DataView(memRef.buffer);
                    dv.setUint32(outPtr, 0, true);
                    dv.setUint32(outPtr + 4, 0, true);
                }
                return 0;
            },
        },
    };
    const bytes = wasmBytes instanceof Uint8Array
        ? wasmBytes
        : new Uint8Array(wasmBytes);
    const mod = await WebAssembly.instantiate(
        bytes as unknown as BufferSource,
        wasiStubs,
    );
    const inst: WebAssembly.Instance = "instance" in mod
        ? (mod as unknown as WebAssembly.WebAssemblyInstantiatedSource).instance
        : (mod as unknown as WebAssembly.Instance);
    const exp = inst.exports as unknown as WasmOracleExports;
    memRef = exp.memory;
    if (typeof exp._initialize === "function") exp._initialize();
    const abiVersion = typeof exp.elur_oracle_abi_version === "function"
        ? exp.elur_oracle_abi_version() : 1;
    const engineId = typeof exp.elur_oracle_engine_id === "function"
        ? exp.elur_oracle_engine_id() : 1;
    const engine: "taffy" | "yoga" = engineId === 2 ? "taffy" : "yoga";
    const supportsGrid = engine === "taffy";

    const evalRaw = (program: string): string => {
        const inBytes = utf8Encode(program);
        const inPtr = exp.elur_oracle_alloc(inBytes.length || 1);
        if (!inPtr) throw new Error("layout_oracle.wasm: alloc input falló");
        let outCap = 65536;
        let outPtr = exp.elur_oracle_alloc(outCap);
        if (!outPtr) {
            exp.elur_oracle_free(inPtr);
            throw new Error("layout_oracle.wasm: alloc output falló");
        }
        try {
            new Uint8Array(exp.memory.buffer, inPtr, inBytes.length).set(inBytes);
            let written = exp.elur_oracle_eval(inPtr, inBytes.length, outPtr, outCap);
            if (written < 0) {
                const needed = -written;
                exp.elur_oracle_free(outPtr);
                outCap = needed;
                outPtr = exp.elur_oracle_alloc(outCap);
                if (!outPtr) throw new Error("layout_oracle.wasm: realloc output falló");
                written = exp.elur_oracle_eval(inPtr, inBytes.length, outPtr, outCap);
            }
            if (written <= 0) return "";
            const outSlice = new Uint8Array(exp.memory.buffer, outPtr, written).slice();
            return utf8Decode(outSlice);
        } finally {
            exp.elur_oracle_free(inPtr);
            if (outPtr) exp.elur_oracle_free(outPtr);
        }
    };

    return {
        abiVersion,
        engine,
        supportsGrid,
        evalRaw,
        evalRects: (program: string) => parseOracleRects(evalRaw(program)),
    };
}
