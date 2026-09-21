# ADR-0040 — Lane outbound embebido: barreras, overflow sin pérdida y acks acotados

## Estado

Aceptado — 2026-09-20.

## Contexto

El backend Android JS (`src/backends/android`) batchaba ops por frame
con coalescencia *latest-wins* para updates continuos. La auditoría
(§11, V04) encontró tres defectos de corrección:

- **Coalescencia sin barreras**: un `update-props` continuo podía
  fusionarse a través de ops estructurales intermedias (attach/delete
  sobre el mismo nodo), produciendo estado final inválido o updates
  sobre nodos ya destruidos.
- **Overflow con pérdida**: al superar `MAX_PENDING` se *descartaban*
  ops continuos — el estado final de una propiedad podía no llegar
  nunca al host (p.ej. posición final de un scroll-driven update).
- **Acks sin cota**: el contador de commits pendientes de acknowledge
  crecía sin límite si el host dejaba de responder — memoria y métricas
  engañosas.

## Decisión

### 1. Barreras estructurales/discretas

Las ops estructurales (`create-node`, `insert-child`, `remove-child`,
`move-child`, `delete-node`, `attach-event`, `detach-event`, nav) y las
discretas actúan como **barrera**: vacían el mapa de coalescencia —
ningún update continuo las atraviesa. Solo `update-props`/`update-style`
marcados `continuous` (clase de evento ABI v4, ADR-0034) son
coalescibles, por clave `(node, prop)`.

### 2. Overflow → flush temprano, nunca drop

Al llenar `MAX_PENDING` se hace `flush` inmediato del batch acumulado en
vez de descartar. El estado final siempre llega al host; lo que se
pierde es solo la *intermediación* (ya cubierta por latest-wins).
Política anterior (drop silencioso) queda descartada: perdía estado
observable.

### 3. Acks acotados con defer

Los commits pendientes de acknowledge tienen cota (`MAX_PENDING_ACKS`).
Al alcanzarla, el batching se **diffiere** (no se emiten nuevos frames)
hasta que llega un ack — backpressure real hacia el generador de ops.
Escape de seguridad: si el buffer deferido supera `MAX_PENDING`, se
emite igualmente (el host muerto no puede bloquear al runtime).

## Consecuencias

- Métricas nuevas: `flushes`, `deferredFlushes`, `droppedContinuous`
  (siempre 0 bajo la nueva política — se conserva para detectar
  regresiones).
- Tests: `tests/unit/test-embedded-host.test.ts` 11/11 — barreras,
  merge por `(node,prop)`, preservación de estructurales, flush
  temprano con estado final intacto, defer por ack-stall.
- Sin cambio de wire format: las ops ya codificaban su clase ABI v4;
  esto es política local del lane.
