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
