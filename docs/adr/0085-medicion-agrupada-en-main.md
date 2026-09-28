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
request) usan seqs desde `1e6` para no colisionar.

**Guard monotónico de aplicación** (corrección de la primera versión):
`emitLayout` emite *deltas* por nodo — un rect solo viaja cuando su
valor cambió respecto a `lastEmitted`, que ya se actualizó al emitir.
Descartar una respuesta "superada" por un request más nuevo perdía
geometría que NINGÚN frame posterior re-emite (bug observado on-device:
botones con `width=0` permanente tras requests concurrentes). Como las
respuestas aplican en el mismo orden FIFO en que se emiten (JS thread →
main), el descarte correcto es solo el de replay/fuera-de-orden:
`seq <= lastAppliedSeq` → stale (`isStaleLayoutResponse`, decisión pura
testeada en JVM). La protección contra geometría de otra generación la
da `dropFrame` (gen mismatch), no el seq.

**Hijos absorbidos por Button**: un `<text>` dentro de `<button>` no
monta vista — es el label nativo. El renderer mantiene
`absorbedByButton` (espejo de `g_absorbedByButton` en C++): update-text
del hijo se reenvía al `Button.text` del padre; la re-medida redirige
el dirty hijo→padre en `yogaMarkLeafDirty` (C++) y la limpieza del
mapeo ocurre en remove-child (des-absorber limpia label y re-mide) y
en delete-node (purge en ambas direcciones). Sin el reenvío el label
nativo quedaba con el texto del primer insert para siempre.

**`pendingZero` — auto-curación de rects degenerados**: una respuesta
puede no emitir nada (drain con timeout bajo contención de main →
`layoutOps == 0` → ni siquiera se construye el frame) y el mount emite
rects a 0 porque las vistas no existen aún cuando Yoga mide en el hilo
JS. Como el rect degenerado solo viaja una vez (delta-emit), el
renderer retiene el id en `pendingZero` y lo re-verifica tras cada
apply contra los bounds REALES de la vista — no contra los ops del
frame, que pueden no volver a mencionarlo. TextView con texto no vacío
y bounds aún en 0 consume un reintento (máx 4) que viaja en el mismo
`requestLeafRemeasure` que dirtyLeaves. Verificado on-device: el mount
con vistas ausentes + respuesta perdida convergía a `248×135` en
<2s en 4/4 cold-starts (antes: `0×135` permanente).

## Consecuencias

- Una remesura de K hojas cuesta ~1 round-trip a main (2 si las
  constraints de la segunda pasada difieren), no K.
- El primer layout de un árbol nuevo (todo miss) sigue pagando una
  pasada collect "aproximada" — la emisión de ops sale de la pasada
  final, con medidas exactas.
- `measureTimeouts` ahora cubre también el drain del lote entero
  (timeout único, no por hoja).
- Las respuestas se aplican siempre en orden de seq (delta acumulativo);
  el único descarte real es replay/out-of-order (imposible en FIFO pero
  barato de defender) o cross-generación (`dropFrame`).
- Sobre el device (orzhofv4eu657h4l, feedstress): tras la corrección del
  guard los botones top del demo pasaron de `0×135` a `248×135`px
  (label absorbido + re-medida aplicada); cadena touch completa
  verificada: `touch → click→js → handler → router.push → nav`.
  TouchDelegate compuesto compartido por renderer y lista nativa:
  tap 8px bajo el view de un VER (40dp) disparó `press` correcto.
- Sobre charoite (feedstress): yoga calls 924, cacheHits 592 (64%),
  timeouts 0, stale 0 — el path agrupado ejercitado de verdad vía
  `requestLeafRemeasure`; tras R4.4 el smoke sostenido reporta
  58833 calls / 32585 hits / 0 timeouts / 0 stale en 64893 commits.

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
