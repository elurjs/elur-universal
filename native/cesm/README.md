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
  `ElurSharedMemory.attach(name)` → `{get,set,readAll,writeAll,version,dispose}` + proyección ampliada ADR-0113 (`cas`/`waitVersion`/`notify`/`buffer`/`writeBytes`/`readBytes`/`writeString`/`readString`/`writeStruct`/`readStruct`; `ringWait` en ring).
- Facade JS DOM-free en `src/native/sharedMemory.ts`:
  `attachSharedRegion` devuelve `null` si el host no ofrece CESM →
  el llamador usa el fallback serializado (regla §6.4.10).
- Contrato de módulo: `NativeModuleDef.sharedMemory` +
  `SHARED_MEMORY_CAPABILITY` (`NATIVE_ABI_VERSION` 7 — ring desde v6, proyección ampliada desde v7,
  plain desde v2).

## Canal de eventos continuos (aplicado en Android)

El host escribe slots (`cesmWrite`) y envía el envelope con marcador
`{"$cesm":region,"keys":[...]}`; `resolveSharedMarker` reconstruye el
mismo objeto de datos que el fallback JSON. Aplicado a scroll por nodo
(`{y,vh[,ty]}`) y `select` (`{start,end}`). Sin CESM → JSON idéntico
de siempre (fallback §6.4.10). Detalle en ADR-0055.

## Proyección ampliada (ADR-0113, NATIVE_ABI 7)

Sobre regiones `plain`, además de `get/set/readAll/writeAll/version`:

- `cas(i, expected, v)` → bool — CAS por bits del f64; la versión solo
  avanza si el intercambio sucede.
- `waitVersion(v, timeoutMs)` → versión — duerme el hilo llamante hasta
  que la versión cambie o venza el timeout (workers, no hilo principal).
- `notify()` → despierta waiters sin escribir.
- `buffer()` → `ArrayBuffer` zero-copy sobre la región — **sin seqlock**
  (el acceso byte a byte no es atómico; `version()` es la guarda).
- `writeBytes`/`readBytes(offset, …)` — rangos crudos seqlock-checked.
- `writeString`/`readString(offset, …)` — `[u32 len LE][utf8]`.
- `writeStruct`/`readStruct(offset, layout, …)` — layout declarativo
  `["f64","i32","u8","str"]`, little-endian secuencial.

Sobre `ring`: `ringWait(timeoutMs)` → bytes legibles al despertar
(0 = timeout) — el consumidor evita polling; el productor notifica en
cada `ringWrite`.

El runner de worklets consumidor ya existe — UIThreadRunner lee regiones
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
