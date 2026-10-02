# ADR-0112 — Métricas nativas reales: conteo de nodos Yoga + heap JS

Estado: implementado — 2026-10-02.

## Contexto

`docs/PENDIENTES.md` §4 dejaba dos ausencias aceptadas pero reales:

1. **`getYogaCount`**: `ElurRenderer.kt` documentaba explícitamente que
   `views.size` **no** es el conteo de nodos Yoga — cuenta Views Android
   (con reciclaje de listas y platform-views), mientras el árbol real es
   `g_nodes` en `elurYoga.cpp`, propiedad del JsThread. Leer el mapa en
   C++ desde main sería un data race; la alternativa era un post
   generation-guarded, diferido "hasta tener consumidor".
2. **Heap JS**: el dump de `ElurMetrics` reportaba java/native/graphics/
   PSS pero no el heap del engine — QuickJS y Hermes sí tienen API
   (`JS_ComputeMemoryUsage`, `instrumentation().getHeapInfo`); simplemente
   no estaba cableada.

## Decisión

Ambas lecturas son **JsThread-confined** y siguen el mismo patrón:

- JNI `nativeYogaNodeCount()` / `nativeJsHeapBytes()` en los dos bridges
  (QuickJS y Hermes comparten `elur::yogaNodeCount()` → `g_nodes.size()`;
  el heap diverge por engine: `JS_ComputeMemoryUsage(rt).memory_used_size`
  vs `getHeapInfo(false)["hermes_allocatedBytes"]` con fallback
  `hermes_heapSize`; `-1` = runtime muerto / engine sin soporte).
- `JsBridge.yogaNodeCount(cb)` / `jsHeapBytes(cb)` postean con
  `JsThread.postStamped` — una respuesta de una generación muerta se
  descarta, nunca reporta al dump de la sesión nueva.
- El callback aterriza en main (`Handler(mainLooper)`) y escribe
  `ElurMetrics.yogaNodeCount` / `jsHeapBytes` (`@Volatile`).
- El muestreo lo dispara `recordCommit` — en el commit #1 (toda sesión
  toma al menos una lectura) y cada `REPORT_EVERY` (600). El valor del
  reporte puede ir un ciclo por detrás de la muestra — es un contador,
  no un snapshot sincrónico; preferible a un data race.
- `ElurRenderer.installYogaCountSampler()` cablea ambos samplers al
  bridge concreto (lo invoca `MainActivity` tras crear el renderer).
- El dump exporta `yoga.nodes` y `mem.jsBytes`; la línea cadenciada
  lleva `nodes=N` junto a `yoga=calls/hit/to`.

Sin cambio de wire ni ABI — es observabilidad host-side. La regla
"V13: no exponer `views.size` como yogaCount" queda satisfecha por la
vía correcta en vez de por la ausencia.

## Consecuencias

- El dump distingue fugas del árbol Yoga (`nodes` creciente entre
  sesiones con misma UI) de fugas de Views (`getViewCount`) y de heap
  JS (`jsBytes`).
- `jsBytes` en QuickJS es `memory_used_size` (malloc'd del runtime); en
  Hermes es `hermes_allocatedBytes` — magnitudes comparables, no
  idénticas (distinto allocator).
- El sampler solo existe si el renderer lo instala — un host custom sin
  `installYogaCountSampler` reporta `-1` honesto.

## Verificación

- `assembleDebug` OK (ambos bridges compilan; `jsi/instrumentation.h`
  requerido para `getHeapInfo`).
- On-device (emulator-5554, quickjs): dump post-pausa muestra
  `"nodes":15` (árbol real del ejemplo stress) y
  `"jsBytes":2136310` (~2.1 MB). La línea cadenciada muestra
  `nodes=15` tras el primer muestreo.
