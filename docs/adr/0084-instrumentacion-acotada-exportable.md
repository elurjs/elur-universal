# ADR-0084 — Instrumentación base: métricas acotadas, exportables, sin log por frame

Estado: aceptado — implementa R4.1 del plan de remediación
(`planes/PLAN-DE-TRABAJO-REMEDIACION.md`). No toca el wire ni el ABI:
es contrato de observabilidad (qué se mide, dónde vive, cómo sale).

## Contexto

La evidencia de R2/R4/R7 necesitaba tiempos atribuibles y los contadores
existían fragmentados: el host JS medía depth/acks/coalescing, el
reconciler medía nodos/effects, el renderer medía apply/medidas — pero
nada era exportable como sesión ni separaba **JS activo** de **espera en
colas**. El único canal era `[binary-perf]` por frame — logging por
frame, justo lo que R4.1 prohibe.

Requisito literal: buffer acotado, exportable al terminar, sin logging
por frame; surfaceEpoch/commitId/frame, engine, build hash; nodos
vivos/detached; ops pre/post coalesce + bytes + encode/decode/apply;
tiempo JS activo separado de espera en colas; medidas Yoga; profundidad
de colas JS→UI y UI→JS; heaps Java/JS/nativo/GPU/PSS.

## Decisión

Dos mitades, un canal. **Sin JNI nuevo**: `console.log` ya está mapeado
a logcat en ambos engines (QuickJS y Hermes) — un método `reportMetrics`
nativo duplicaría glue C++ para el mismo resultado.

### Lado JS — `EmbeddedHost.metrics()` extendido

`src/backends/android/index.ts`:

- `opsSent`/`bytesSent`/`encodeMs` — trabajo real post-coalesce; el
  carril `flushOps` codifica en C++ así que `bytesSent`/`encodeMs` se
  quedan en 0 ahí (honesto: JS no serializó nada).
- `jsActiveMs` — tiempo dentro de cbs de frame + flush (JS corriendo).
- `queueWaitMs` — primer `emit` del batch → `flush` (espera en cola JS).
- `ackLatencyAvgMs`/`ackSamples` — send→ack: cola main + apply host +
  dispatch UI→JS. `sentAt` es un mapa acotado (64) purgado por ack
  acumulativo.
- `events` — ring ≤64 de eventos de sesión (suspend/resume/overflow/
  close); el snapshot exporta la cola ≤16.
- `screen` — `opts.gauges` aporta contadores del reconciler vivo
  (nodos/lists/worklets/idMapEntries/effects agregados por pantalla vía
  `ScreenHost.screenMetrics()`); ausente → `{}`, no ceros inventados.

**Export**: `console.log("[metrics-js] " + JSON.stringify(metrics()))`
cada `METRICS_EVERY` (1024) commits y una vez al `close()`. Snapshot
puro — `metrics()` nunca loggea.

### Lado host — `ElurMetrics` (object)

`targets/android/.../ElurMetrics.kt`:

- Ring de 128 `CommitRec` (frame/ops/bytes/decodeApplyMs/queueWaitMs/
  remeasured/**applyEndMs**) + contadores de sesión.
- `queueWaitMs` = post JS→main → inicio de apply (cola JS→UI).
- `applyEndMs` (campo `at`) = `SystemClock.uptimeMillis()` al terminar
  el apply — CLOCK_MONOTONIC, el mismo dominio que FrameTimeline/
  framestats/`getevent`. Es el ancla commit→present en release: sin
  `ElurTrace` ni marker por frame, un commit se correlaciona con el
  primer frame presentado posterior a `at` en la traza Perfetto (R7.7).
- Yoga: `recordMeasureCall/Hit/Timeout` desde `measureNode`,
  `recordRemeasure(leaves)` en cada `requestLeafRemeasure` (dirtyLeaves
  post-apply, config change, bitmap async).
- `recordStale()` en los dos puntos de descarte por surfaceEpoch.
- Cola UI→JS: `JsThread` lleva `queueDepth`/`queueDepthMax` (wrappers
  de post/postStamped/postCoalesced/quit) — el dump los lee.
- Heaps: `Debug.MemoryInfo` — `summary.javaHeap`/`nativeHeap`/
  `graphics` (PSS por bucket) + `totalPss`. El heap JS no es consultable
  sin API de engine — se documenta la ausencia.
- Provenance: `engine` + `buildFp` (fingerprint del manifiesto) fijados
  por `MainActivity` al boot; `gen` = generación de sesión (`JsThread
  .beginSession` reinicia contadores — las métricas son por sesión).

**Export**: `onReport` sink cada `REPORT_EVERY` (600) commits (una
línea `summaryLine()`), y `MainActivity.onPause` emite
`dumpLogLines()` — el dump partido en chunks `"[metrics-host] k/n "`
(≤3600B c/u): el ring lleno supera el límite de ~4KB por entrada del
kernel logger y saldría truncado. Reensamblar concatenando los chunks
en orden. El dump completo sale en la frontera de lifecycle, no por
frame.

### Atribución de tiempo resultante

| Tramo | Campo | Lado |
| --- | --- | --- |
| emit→flush (cola JS, coalesce, defer por ack) | `queueWaitMs` | JS |
| cbs de frame + encode + envío | `jsActiveMs`, `encodeMs` | JS |
| post→apply start (cola main) | `queueWaitMs` (CommitRec) | host |
| decode+apply de Views | `decodeApplyMs` | host |
| send→ack (ciclo completo post-flush) | `ackLatencyAvgMs` | JS |

`[binary-perf]`/`[perf]` se quedan como diagnóstico por-batch (los
consume `run-device-ab.sh`) — R4.1 no los reemplaza, añade el canal
acotado que sí es usable en release sin ahogar logcat.

## Consecuencias

- Todo contador es `@Synchronized`/volatile seguro cross-thread
  (measure llega del hilo JS, commits de main, queueDepth del
  HandlerThread).
- `beginSession` reinicia muestra y ring — las cifras de una sesión
  zombie no contaminan la nueva.
- En JVM tests `Debug.*`/`Log` devuelven defaults — `ElurMetricsTest`
  cubre la forma del documento, no los valores del SO.
- `[metrics-js]` cabe en una línea de logcat (≤16 eventos + contadores);
  `[metrics-host]` va chunked (`k/n`) porque el ring lleno no cabe en
  una entrada — se verificó on-device que logcat truncaba el JSON.
- `handlersInvoked` (JS) cuenta invocaciones de handlers de app vía
  `dispatchEvent`; los `__elur_*` internos no cuentan.
- Coste: un `Date.now()` extra por emit-en-batch-vacío y por flush; un
  `System.nanoTime()` por post/apply. Nada por op.

## Alternativas descartadas

- **JNI `reportMetrics` dedicado**: exige glue en `elurQuickJS.cpp` y
  `elurHermes.cpp` para terminar en el mismo logcat que `console.log`
  ya alcanza. Si un día se quiere canal binario (archivo/tracer), el
  sink `onReport` ya es el punto único de cambio.
- **Bundle único de métricas JS+host**: correlacionar los dos relojes
  (JS `Date.now` vs `System.nanoTime`) dentro de un documento exige
  round-trips; dos líneas `[metrics-js]`/`[metrics-host]` en el mismo
  logcat ya permiten empalmar por `frame`/`gen`.
- **Ring ilimitado con flush a archivo**: la spec pide acotado — 128
  commits ≈ 2s a 60fps, suficiente para el tramo reciente; los totales
  de sesión son agregados, no lista.
