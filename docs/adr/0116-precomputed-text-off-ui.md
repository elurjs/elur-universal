# ADR-0116 — Medida de texto off-UI con PrecomputedTextCompat

Estado: implementado — 2026-10-02.

## Contexto

Cada hoja de texto en un `YGNodeCalculateLayout` hacía un round-trip
bloqueante: el hilo JS posteaba a main y esperaba con latch (500ms de
timeout) a que `view.measure()` resolviera. Con listas largas es una
cadena de latches por hoja (ya mitigada parcialmente por la pasada
collect/defer de ADR-0085, que sigue bloqueando main para medir).
La decisión de stack §6 pedía `PrecomputedText` fuera del hilo UI.

## Decisión

`measureNode` gana un path directo para hojas `TextView`/`Button`
(no `EditText`): `tryMeasureTextOffUi` corre en el hilo JS con
`PrecomputedTextCompat.create(text, TextViewCompat.getTextMetricsParams(view))`
y `StaticLayout.Builder` para el wrap bajo la spec de ancho.

- API 29+: se pasa el `PrecomputedText` de plataforma
  (`precomputed.precomputedText`) — StaticLayout reusa el shaping ya
  hecho. Se debe replicar `textDirection` además de paint/breakStrategy/
  hyphenation: con un PrecomputedText el builder exige params idénticos
  o lanza.
- Replica la matemática de `TextView.onMeasure`: compound padding fuera
  de la spec, desired = max `getLineMax`, `minWidth`/`minHeight` como
  suelo, `resolveMeasureSize` (puro, JVM-testeable) para los modos
  YGMeasureMode.
- Comparte `measureCache`/`lastMeasures` con el path de latch — mismo
  contrato de invalidación por contenido.
- Cualquier fallo → `runCatching` → null → el latch original sigue
  siendo el fallback (EditText, imágenes, Switch/SeekBar nunca salen
  del latch: mutan estado de drawables).
- Observabilidad: `ElurMetrics.yogaMeasureOffUi` (`offui=` en
  summaryLine, `offUi` en el dump JSON); primer fallo loggeado una vez.

## Verificación

- 4 tests JVM del resolver puro (`ElurTextMeasureTest`).
- On-device emulator-5554, feedstress 600 ítems:
  `yoga calls=39, offUi=34, timeouts=0` — 87% de medidas sin latch,
  cero regresión (los 5 restantes son hojas no-texto).

## Consecuencias

No toca el wire ni el IR — detalle interno del host Android.
El latch path permanece como red de seguridad y para hojas
no-texto.
