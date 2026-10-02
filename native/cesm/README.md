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

## Qué implementa

- Regiones `plain` latest-value: `{ seq u64, slots f64[N] }` con
  seqlock — lectura libre de locks con retry, escritura serializada
  por mutex de región, lotes atómicos (`readAll`/`writeAll` ven el lote
  completo o el anterior, nunca mezcla).
- Regiones `ring` (ADR-0105): byte ring **SPSC** — `ringWrite` parcial
  fail-on-full (0 = sin espacio, nunca drop silencioso), `ringRead`
  FIFO con wraparound, `ringAvailable`/`ringFree`/`ringCapacity`.
  Facade JS: `attachSharedRing(name)`. Aloja streams y el codec
  binario `elur.binary-codec` (ADR-0106); el ctl `cesm.create` las crea
  bajo demanda sin declararlas en el manifest.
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
  `SHARED_MEMORY_CAPABILITY` (`NATIVE_ABI_VERSION` 6 — ring desde v6,
  plain desde v2).

## Canal de eventos continuos (aplicado en Android)

El host escribe slots (`cesmWrite`) y envía el envelope con marcador
`{"$cesm":region,"keys":[...]}`; `resolveSharedMarker` reconstruye el
mismo objeto de datos que el fallback JSON. Aplicado a scroll por nodo
(`{y,vh[,ty]}`) y `select` (`{start,end}`). Sin CESM → JSON idéntico
de siempre (fallback §6.4.10). Detalle en ADR-0055.

## Diferido explícitamente

`waitForSignal`/`notify`/CAS expuestos, proyección `ArrayBuffer` cruda
(hoy los slots van por accessors para garantizar el protocolo seqlock;
los rings van por ops dedicadas), strings/struct complejos. El runner
de worklets consumidor ya existe — UIThreadRunner lee regiones
workletSafe desde el hilo UI (ADR-0087 §cesm, `worklet(…, {cesm})`);
el **perfil de streaming** del ring (tamaños, backpressure por frame)
se valida con el primer módulo consumidor.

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
