# ADR-0028 — Commit por frame en el host embebido (batching real)

Estado: aceptado — 2026-09-20

## Contexto

`createEmbeddedHost` (src/backends/android) flusheaba las DisplayOps por
microtask: cada ráfaga síncrona de emits producía UN flush, pero las ops
generadas por trabajo asíncrono encadenado (render de ruta, effects que
emiten tras un await) viajaban en flushes independientes sin relación con
el vsync. Consecuencias medibles (F02 de la auditoría): varios commits por
frame o commits a mitad de frame, más round-trips JS↔nativo de los
necesarios, y el render podía quedar aplicado parcialmente visible.

El bridge nativo ya exponía la primitiva correcta y estaba infrautilizada:
`ElurBridge.requestFrame()` postea un callback one-shot de Choreographer
que llega como `__elur_frame` — pensado para el WorkletRunner
(ADR-0025), pero nada lo usaba como frontera de commit del Display List.

## Decisión

1. `emit()` acumula en `pending` y, si no hay commit ya programado, pide
   UN frame vía `ElurBridge.requestFrame()`. No flushea por sí mismo.
2. `dispatchEvent("__elur_frame")` es la frontera de commit: ejecuta los
   callbacks de frame (los worklet ticks emiten sus ops ANTES del commit,
   viajando en el mismo flush) y después `flush()` — una sola llamada
   nativa por frame con todas las ops en orden de emisión.
3. Fallback: si el bridge no expone `requestFrame` (runtime viejo, host
   de test), `emit` cae al flush por microtask — el contrato de orden se
   mantiene, solo se pierde la alineación con vsync.
4. `__elurFlush` (pull nativo) sigue commiteando lo pendiente bajo
   demanda; no se elimina.
5. Sin coalescing de contenido: las ops viajan FIFO completas. El
   latest-wins por nodo+tipo para streams continuos es R2.4 y requiere
   barreras estructurales — no se implementa aquí.

## Alternativas descartadas

- **Flush por microtask + dedupe de ops**: reduce llamadas pero sigue sin
  alinear con vsync y exige el coalescer con barreras (R2.1) para no
  alterar semántica. Batch temporal primero; coalescing después.
- **`requestAnimationFrame` simulado en JS con timers**: QuickJS no tiene
  `setTimeout` — el frame source debe venir del host; inventarlo en JS
  reintroduce el problema que se está corrigiendo.
- **Serialización de emits** (cola con drain asíncrono): no aporta
  alineación de frame; el problema no es orden sino momento de commit.

## Consecuencias

- Las ops de un frame completo (app + worklet ticks) viajan en un solo
  `flushOps`/`flushBinary`/`flush` — el triple de rutas de envío comparte
  la misma disciplina de commit.
- Una op emitida fuera de frame puede esperar hasta el siguiente vsync
  (~16 ms). Es el comportamiento buscado; los eventos discretos que
  requieran menor latencia son materia de R2.4 (prioridades de cola).
- El lado nativo no cambia: mismo `requestFrame`/`__elur_frame`/`flush*`.
  Sin bump de `NATIVE_ABI_VERSION` ni `DL_ABI_VERSION` (el wire es
  idéntico; cambia CUÁNDO se envía, no QUÉ se envía).
- Tests: `test-embedded-host.test.ts` (no flush por microtask, un flush
  ordenado por frame, `__elurFlush` funcional).

## Validación en dispositivo (2026-09-29)

Entorno: Redmi Note 15 Pro (`orzhofv4eu657h4l`, arm64), engine Hermes
HBC 99, feedstress 600 items con pump LIVE activo, panel a 120 Hz
(vsync 120.00). Fuente: ring `recentCommits` de `ElurMetrics` (dump en
onPause) + `[metrics-js]` del host embebido.

- **Un commit por frontera de frame**: 128 commits recientes con `f`
  (secuencia de commit JS) contiguos y únicos — ningún frame JS se
  aplica dos veces ni se parte. Intervalo mediano entre applies 10 ms
  (~85 commits/s): la cadencia real queda bajo el vsync porque la
  cadena request→registro→callback→dispatch JS pierde vsyncs bajo
  carga; nunca la supera de forma sostenida.
- **Todas las ops del frame en una llamada**: ops/commit medio 2.1,
  máx 6 — el tick del pump (barW + likes + fps/updates) viaja entero
  en un solo `flushOps`.
- **Queue bounded**: `jsq` depth 0 (máx 11), `pendingAcks` 2,
  `deferredByAck` 0, `stale` 0. Ack latency media 10.8 ms ≈ un ciclo
  de commit — el ack acompaña el ritmo, no lo limita.
- **Latencias**: `queueWait` host mediana 7.0 ms (emit→apply ≈ un
  frame, el coste esperado del batching), decode+apply mediana
  0.19 ms (p90 0.77).

**Bug encontrado y corregido en la medición**: el listener
`onGlobalLayout` de `ElurListView` reportaba `{y,vh}` a JS en *cada*
relayout (cualquier update-style/text lo dispara), generando ~76
dispatch `scroll`→JS/s espurios y un commit extra ~1 ms tras cada
commit de frame vía el pull `__elurFlush` — 48% de los commits eran
pares <2 ms, ~143 commits/s > vsync. Con dedup por valor: 4/127
residuales (eventos reales atrapados por el pull — la excepción
documentada del punto 4), `scrollEv` de ~76/s a 2 totales por sesión,
`handlersInvoked` de ~76/s a 2 totales.
