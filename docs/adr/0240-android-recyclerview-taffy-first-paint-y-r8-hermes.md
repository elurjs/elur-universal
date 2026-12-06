# ADR-0240 — Elegibilidad Taffy en `ElurListView` (`RecyclerView`), Arranque Sin Flash Esqueleto (TTFD real) y Reglas R8 de `fbjni`/`SoLoader`

- **Estado**: Aceptado (2026-12-05 · `v0.4.3`)
- **Alcance**: `src/reconciler/reconciler.ts`, `src/native/hostArtifacts.ts`, `targets/android/app/proguard-rules-elur.pro`, `targets/android/app/src/main/cpp/elurLayout.cpp`, `targets/android/app/src/main/java/com/elur/universal/{ElurListView,ElurRenderer,MainActivity}.kt`, `tests/unit/test-native-list.test.ts`

## Contexto

Las pruebas físicas de estrés y comparación en Android (Xiaomi Redmi Note 15, MediaTek Helio G99, Android 16 / API 36, feed virtualizado de 1.000 tarjetas ricas bajo Hermes V1 HBC 99 sin Skia) expusieron cuatro defectos reales en el carril Android nativo:

1. **Degradación silenciosa de `ElurListView` (`RecyclerView`) al carril JS (`ScrollView`)**:
   - `NATIVE_ROW_UNSUPPORTED_KEYS` en `src/reconciler/reconciler.ts` conservaba `flexShrink`, `flexBasis`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `rowGap` y `columnGap` de la época anterior a ADR-0121/ADR-0239 (cuando las filas usaban un mini-flex sobre `LinearLayout`).
   - Como cualquier fila realista usa `flex: 1` (que expande a `flexGrow: 1, flexShrink: 1, flexBasis: 0`) o `flexShrink: 1`, `nativeListEligibility()` rechazaba la plantilla con `fallback al path JS`. Durante flings rápidos de `100 ms`, la ventana virtualizada por roundtrip JS no alcanzaba la velocidad del `ScrollView`, desapareciendo tarjetas en pantalla aunque `dumpsys gfxinfo` reportara tiempos bajos pintando espacio vacío.
   - Además, `ElurListView.kt` no propagaba `styleBinds` dinámicos en el hijo `<text>` absorbido por `<button>`, y `yogaRowLayout` (`elurLayout.cpp`) no marcaba dirty las hojas medidas (`TextView`/`Button`) al reciclar un `ViewHolder`, pudiendo reutilizar el ancho cacheado del ítem previo.

2. **Flash blanco / tarjetas esqueleto sin texto en arranque en frío y sesgo de TTID**:
   - En Frame 1, C++ (`elurLayout.cpp`) ejecutaba `elur_layout_compute` antes de que `create-node` aterrizara en el hilo UI (`views[id] == null`). `ElurRenderer.drainMeasureBatch()` igualmente posteaba un `CountDownLatch` al hilo UI, saltaba todos los `null` y devolvía todos los IDs como medidos — forzando 3 rondas en vacío + 1 pasada bloqueante final antes de enviar Frame 1.
   - Frame 1 aterrizaba con los contenedores en su altura fija pero todos los `TextView` en `rect (0,0,0,0)` (tarjetas esqueleto sin texto) hasta que completaba el roundtrip de `requestRemeasure` (`hoja X en rect 0`).
   - `MainActivity.kt` pintaba el `FrameLayout` vacío antes de tener contenido (haciendo que `am start -W` reportara el TTID de ventana blanca en vez del primer contenido real), duplicaba `setViewport()`, leía `elurSignals.js`/`elurApp.js` como `String` en el hilo UI incluso cuando el puente activo era bytecode (`HermesHbc`/`QuickJSBc`), y en `BuildConfig.DEBUG` ignoraba `declaredEngine` de `elur-manifest.json` cayendo a `quickjs`.
   - `ElurRenderer.applyBinaryNow()` nunca disparaba `onFirstApply` (solo existía en `applyOps` JSON).

