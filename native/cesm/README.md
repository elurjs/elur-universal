# CESM — CrossEngineSharedMemory

Servicio nativo **platform-agnostic y engine-agnostic** para compartir
regiones de memoria entre motores/contextos JS sin serializar por dato.
Implementa el subconjunto mínimo de §6.4 del documento maestro que los
worklets necesitan — decisión y límites en ADR-0055.

## Ubicación y límites

```
native/cesm/
  core/        # Region, Core (registry + handles + capability gate),
               # Slots (latest-value seqlock), EngineAdapter, Types
  adapters/
    quickjs/   # C API quickjs-ng — cualquier plataforma
    hermes/    # JSI — Android e iOS por igual
  tests/       # harness standalone host (x86), ver tests/README.md
```

El core **no incluye** headers de motor ni de plataforma. Los adapters
conocen su motor pero no la plataforma. El glue de plataforma (JNI,
habilitación por host) vive en `targets/<p>/` — Android es hoy el único
host con lado C++ propio; web no consume CESM (un solo motor).

## Qué implementa el MVP

- Regiones `plain` latest-value: `{ seq u64, slots f64[N] }` con
  seqlock — lectura libre de locks con retry, escritura serializada
  por mutex de región, lotes atómicos (`readAll`/`writeAll` ven el lote
  completo o el anterior, nunca mezcla).
- Handles `u64` opacos; proyecciones JS retienen `shared_ptr` — la
  región sobrevive a `releaseRegion` mientras haya proyección viva.
- Capability gate inyectado por el host (`setCapabilityGate`); sin
  gate → todo denegado (opt-in, default cerrado).
- Proyección JS idéntica en ambos motores:
  `ElurSharedMemory.attach(name)` → `{get,set,readAll,writeAll,version,dispose}`.
- Facade JS DOM-free en `src/native/sharedMemory.ts`:
  `attachSharedRegion` devuelve `null` si el host no ofrece CESM →
  el llamador usa el fallback serializado (regla §6.4.10).
- Contrato de módulo: `NativeModuleDef.sharedMemory` +
  `SHARED_MEMORY_CAPABILITY` (`NATIVE_ABI_VERSION` 2).

## Diferido explícitamente

Regiones `ring` (audio/cámara), `waitForSignal`/`notify`/CAS expuestos,
proyección `ArrayBuffer` cruda (hoy los slots van por accessors para
garantizar el protocolo seqlock), strings/struct complejos, y el runner
de worklets consumidor (Phase 1.5).

## Uso desde un host nativo

```cpp
elur::cesm::Core core;
core.setCapabilityGate(myGate, ctx);          // host decide por requester
core.createRegion("anim.progress", 64, {.workletSafe = true}, "mod", &err);
// motor A (productor):  installElurSharedMemory(ctxA, core, "mod", &envA);
// motor B (worklet):    installElurSharedMemory(ctxB, core, "wk", &envB);
```

Android: `ElurBridge{,Hermes}.cesmSetEnabled(true)` +
`cesmCreateRegion(name, bytes, workletSafe)` / `cesmRelease(handle)`.
