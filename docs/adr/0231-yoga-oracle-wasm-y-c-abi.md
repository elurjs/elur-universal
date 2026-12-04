# ADR-0231 — `yoga_oracle` reentrante con C ABI (`libelur_oracle`) y target WASM/WASI (`yoga_oracle.wasm`)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

El oráculo de layout (`native/layout-oracle/oracle.cpp`, ADR-0107) usaba estado global estático (`g_cfg`, `g_nodes`, `g_order`) y únicamente compilaba a un ejecutable CLI invocado mediante `spawnSync`. Ese modelo no permitía invocarlo in-process desde Go (`wazero` / CGo), Edge Workers, ni escalaba bajo alta concurrencia de agentes IA sin coste de subproceso.

## Decisión

1. **Separación núcleo reentrante + C ABI (`elur_oracle.h`, `oracle_core.cpp`)**:
   - Toda ejecución instancia su propia `OracleSession` (con `YGConfigRef` y liberación completa de nodos en destructor), eliminando estado global mutable y fugas de memoria.
   - Se exportan cuatro símbolos C estables (`elur_oracle_abi_version() == 1`):
     - `int32_t elur_oracle_eval(const char* input, int32_t input_len, char* out, int32_t out_cap)`
     - `void* elur_oracle_alloc(int32_t size)`
     - `void elur_oracle_free(void* ptr)`
     - `int32_t elur_oracle_abi_version(void)`
   - El ejecutable `yoga_oracle` (`oracle.cpp`) delega directamente en `elur_oracle_eval`, garantizando 0.0 px de deriva entre CLI, librería compartida y WASM.
2. **Targets de build (`CMakeLists.txt`, `build-wasm.sh`)**:
   - Build nativo produce tanto el ejecutable `yoga_oracle` como la librería compartida `libelur_oracle.{so,dylib,dll}`.
   - Build con `-DELUR_BUILD_WASM=ON` (WASI-SDK reactor) produce `yoga_oracle.wasm` portable, sin acceso a filesystem ni red.
3. **Cargador WebAssembly in-process (`src/sdui/wasmOracle.ts`)**:
   - `createWasmOracle(wasmBytes)` instancia `yoga_oracle.wasm` en V8/Bun/Deno/Cloudflare Workers y expone `evalRaw`/`evalRects` compatibles con `irToOracleInput`, `layoutRules` y `a11yRules`.

## Consecuencias

- Go (`github.com/elurjs/elur-sdui-go`), `@elurjs/sdui-server` y el CLI comparten exactamente el mismo motor Yoga 3.2.1 con paridad de 0.0 px y aislamiento de memoria.
