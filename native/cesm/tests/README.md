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

## Resultado — 2026-09-23, x86_64, GCC 13.3.0, quickjs-ng v0.16.2

```
== 15 tests, 0 fallos ==
```

| Test | Qué prueba |
| --- | --- |
| core_create_attach_release | create/attach/release, handle inválido tras release, proyección viva sigue válida |
| core_capability_gate | sin gate → Denied; gate por requester |
| core_duplicate_and_invalid | duplicado, byteLength 0, ring no implementado, handle desconocido |
| core_projection_outlives_release | shared_ptr de proyección retiene la región tras release del registry |
| core_engine_registry | registerEngine + introspección |
| slots_roundtrip | write/read f64, version seq |
| slots_bounds_and_access | fuera de rango, región read-only |
| slots_batch_consistency | writeAll/readAll atómicos |
| slots_seqlock_stress | 200k lotes (i,i+1,i+2) con lector concurrente — **0 lecturas rasgadas** |
| slots_latest_wins | último lote completo visible |
| qjs_attach_and_slots_from_js | API JS completa sobre runtime real; dispose → excepción |
| qjs_two_runtimes_share_region | dos JSRuntime (dos heaps) comparten región — modelo del canal Hermes↔worklet |
| qjs_capability_denied_throws | attach denegado lanza `shared_memory_access_denied` en JS |
| qjs_projection_keeps_region_alive | release del registry + proyección viva + GC |
| core_clear_session_boundary | clear() retira el registry; proyección viva conserva datos; nombre reutilizable |

Adapter Hermes: `cesm_hermes_compile_check` compila `RegionObject`/
`SharedMemoryObject`/`installElurSharedMemory` contra `jsi/jsi.h`
vendorizado (no hay libhermes enlazable en x86).

## Otros niveles ejecutados (2026-09-23)

- `bun run typecheck` — limpio.
- `bun run test` (vitest) — `test-shared-memory.test.ts` 7/7 +
  `test-native-module.test.ts` 13/13.
- `bun run test:parity` — 34/34 runs (17 qjs + 17 hermes), incluido
  `shared-memory.js` (fallback null + validación de manifiesto ABI v2).
- `cd targets/android && ./gradlew assembleDebug` — BUILD SUCCESSFUL,
  ambas ABIs (arm64-v8a, x86_64) con ambos bridges enlazando el core.

## Limitaciones conocidas

- Runtime Hermes real no probado en host (sin libhermes x86); la
  proyección JSI es simétrica a la de QuickJS y compile-checks, pero la
  verificación final es en dispositivo.
- El canal CESM aún no tiene consumidor de producción: llega con el
  runner de worklets (Phase 1.5). El JNI `cesmCreateRegion` existe para
  pruebas de integración en dispositivo.
- Race entre `JS_NewClassID` y registro por runtime resuelto con `Env`
  por runtime (ver QuickJsAdapter.h) — encontrado por crash en tests.
