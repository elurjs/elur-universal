# Diagnóstico de rendimiento — feed-stress interactivo

- **Fecha**: 2026-09-12
- **Origen**: sesión interactiva real (ver
  `2026-09-12-feed-stress-interactivo.md`) — feed virtualizado 1600 items,
  imágenes remotas, LIVE updates, springs, nav, swipe-back.
- **Entorno de medición**: emulador `sdk_gphone64_x86_64` (API 35) y
  dispositivo físico Xiaomi `charoite` (API 36, arm64, MediaTek,
  display 60Hz), build debug, QuickJS-ng.

## Confirmación en físico (API 36)

Misma app, sesión interactiva completa: **jank 8.0%** (vs 17.7%
emulador), p50=15ms, p90=44ms, p99=81ms, 0 vsyncs perdidos, PSS 154MB
(native heap solo 27MB). Distribución bimodal: base holgada pero picos
altos (GC de ART bajo presión + decode de imágenes). El overlay marca
15–27fps en feed bajo churn continuo — consistente con P5 (hilo JS no
llega al presupuesto). Conclusión: los cuellos son reales, no artefacto
del emulador — pero el jank total es menor en hardware real.

Hallazgos adicionales del físico:

- **API 36 ignora `onBackPressed`** — el back salía de la app en vez de
  popear. Fix aplicado: `OnBackInvokedCallback` registrado solo cuando
  `navDepth > 1` (derivado de ops `nav-*` en `ElurRenderer`).
- **Warm start = pantalla blanca** (abierto): `singleTop` + proceso
  vivo → `onNewIntent` sin `onCreate` → no re-init del bridge.
- **Clicks flaky bajo churn**: taps sobre botones con relayout por
  frame se cancelan DOWN→UP.

## Bug de render: densidad horneada tarde (RESUELTO)

Síntoma reportado en uso real (físico y emulador): en el primer render
las filas salían "achicadas" (height corto); al scrollear aparecía
espacio en blanco; al volver, las filas "se redimensionaban" a su
tamaño correcto.

Causa raíz: `yogaSetStyle` (elurYoga.cpp) multiplica cada estilo
numérico por `g_density` **en el momento de aplicar** y el valor queda
horneado en el nodo Yoga — nunca se re-escala. `g_density` arranca en
1 hasta que Kotlin reporta el viewport (`container.post` +
`onLayoutChange` → `JsThread.post`), que aterriza en el hilo JS
**después** de `nativeInit` (eval del bundle + primer flush de
`update-style`). Resultado: todos los estilos del primer render a ×1
(72px en vez de 189px en density 2.625). Solo las filas re-montadas
tras el scroll recibían `update-style` con la densidad ya correcta →
el "redimensionado" visible.

Fix (MainActivity.onCreate): `jsBridge.setViewport(displayMetrics)` se
llama **antes** de `init` — ambos postean al mismo `JsThread` en FIFO,
así `nativeSetViewport` corre antes que `nativeInit` y la densidad es
correcta desde el primer estilo aplicado. w/h quedan aproximados por
displayMetrics hasta el primer layout real del container (que ya
re-reportaba vía `reportViewport`).

Limitación conocida: si la densidad cambiara en runtime (mover la app
entre displays), los estilos horneados no se re-escalan — haría falta
re-aplicar estilos por nodo al cambiar `g_density`. Caso raro; queda
documentado.

El hueco en blanco al hacer fling rápido es tema aparte (P5): la
ventana virtualizada depende del hilo JS; bajo saturación llega tarde.
BUFFER=12 filas de overscan absorbe scroll moderado pero no un fling
de >1000dp con el hilo ocupado.

## Síntoma

- gfxinfo: jank **17.7%**, p50=16ms, p90=20ms, p99=31ms, 4 vsyncs.
- Overlay de la app: **26–39 fps** bajo LIVE+churn continuo.
- Interacción percibida: taps con latencia, filas de la ventana
  virtualizada llegando tarde durante scroll (antes del coalescing).
- La suite headless medía 12% jank y worklet a 60fps → la app real
  rinde peor que la suite: imágenes decodificando + scroll real +
  churn simultáneos.

## Diagnóstico estructural

Path por update reactivo:

