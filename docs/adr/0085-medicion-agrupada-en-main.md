# ADR-0085 — Medición agrupada en main: collect → drain → re-dirty + respuestas ligadas

Estado: aceptado — implementa R4.3 del plan de remediación, completa
la clave del cache de medidas (R4.2) y liga las respuestas de re-medida
a su request (R4.4). Cambia el contrato interno
`ElurRenderer`↔`elurYoga.cpp` (JNI local, no toca el wire ni el ABI
público — los métodos nuevos son callbacks del renderer ya inyectado
y el campo frame ya era un i32: su semántica negativa se especializa).

## Contexto

`measureNode` resolvía cada hoja de Yoga con un post a main + un
`CountDownLatch` (timeout 500ms, stale o 0 si expira). N hojas
sucias = N viajes ida-y-vuelta JS→main por pasada de layout — la
"cadena de latches por hoja" que R4.3 pide terminar. Yoga exige la
medida síncronamente dentro de `YGNodeCalculateLayout` (corre en el
hilo JS); `view.measure()` debe correr en main (Switch/SeekBar mutan
estado de Drawable — crash si se mide off-main).

El cache de medidas (U12) ya era por constraints + contenido +
fontScale, pero ignoraba la **densidad** — una densidad distinta con
resto de claves iguales devolvía la medida vieja (R4.2).

## Decisión

**Protocolo collect → drain → re-dirty** en `yogaLayoutIfDirty`:

1. `setMeasureDefer(true)` → pasada collect: `measureNode` con cache
   miss no postea a main — encola `(id, w, wMode, h, hMode)` en
   `pendingMeasures` y devuelve `lastMeasures[id] ?: 0` (mejor
   estimación disponible: las constraints de la pasada se propagan con
   tamaños cercanos a los reales, no con ceros).
2. `drainMeasureBatch()` → **una** tarea en main mide el lote entero
   (misma clave de cache que `measureNode`), un solo latch, y devuelve
   los ids resueltos.
3. C++ re-marca esos nodos `YGNodeMarkDirty` y corre otra pasada
   collect: las medidas ya resueltas son cache-hit; si las constraints
   de una hoja cambiaron (hermanos de tamaño distinto tras el batch),
   se encola otra vez — converge cuando una pasada no pide nada nuevo.

Cota: 3 rondas; residuales o fallo de drain (post no aceptado, await
agotado, excepción JNI) → pasada final con defer apagado — el latch por
hoja queda como fallback de correctitud, no como camino normal.
`setMeasureDefer(false)` purga `pendingMeasures` para que nada stale
sobreviva entre pasadas.

**Cache key** (R4.2): `w|wMode|h|hMode|texto|textSize|typeface|
fontScale|density` — la densidad entra al final; nunca igualdad por
longitud de string (ya era por contenido real).

**Respuestas ligadas al request** (R4.4): cada `requestLeafRemeasure`
sale con un `reqSeq` monotónico del renderer; `nativeMarkLeavesDirty`
lo propaga y `yogaFlushLayoutFrame(reqSeq)` emite el frame de layout
con id `-reqSeq`. Frames internos del host (resize de viewport, sin
request) usan seqs desde `1e6` para no colisionar. En apply, una
respuesta con `seq < últimoReqEmitido` quedó superada por una medida
más nueva — aplicarla pintaría un frame con geometría de contenido
obsoleto antes de que llegue la buena: se descarta como stale
(`isStaleLayoutResponse`, decisión pura testeada en JVM). La respuesta
más reciente siempre aplica; el orden FIFO del lane lo hace correcto
(la última respuesta calcula sobre el estado final).

## Consecuencias

- Una remesura de K hojas cuesta ~1 round-trip a main (2 si las
  constraints de la segunda pasada difieren), no K.
- El primer layout de un árbol nuevo (todo miss) sigue pagando una
  pasada collect "aproximada" — la emisión de ops sale de la pasada
  final, con medidas exactas.
- `measureTimeouts` ahora cubre también el drain del lote entero
  (timeout único, no por hoja).
- Una respuesta stale se descarta entera — con la medición agrupada
  cada respuesta lleva el set completo de rects, así que descartar la
  vieja es estrictamente correcto (nunca pierde información que la
  nueva no traiga).
- Sobre el device (charoite, feedstress): yoga calls 924, cacheHits
  592 (64%), timeouts 0, stale 0 — el path agrupado ejercitado de
  verdad vía `requestLeafRemeasure`; tras R4.4 el smoke sostenido
  reporta 58833 calls / 32585 hits / 0 timeouts / 0 stale en 64893
  commits.

## Alternativas descartadas

- **Mover el layout completo a main**: rompe el orden del buffer —
  las ops de layout deben salir intercaladas en el mismo commit que
  las creó; y main nunca debe bloquearse esperando trabajo del hilo JS.
- **Pre-medir hojas sucias al aplicar el commit** (antes del layout):
  las constraints las decide Yoga durante la pasada — medir antes es
  adivinar constraints y medir dos veces de todos modos.
- **Sentinela `-1` en `measureNode` como marcador de defer**: mezcla
  señal de control con un Long que empaqueta dos ints — un puntero
  de ids explícito (`drainMeasureBatch` → `int[]`) es más legible y el
  conteo sirve para decidir convergencia sin estado extra en C++.
