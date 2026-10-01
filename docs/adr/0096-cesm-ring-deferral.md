# ADR-0096 — CESM `mode: "ring"`: deferral con semántica fijada

Estado: **superado por ADR-0105** — implementado (NATIVE_ABI 6). La
semántica fijada aquí se mantuvo: byte ring SPSC, fail-on-full sin
drops silenciosos, gating por acceso del decl. 2026-09-30 (rev. 2026-10)

## Contexto

`SharedRegionDecl.mode` declara `"'plain'"` (f64 slots, seqlock — §16.1,
implementado en `native/cesm/`) y `"'ring'"` — reservado por el spec para
buffers de bytes arbitrarios (blobs binarios grandes: audio, imágenes,
payloads que no caben en slots f64). El core C++ reconoce
`RegionMode::Ring` en el enum pero `Core::createRegion` lo rechaza con
`InvalidArgument`. La pregunta abierta era si implementarlo o cerrar la
decisión.

## Decisión

**Diferido — `mode: "ring"` sigue declarado y rechazado fail-loud**, en
las tres capas:

- `defineNativeModule` rechaza `mode: "'ring'"` en validación (ADR-0092).
- `native/cesm` rechaza `RegionMode::Ring` en `createRegion`.
- `elur plugin check` lo reporta como región no soportada.

No es un silencio: la semántica futura queda fijada — *ring* será un
buffer circular de **bytes** (no slots f64) con producer/consumer
lock-free, para resultados binarios que hoy viajan como `{uri}` o
handle de host object. Se implementará cuando exista un consumidor real
del framework (ningún módulo actual produce blobs por CESM — los
binarios grandes van por referencia URI, §4.1).

## Consecuencias

- Sin deuda técnica oculta: el campo existe en el DSL, valida, y falla
  ruidoso — quien lo declare recibe el error en build, no un canal
  medio implementado.
- Implementarlo exigirá: layout ring en `native/cesm` + adapters JNI +
  lectura/escucha JS-side + tests de paridad — y bump menor de ABI (la
  decl ya está en v5; el comportamiento sería aditivo).
- Descartado: implementarlo ahora "por completitud" — semántica de
  blob circular sin consumidor real es diseño a ciegas (¿tamaño fijo?
  ¿backpressure? ¿múltiples consumers? — cada respuesta la decide el
  uso real).
- Descartado: eliminar el campo del DSL — borrarlo rompe el contrato
  hacia afuera (plugin.json lo documenta) para ahorrar una línea de
  validación.
