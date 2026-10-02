# CESM tests — evidencia

Harness standalone que compila el core + adapter QuickJS contra el
runtime real (`libqjs.a` del clone `quickjs-ng` de la raíz) y ejecuta
en x86 sin Android. El adapter Hermes se compile-checks contra los
headers JSI vendorizados; su runtime se verifica en dispositivo.

## Cómo correr

```bash
cd framework/native/cesm/tests
cmake -B build -S . && cmake --build build && ./build/cesm_tests
```

`QJS_ROOT` (cache var) apunta a `../../../../quickjs-ng` por defecto.

## Resultado — 2026-10-02, x86_64, GCC 13.3.0, quickjs-ng v0.16.2

```
== 35 tests, 0 fallos ==
```

| Test | Qué prueba |
| --- | --- |
| core_create_attach_release | create/attach/release, handle inválido tras release, proyección viva sigue válida |
| core_capability_gate | sin gate → Denied; gate por requester |
| core_duplicate_and_invalid | duplicado, byteLength 0, mode inválido, handle desconocido |
| core_projection_outlives_release | shared_ptr de proyección retiene la región tras release del registry |
| core_engine_registry | registerEngine + introspección |
| core_clear_session_boundary | clear() retira el registry; proyección viva conserva datos; nombre reutilizable |
| slots_roundtrip | write/read f64, version seq |
| slots_bounds_and_access | fuera de rango, región read-only |
| slots_batch_consistency | writeAll/readAll atómicos |
| slots_seqlock_stress | 200k lotes (i,i+1,i+2) con lector concurrente — **0 lecturas rasgadas** |
| slots_latest_wins | último lote completo visible |
| ring_create_and_capacity | creación `mode:"ring"`, capacidad, `ringAvailable`/`ringFree` |
| ring_write_read_fifo | write+read FIFO básico |
| ring_fail_on_full_never_drops | write parcial fail-on-full — 0 = sin espacio, nunca drop silencioso |
| ring_wraparound | wraparound del buffer circular |
| ring_access_gating | gating de `ringWrite`/`ringRead` por el decl `access` |
| ring_reset_discards_pending | reset vacía el ring |
| ring_plain_region_has_no_ring_semantics | región `plain` no expone ops de ring |
| qjs_attach_and_slots_from_js | API JS completa sobre runtime real; dispose → excepción |
| qjs_two_runtimes_share_region | dos JSRuntime (dos heaps) comparten región — modelo del canal Hermes↔worklet |
| qjs_capability_denied_throws | attach denegado lanza `shared_memory_access_denied` en JS |
| qjs_projection_keeps_region_alive | release del registry + proyección viva + GC |
| qjs_ring_from_js | `attachSharedRing` desde JS real: write/read/available/free/capacity |
| qjs_ring_wraparound_js | wraparound del ring observado desde JS + `ringWait` timeout |
| cas_exchange_and_fail | CAS: intercambio, mismatch, bounds, read-only (ADR-0113) |
| cas_version_only_on_exchange | la versión seq solo avanza en intercambio real |
| wait_version_wakes_on_write | `waitVersion` despierto por `slots::write` |
| wait_version_timeout | `waitVersion` devuelve la misma versión al vencer |
| explicit_notify_wakes_waiters | `notify` despierta sin escritura (misma versión) |
| ring_wait_data | `ringWait` despierto por `ring::write`, 0 en vacío |
| bytes_roundtrip | writeBytes/readBytes crudos + bounds + acceso |
| string_roundtrip | `[u32][utf8]` roundtrip, prefijo corrupto, no-cabe |
| struct_roundtrip | `[f64,i32,u8,str]` roundtrip + layout incompatible |
| bytes_seqlock_consistency | 100k structs bajo estrés — 0 lecturas rasgadas |
| qjs_sync_projection_from_js | proyección JS completa ADR-0113: cas/wait/buffer/bytes/string/struct |

Adapter Hermes: `cesm_hermes_compile_check` compila `RegionObject`/
`SharedMemoryObject`/`installElurSharedMemory` contra `jsi/jsi.h`
vendorizado (no hay libhermes enlazable en x86).

## Otros niveles ejecutados (2026-10-01)

- `bun run typecheck` — limpio.
- `bun run test` (vitest) — `test-shared-memory.test.ts` +
  `test-native-module.test.ts` verdes.
- `bun run test:parity` — 66/66 runs (33 × qjs + hermes), incluido
  `shared-memory.js` (fallback null + validación de manifiesto ABI 7
  con `attachSharedRing` expuesto).
- `cd targets/android && ./gradlew assembleDebug` — BUILD SUCCESSFUL,
  ambas ABIs (arm64-v8a, x86_64) con ambos bridges enlazando el core.

## Limitaciones conocidas

- Runtime Hermes real no probado en host (sin libhermes x86); la
  proyección JSI es simétrica a la de QuickJS y compile-checks, pero la
  verificación final es en dispositivo.
- El ring CESM no tiene aún verificación on-device: el JNI
  `cesmRingWrite`/`cesmRingRead` compila y enlaza en ambos bridges, y la
  semántica queda cubierta por los tests host — la corrida en
  dispositivo queda registrada en `docs/PENDIENTES.md` §2. El primer
  consumidor de producción del ring será el codec binario
  (`elur.binary-codec`, ADR-0106) cuando un módulo lo adopte; el modo
  `plain` sí tiene consumidor real vía UIThreadRunner (ADR-0087 §cesm).
- Race entre `JS_NewClassID` y registro por runtime resuelto con `Env`
  por runtime (ver QuickJsAdapter.h) — encontrado por crash en tests.
