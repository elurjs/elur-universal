# ADR-0064 — Punto único de admisión de commits: cota dura, fallo explícito y fusión de list-update

**Estado**: aceptado · **Fecha**: 2025-09-23 · **Cierra**: U09

## Contexto

El lane outbound del host embebido (`src/backends/android/index.ts`)
tenía dos puntos de admisión de commits:

1. `flush()` — invocado por la frontera de frame (`__elur_frame`), por
   el pull nativo (`__elurFlush`), por `resume()` y por la liberación de
   acks (`__elur_commit_ack`).
2. **Un escape de overflow dentro de `emit()`**: al alcanzar 8192 ops
   pendientes llamaba a `flush()` incondicionalmente.

Ese escape era una puerta trasera sobre el backpressure V04: con
`MAX_IN_FLIGHT` commits sin confirmar, el frame callback difería el
flush — pero un productor que seguía emitiendo cruzaba 8192 y publicaba
de todos modos. El consumidor detenido recibía commits pese al stall, el
lote estructural se partía a mitad por un número mágico y `pendingAcks`
dejaba de acotar el runnable queue del host.

## Decisión

- **`flush()` es el único punto de admisión.** Frame callback, pull
  nativo, `resume()` y liberación de ack convergen en él. `emit()` solo
  encola/coalesce y programa el frame — jamás publica por tamaño.
- **El stall de acks vive dentro de `flush()`**: con
  `frame - lastAcked >= MAX_IN_FLIGHT` (y acks demostrados) se difiere
  sin perder el trabajo pendiente; el siguiente ack reintenta por el
  mismo camino. Un host sin acks nunca difiere.
- **Cota dura `HARD_PENDING = 65536`**: un productor que excede la cota
  con el consumidor detenido falla explícito — `overflowFailed++`,
  cola vaciada y sesión a `closing` (trabajo posterior contado en
  `droppedAfterClose`). Ni cola ilimitada, ni descarte silencioso de
  estado final, ni lotes publicados a medias.
- **`list-update` se vuelve coalescible por `(id, key)`** dentro de un
  frame: `fields` fusiona latest-wins por campo; `removed` es unión
  menos los campos re-añadidos por el patch más reciente. Como toda op
  coalescible, no se fusiona a través de una barrera estructural.

## Alternativas descartadas

- **Mantener el escape de overflow**: era el deadlock-breaker original
  cuando el stall podía ser permanente; el precio era publicar lotes
  estructurales a mitad y violar `MAX_IN_FLIGHT`. La cota dura resuelve
  el mismo agujero sin romper la invariante de admisión única.
- **Cola ilimitada con stall puro**: convierte un consumidor muerto en
  crecimiento de heap sin cota — el OOM vuelve a ser el freno real, sin
  diagnóstico.
- **Descartar continuas al llegar a la cota** (drop-newest/drop-oldest):
  las `update-*` son estado final, no muestras — descartarlas diverge
  modelo↔adapter. El fallo explícito es más barato que la divergencia
  silenciosa.

## Consecuencias

- `overflowFailed` se expone en `metrics()`; `deferredByAck` cuenta
  también las defericiones de `resume()`/ack-release (todos pasan por el
  mismo guard).
- El test de overflow anterior (commit anticipado a 8192) queda
  reemplazado por la semántica de admisión única; el módulo
  `elurBackendAndroid` se añade a los bundles de paridad para cubrir el
  lane bajo QuickJS-ng y Hermes.
- Sin cambio de wire ni de ABI: la fusión de `list-update` ocurre antes
  del encode — el host recibe el mismo vocabulario de ops.