```text
signal write → reconcile (diff) → emit DisplayOps → encode C++
→ JNI → post a main → apply a Views → Yoga re-layout (hilo JS)
→ emit layout-ops → JNI → main aplica setFrame por nodo
```

El puente se cruza **≥2 veces por update** y **≥1 por frame**
(`__elur_frame` → reconcile → ops de vuelta). Cuando el hilo JS no
cabe en el presupuesto de 16ms, los batches llegan tarde a main.

### Cuellos identificados (por impacto esperado)

**P1 — Re-medida síncrona hoja por hoja.** `measureNode` bloquea el
hilo JS con latch esperando a main (necesario: `view.measure` off-main
corrompe Drawables — crash Switch observado). Un batch con N hojas
sucias = N round-trips bloqueantes JS→main→JS por frame.
*Fix propuesto*: acumular ids durante el apply y resolver todas las
medidas en **una** llamada que devuelve array de resultados.

**P2 — Animación vía layout.** Los springs animan `width` → ensucian
Yoga cada frame → relayout + re-emisión de rects + apply por nodo.
*Fix propuesto*: usar `scaleX`/`translationX` (no ensucian Yoga) en la
app; a largo plazo `animate` debería auto-promover propiedades
transform/opacity al UI thread (modelo Fabric).

**P3 — Re-medida redundante de texto.** Todo `setText` marca dirty la
hoja aunque el tamaño no cambie (`"♥ 166"` → `"♥ 167"`).
*Fix propuesto*: skip si la medida intrínseca no cambió; a futuro,
medida de texto en C++ con métricas de fuente precargadas.

**P4 — Ventana virtualizada depende del hilo JS.** El scroll nativo va
a 60fps, pero montar la ventana espera al hilo JS; si está ocupado con
LIVE, las filas llegan tarde (observado: ~130 items de retraso antes
del coalescing). Mitigado con `postCoalesced`; residual: el re-mount
sigue compitiendo con churn por el mismo hilo.
*Fix propuesto*: time-slicing/presupuesto por frame en el reconciler,
o prefetch de ventana (montar N filas extra fuera del viewport).

**P5 — Throughput del hilo JS.** Bajo LIVE: ~26–39fps ⇒ el trabajo JS
por frame (reconcile + encode + effects) cuesta ~25–38ms. No
perfilarado todavía — falta descomponer (¿reconcile, encode, cantidad
de effects, GC de QuickJS?).

**P6 — Latencia de input.** press → JNI → JS → reconcile push → ops →
main: ~26–35ms medidos en nav-storm + mount del detalle. Perceptible
pero aceptable; mejora con P1/P5.

## Contexto vs PoC

La PoC corría JS en el hilo UI, síncrono, sin marshaling ni Yoga
separado — inherentemente más rápida por update. El runtime universal
pagó ese coste a propósito (ADR-0026: aislar UI de pausas JS). La
conclusión correcta no es "volver al hilo UI" sino:

- Lo continuo (animación, scroll-driven) debe ir por **worklets**
  (ADR-0025, MainThreadRunner corre en main — ya medido a 60fps).
- El path de signals queda para updates discretos — pero debe
  optimizarse (P1–P4) para no penalizar la interacción normal.

## Plan de acción propuesto

1. **Re-medida batcheada** (P1): una llamada por batch. Riesgo bajo.
2. **Instrumentar el hilo JS** (P5): timer alrededor de reconcile /
   encode / apply-bridge por frame bajo LIVE; log agregado (no por
   frame). Decidir con datos.
3. **Springs a transform** (P2): cambiar las barras del stress a
   `scaleX`; documentar patrón en ADR-0024/docs de estilos.
4. **Skip re-medida en texto** (P3) si el contenido mide igual.
5. **Prefetch de ventana** (P4): montar ±10 filas fuera del viewport.
6. **Re-medir en dispositivo físico release** tras P1–P3: gfxinfo +
   overlay fps + meminfo, misma secuencia de gestos.

## Qué NO hacer (descartado)

- Volver a JS en hilo UI (reintroduce pausas JS en render; ADR-0026).
- `setSystemGestureExclusionRects` full-height (cuota 200dp; ya
  documentado en benchmark interactivo y comentario de ElurShellView).
- Optimizar sin medición previa en físico — el emulador x86_64 exagera
  (AGENTS: medición = cifra + fecha + entorno).
