// native/layout-oracle/elur_oracle.h — C ABI portable para yoga_oracle
// (ADR-0231): compartida por la librería nativa `libelur_oracle.{so,dylib,dll}`
// y el módulo WASM/WASI `yoga_oracle.wasm` (Go/wazero, Node, Bun, Deno, Workers).
#pragma once

#include <stdint.h>

#if defined(__EMSCRIPTEN__) || defined(__wasi__)
#define ELUR_ORACLE_EXPORT __attribute__((visibility("default")))
#elif defined(_WIN32)
#define ELUR_ORACLE_EXPORT __declspec(dllexport)
#else
#define ELUR_ORACLE_EXPORT __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

/** Evalúa un programa de layout (formato stdin de yoga_oracle) de forma
 *  reentrante y sin fugas de memoria.
 *  Devuelve:
 *    >= 0 : bytes escritos en `out` (sin NUL final).
 *    < 0  : -(bytes necesarios) si `out_cap` es insuficiente o -1 en error. */
ELUR_ORACLE_EXPORT int32_t elur_oracle_eval(const char *input,
                                            int32_t input_len,
                                            char *out,
                                            int32_t out_cap);

/** Helpers de memoria lineal para consumidores WASM (wazero / WebAssembly). */
ELUR_ORACLE_EXPORT void *elur_oracle_alloc(int32_t size);
ELUR_ORACLE_EXPORT void elur_oracle_free(void *ptr);

/** Versión del contrato C ABI del oráculo (1). */
ELUR_ORACLE_EXPORT int32_t elur_oracle_abi_version(void);

#ifdef __cplusplus
}
#endif
