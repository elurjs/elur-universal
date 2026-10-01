# ADR-0105 — CESM `mode:"ring"`: ring buffer byte-orientado SPSC

Estado: implementado — 2026-10-01. NATIVE_ABI_VERSION 5 → 6.

## Contexto

ADR-0096 difería `mode:"ring"` "hasta tener consumidor real": el CESM
(ADR-0055) solo tenía regiones `plain` (slots f64 — datos estructurados
pequeños, no bytes). La request de esta sesión pide cerrar el frente
completo; el modo ring ya tiene consumidor declarado — el codec binario
(ADR-0106) lo usa como transporte de payloads.

## Decisión

`mode:"ring"` convierte la región en un **circular buffer de bytes
SPSC** (un escritor, un lector — el acceso del decl lo fija):

- **Wire de control**: `head`/`tail` atómicos u64 en slots reservados
  de la región (índices 0 y 1); el payload vive en los bytes restantes.
  Capacidad útil = `byteLength − 16` (las dos cabeceras ocupan 8B c/u).
- **`write` es parcial y fail-on-full**: devuelve los bytes realmente
  escritos; `0` significa "sin espacio libre". **Nunca** se descartan
  bytes silenciosamente — la app decide drop/backpressure.
- **`read` consume** — avanza `head`; bytes leídos no se re-lee.
- Wraparound implementado por módulo sobre capacidad; un write que no
  cabe contiguo se parte en dos tramos (el contrato es de bytes FIFO,
  no de frames).
- Regiones `ring` **no** usan los slots f64 de `plain` — `read`/`write`
  de plano en una ring (o viceversa) es `kInvalidMode`.
- Acceso fijado por el decl (`access:"w"` = JS escribe, host lee…):
  `ringWrite` desde el lado no-escritor es `kAccessDenied`.

## Superficie

```
ElurCesm* → ringWrite(ring, bytes) → i32 written
            ringRead(ring, dst, max) → i32 read
            ringAvailable(ring) → u64   ringFree(ring) → u64
            ringCapacity(ring) → u64
```

- C++ core: `native/cesm/core/Ring.h` + `Region.h` (modo) + `Core`
  (validación `byteLength ≥ 32`, access gating, reset/dispose).
- Adapters: QuickJS-ng y Hermes proyectan los cinco métodos cuando
  `mode==Ring` (`QuickJsAdapter.cpp`, `HermesAdapter.cpp`).
- Android: JNI en `elurBridge{,Hermes}.cpp` + overrides en
  `ElurBridge{,Hermes}.kt`.
- JS facade: `attachSharedRing(name)` en `src/native/sharedMemory.ts`
  (null sin host — CESM nunca es el único camino, §6.4.10).

## Por qué ABI 6

El contrato de `sharedMemory.mode` admite un valor nuevo — un host ABI 5
rechaza `mode:"ring"` con `kInvalidMode`, uno ABI 6 lo implementa. El
handshake reporta `moduleAbi:6`; un paquete que declara ring contra un
host viejo falla en negotiate (fail-loud, no silencioso).

## Verificación

- `native/cesm/tests/test_ring.cpp` + `test_core.cpp` +
  `test_quickjs_adapter.cpp`: 24 tests — creación, FIFO, wraparound,
  fail-on-full, gating de acceso, reset, rechazo en plain.
- `tests/parity/shared-memory.js` (qjs): def acepta `mode:"'ring'"`,
  `attachSharedRing` sin host → null.
- `assembleDebug` verde — JNI cableado end-to-end.

## Diferidos

Sin consumidor de streaming binario real aún — la semántica quedó
fijada pero el perfil (tamaños, backpressure por frame, métricas) se
validará con el primer módulo que lo use (camera frames, audio).