3. **Crash bajo R8 (`--minify`) con Hermes V1 en Release**:
   - `proguard-rules-elur.pro` preservaba `com.elur.universal.**`, pero R8 eliminaba clases JNI de `fbjni` y `SoLoader` invocadas por reflexión nativa desde `libhermesvm.so`, lanzando `ClassNotFoundException: com.facebook.jni.HybridData$Destructor` al arrancar el APK Release minificado.

4. **Costo de compilación `-O0` en Debug Android**:
   - En builds Debug, CMake compila `elurLayout.cpp` y la librería nativa sin optimizaciones (`-O0`), elevando el tiempo por frame de scroll Debug a `38/65 ms` (sin blanking, pero con `38.6 %` jank frente a `10/13 ms` y `0.11 %` jank en Release `-O2`).

## Decisión

1. **Perfil Taffy completo en filas nativas (`ElurListView` / `RecyclerView`)**:
   - Retirar `flexShrink`, `flexBasis`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `rowGap` y `columnGap` de `NATIVE_ROW_UNSUPPORTED_KEYS` en `src/reconciler/reconciler.ts`, manteniendo bloqueados únicamente `flexDirection`, `flexWrap` y posicionamiento absoluto/zIndex. Añadida prueba de regresión en `tests/unit/test-native-list.test.ts`.
   - Añadir dichas claves a `ROW_LAYOUT_BIND_KEYS` y conectar `label.styleBinds` en hijos `<text>` de `<button>` en `ElurListView.kt`.
   - En `elurLayout.cpp` (`yogaRowLayout`), marcar dirty las hojas con medida intrínseca del árbol de la fila antes de `elur_layout_compute` para garantizar re-medida exacta al reciclar texto de distinta longitud.

2. **Arranque determinista sin flash blanco ni esqueleto (TTFD real)**:
   - `ElurRenderer.drainMeasureBatch()` filtra `reqs.filter { views[it.id] != null }`; si ninguna vista existe aún, retorna `IntArray(0)` sin bloquear el hilo UI ni repetir rondas Taffy en vacío.
   - Deduplicación de `reportViewport()` en `ElurRenderer.init` y eliminación del `setViewport()` duplicado en `MainActivity.onCreate()`.
   - `ElurRenderer.applyBinaryNow()` dispara `onFirstApply` únicamente cuando `views.isNotEmpty() && pendingZero.isEmpty() && dirtyLeaves.isEmpty()` (primer frame con contenido y hojas medidas).
   - `MainActivity.kt` respeta `declaredEngine` en Debug (`intent` → `prefs` → `declaredEngine` → `"quickjs"`), omite leer fuentes `.js` cuando corre bytecode (`HermesHbc`/`QuickJSBc`), retiene el primer `OnPreDrawListener` hasta `firstContentReady` (con tope de seguridad de `1500 ms` y liberación inmediata ante fallo de manifiesto/motor), y llama a `Activity.reportFullyDrawn()` en el `OnPreDrawListener` de `onFirstApply`.

3. **Preservación R8 de `fbjni` y `SoLoader`**:
   - Añadir `-keep class com.facebook.jni.** { *; }` y `-keep class com.facebook.soloader.** { *; }` en `generateProguardKeepRules()` (`src/native/hostArtifacts.ts`) y regenerar `targets/android/app/proguard-rules-elur.pro`.

## Consecuencias

- **Verificado en hardware físico (Redmi Note 15, Android 16, `PulseFeed 1000`)**:
  - `ElurListView` (`androidx.recyclerview.widget.RecyclerView`) activo con `0` warnings de fallback JS, **`0 / 3` blanking** en capturas tomadas en pleno fling de `100 ms` tanto en Release como en Debug.
  - Release: **TTID = TTFD (`Fully drawn`) = `585 ms` p50** (cero pantalla blanca ni esqueleto), scroll **`10.0 / 12.0 / 13.0 ms`** (p50/p90/p95, `0.11 %` jank en 916 frames), memoria **`83.1 → 107.1 MB PSS`** (`20.0 MB` Native Heap), APK **`5.69 MB`** con R8 activo sin crashes `fbjni`.
- **Pendiente para `v0.4.4+`**: compilar el target CMake de layout (`elurLayout.cpp` / Taffy) con `-O2` incluso en builds Android Debug para igualar la fluidez de desarrollo sin sacrificar símbolos Kotlin/JS.
