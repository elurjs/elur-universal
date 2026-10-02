# ADR-0113 — CESM: proyección ampliada (CAS, wait/notify, bytes crudos, strings, structs)

Estado: implementado — 2026-10-02. `NATIVE_ABI_VERSION` 6 → 7.

## Contexto

La proyección CESM era slots f64 + ring de bytes; `native/cesm/README.md`
listaba como diferidos: CAS expuesto, `waitForSignal`/`notify`, proyección
`ArrayBuffer` cruda y strings/structs (`docs/PENDIENTES.md` §4.1). Sin
ellas, un consumidor que quiera publish-subscribe real o payloads
estructurados debe volver al canal JSON — exactamente lo que CESM existe
para evitar.

## Decisión

Toda la superficie nueva vive bajo el **mismo seqlock** que los slots:
una operación = una transacción (seq impar → datos → seq par), el lector
nunca ve medio string ni medio struct.

### Core (`Bytes.h` nuevo, `Slots.h`, `Ring.h`, `Region.h`)

- `Region` gana `cvMutex_` + `cv_` (condition_variable). Los writers
  (`slots::write`/`writeAll`/`cas`, `bytes::*`, `ring::write`) llaman
  `notify_all` tras publicar — los waiters duermen, nunca spin.
- `slots::cas(i, expected, v)` → bool: comparación por **bits** del f64
  (distingue payloads NaN). La versión solo avanza si el intercambio
  sucede — un CAS fallido no es una escritura.
- `slots::waitVersion(v, timeoutMs)` → versión actual (== v = timeout).
  `slots::notify()` despierta sin tocar seq (wakeups espurios → el
  llamador reevalúa).
- `ring::waitData(timeoutMs)` → bytes legibles al despertar (0 = timeout).
- `bytes::write/read(offset, n)` — rangos crudos seqlock-checked.
- `bytes::writeString/readString` — `[u32 len LE][utf8]` en offset.
- `bytes::packStruct/unpackStruct` + `writeStruct/readStruct` — layout
  declarativo `["f64","i32","u8","str"]`, little-endian secuencial.

### Proyección JS (idéntica en QuickJS y Hermes)

Región `plain`: `cas(i,exp,v)`, `waitVersion(v,ms)`, `notify()`,
`buffer()` (ArrayBuffer zero-copy sobre `data()` — **sin seqlock**,
`version()` es la guarda), `writeBytes`/`readBytes`,
`writeString`/`readString`, `writeStruct`/`readStruct`.
Región `ring`: `ringWait(ms)` añadido a las ops existentes.
Los métodos plain **no** se exponen sobre ring (la versión seq no avanza
con writes de stream; `cas`/`get`/`set` serían semántica de slots sobre
bytes — fail-loud por ausencia, no comportamiento corrupto).

En QuickJS, `buffer()` usa `JS_NewArrayBuffer` con
`JSReallocArrayBufferDataFunc` (API nueva de qjs-ng 0.16): `size=0` =
liberar el shared_ptr de proyección; resize rechazado (memoria no
gestionada por el motor). En Hermes, `jsi::ArrayBuffer` sobre un
`jsi::MutableBuffer` que retiene el `shared_ptr<Region>`.

### Facade (`src/native/sharedMemory.ts`)

`SharedRegion`/`SharedRing` ganan los métodos como opcionales (`cas?`,
`buffer?`, …) — un host que no los instale devuelve proyecciones sin
ellos y el llamador lo detecta por `typeof` (misma regla de presencia
que `ringWrite`).

## Consecuencias

- `NATIVE_ABI_VERSION` 7: la proyección JS del host es parte del ABI
  observado por los módulos. Los 3 manifests regenerados (`plugin gen`).
- `waitVersion`/`ringWait` bloquean el hilo llamante — para workers y
  consumidores dedicados, no para el hilo principal de la app.
- `buffer()` es la única superficie que rompe el seqlock por
  construcción — documentado en firma y en el ADR; es la herramienta
  para payloads grandes contiguos (la escritura sigue siendo del mismo
  proceso: la región es un `std::vector` compartido).

## Verificación

- 35/35 tests host CESM (10 nuevos en `test_sync.cpp` + 1 JS-side
  `qjs_sync_projection_from_js`): CAS match/fail + versión intacta en
  fallo, waiter despierto por write y por notify explícito, timeout,
  `ringWait` con productor, roundtrip bytes/string/struct, y estrés
  seqlock struct 100k iteraciones sin lectura rasgada.
- Compile-check Hermes (JSI) OK; `assembleDebug` OK.
- `bun run typecheck` OK.
