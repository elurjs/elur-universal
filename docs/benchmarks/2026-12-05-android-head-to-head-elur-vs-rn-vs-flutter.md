# Benchmark Comparativo Real y Sin Sesgo en Android: Elur Universal (`0.4.2+fix`) vs React Native `0.88.1` vs Flutter `3.47.0`

- **Fecha**: `2026-12-05` *(revisión v2 — tras corregir bugs reales detectados en inspección visual on-device y eliminar sesgos de medición de v1)*
- **Dispositivo físico (gama media)**: **Xiaomi Redmi Note 15** (`25100RA69G`, `charoite_global`) · SoC **MediaTek `mt6789` (Helio G99)** · **7.47 GB RAM** · **Android 16 (API 36)** · Pantalla `1080×2392` @ 450 dpi.
- **App idéntica en los 3 frameworks — "PulseFeed 1000"**:
  - Header fijo (`#0F172A`) con título, contador reactivo (`Items: N · Favoritos: M · Filtro: ALL|HIGH`) y 3 botones táctiles (`Todos`, `Alta`, `Invertir` — invierte los 1.000 ítems en vivo).
  - Lista virtualizada de **1.000 tarjetas ricas** (`height: 84 dp`, fila `92 dp`): avatar circular `#0001..#1000`, título + subtítulo + chip de prioridad (`Alta`/`Media`/`Normal`), precio formateado y botón de favorito (`★`/`☆`).
  - **100 % verificada funcionalmente** en los 6 APKs (`uiautomator dump`: `verifiedUiInit: true` + `verifiedFilterAlta334: true` al pulsar `Alta` → 334 ítems), **y verificada visualmente** mediante capturas `screencap` tomadas en reposo y **en pleno fling agresivo de 100 ms**.
- **Metodología sin sesgo (v2)**:
  - **Arranque en frío = TTID + TTFD real**: se mide tanto `am start -W` (**TTID**, primera ventana) como **`ActivityTaskManager: Fully drawn`** (**TTFD real**, invocado mediante `Activity.reportFullyDrawn()` en los 3 frameworks únicamente cuando el contenido real con tarjetas y texto ya aterrizó en pantalla).
  - **Scroll agresivo + detección visual de blanking**: 12 flings de alta velocidad (`input swipe ... 100 ms`), capturando **3 screenshots en pleno movimiento** (`mid-scroll-1..3.png`) y midiendo la banda contigua vacía máxima (`maxBlankBandPx`, umbral `> 320 px` = tarjetas desaparecidas).
  - **Frame pacing real en los 3 frameworks**: `dumpsys gfxinfo` (HWUI) para Elur y React Native + **`SchedulerBinding.addTimingsCallback`** (Impeller build+raster+totalSpan con debounce idle sin logging por frame) para Flutter — cero celdas "N/A".
  - **Verificación arquitectónica**: `Elur` exige `androidx.recyclerview.widget.RecyclerView` en `ui-dump.xml` y `0` warnings de `fallback al path JS` en `logcat`.
- **Arnés reproducible**: [`cli/bench-compare-android.sh`](../../cli/bench-compare-android.sh) · **Evidencia cruda (JSON, CSV, `gfxinfo`, `meminfo`, `ui-dump`, screenshots idle + 3 mid-scroll por APK)**: `docs/benchmarks/raw/2026-12-05-compare-v2/`.

---

## 0. Qué falló en v1 (inspección física on-device) y correcciones aplicadas

En la primera corrida (v1), la observación directa sobre la pantalla del Redmi Note 15 reveló **dos problemas reales graves que `gfxinfo` y `am start -W` habían ocultado**:

1. **Elur estaba cayendo al carril JS (`ScrollView`) en vez de usar `ElurListView` (`RecyclerView`)**:
   - `src/reconciler/reconciler.ts` mantenía `flexShrink` / `flexBasis` / `min*` / `max*` en `NATIVE_ROW_UNSUPPORTED_KEYS` (herencia del antiguo mini-flex previo a ADR-0121/0239), aunque Android `ElurRowLayout` ya corre **Taffy 0.14 completo** por ViewHolder. El `flexShrink: 1` de la tarjeta disparaba `[elur] list.materialization='host' sin plantilla inelegible — fallback al path JS`, provocando blanking severo al hacer scroll rápido mientras HWUI reportaba 6 ms pintando espacio vacío.
   - **Corrección**: habilitadas `flexShrink`, `flexBasis`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `rowGap`, `columnGap` en [`src/reconciler/reconciler.ts`](../../src/reconciler/reconciler.ts), soporte de `styleBinds` en botones hijos de [`ElurListView.kt`](../../targets/android/app/src/main/java/com/elur/universal/ElurListView.kt), y marcado dirty de hojas medidas en [`elurLayout.cpp`](../../targets/android/app/src/main/cpp/elurLayout.cpp) (`yogaRowLayout`) al reciclar filas.
2. **Flash blanco / tarjetas esqueleto sin texto al arrancar + sesgo de TTID**:
   - `drainMeasureBatch()` en [`ElurRenderer.kt`](../../targets/android/app/src/main/java/com/elur/universal/ElurRenderer.kt) devolvía IDs de vistas todavía `null` en Frame 1, causando 3 latches al hilo UI + 4 pasadas Taffy en vacío antes del apply, dejando los `TextView` con `rect 0` hasta `re-medida`.
   - `MainActivity.kt` pintaba el `FrameLayout` vacío antes de tener contenido (haciendo que `am start -W` marcara `363 ms` falsos mientras el texto tardaba >1 s) y en Debug ignoraba `"engine": "hermes"` del manifiesto cayendo a `quickjs`.
   - **Corrección**: `drainMeasureBatch()` filtra `views[id] != null` antes de postear latch; `MainActivity.kt` respeta `declaredEngine` en Debug, omite leer `.js` en texto plano cuando usa bytecode `.hbc`, retiene el primer `OnPreDrawListener` hasta el primer contenido medido (sin flash blanco/esqueleto, con límite de seguridad de 1.500 ms) y dispara `reportFullyDrawn()` en `onFirstApply` real.

---

## 1. Modo Producción (`Release arm64-v8a` — R8 / Dart AOT)

| Métrica (`PulseFeed 1000`, flings agresivos `100 ms`) | **Elur Universal `0.4.2+fix`** *(Hermes HBC 99 + `RecyclerView` + Taffy, sin Skia)* | **React Native `0.88.1`** *(Fabric + Hermes)* | **Flutter `3.47.0`** *(Impeller + Dart AOT)* | Mejor en este eje |
| --- | --- | --- | --- | --- |
| **Tamaño APK (`arm64-v8a` Release)** | **`5.69 MB`** | `15.03 MB` *(2.64×)* | `14.83 MB` *(2.61×)* | **Elur** *(2.6× más ligero)* |
| **Cold Start TTID (`am start -W` p50, N=5)** | `585 ms` *(min 548)* | `327 ms` *(ventana vacía)* | `641 ms` *(min 551)* | *(ver TTFD real abajo)* |
| **Cold Start TTFD real (`Fully drawn` p50, N=5)** | `585 ms` *(min 548 · p95 723)* | **`541 ms`** *(min 523 · p95 645)* | `641 ms` *(min 551 · p95 968)* | **RN** *(-44 ms vs Elur · -100 ms vs Flutter)* |
| **Warm Start p50 (N=5)** | **`90 ms`** *(min 89 · p95 96)* | `100 ms` *(min 88 · p95 106)* | `132 ms` *(min 126 · p95 168)* | **Elur** |
| **Scroll 1.000 ítems — Blanking mid-fling (3 capturas)** | **`0 / 3` (`52 px` máx)** | **`0 / 3` (`113 px` máx)** | **`0 / 3` (`122 px` máx)** | **Empate (0 blanking en los 3)** |
| **Scroll 1.000 ítems — Frame time p50 / p90 / p95 / p99** | `10.0 / 12.0 / 13.0 / 20.0 ms` *(0.11 % jank, 916 frames)* | `7.0 / 19.0 / 21.0 / 25.0 ms` *(0.11 % jank, 926 frames)* | **`5.9–6.4 / 7.9–10.1 / 9.2–11.7 / 11.0–16.4 ms`** *(0.54 % jank, 367 frames¹)* | **Flutter Impeller** *(1.º)* · **Elur** *(2.º, supera a RN en p90/p95/p99)* |
| **Mutación 1.000 ítems (5× Invertir + filtros) — p50 / p95 / p99** | `10.0 / 44.0 / 150.0 ms` *(0.0 % jank)* | `15.0 / 250.0 / 250.0 ms` *(0.0 % jank)* | **`4.53 / 6.06 / 6.30 ms`** *(0.0 % jank¹)* | **Flutter Impeller** *(1.º)* · **Elur** *(2.º, 5.7× menor p95 que RN)* |
| **Memoria Idle (`Total PSS` / `Native Heap`)** | **`83.10 MB`** / **`13.28 MB`** | `87.51 MB` / `15.70 MB` | `168.65 MB` / `26.90 MB` | **Elur** |
| **Memoria Post-Scroll + Mutación (`Total PSS`)** | **`107.05 MB`** | `190.55 MB` | `153.97 MB` | **Elur** *(-83.5 MB vs RN · -46.9 MB vs Flutter)* |
| **Native Heap Post-Scroll + Mutación** | **`19.96 MB`** *(13.3 → 20.0)* | `97.01 MB` *(15.7 → 97.0)* | `27.82 MB` *(26.9 → 27.8)* | **Elur** *(4.9× menos que RN)* |
| **Estabilidad (`ΔPSS` tras carga intensa)** | `+23.95 MB` | `+103.04 MB` | **`-14.68 MB`** | **Flutter** *(y Elur estable en ~107 MB)* |
| **Arquitectura verificada (`ui-dump` + `logcat`)** | `RecyclerView` · `0` fallbacks JS · `0` Skia | Fabric `FlatList` + Hermes | Impeller Vulkan `SurfaceView` | — |

¹ *Medido directamente desde `SchedulerBinding.addTimingsCallback` (`buildP50 = 1.6 ms`, `rasterP50 = 3.4 ms`, 367 frames completos en 12 flings). Elur y React Native se miden por `dumpsys gfxinfo` (pipeline HWUI de Android Views).*

---

## 2. Modo Desarrollo (`Debug arm64-v8a`)

| Métrica (`PulseFeed 1000`, Debug, flings `100 ms`) | **Elur Universal `0.4.2+fix`** *(Hermes HBC 99 + `RecyclerView`, CMake `-O0`)* | **React Native `0.88.1`** *(Fabric + Hermes + Metro live)* | **Flutter `3.47.0`** *(Impeller + Dart JIT)* |
| --- | --- | --- | --- |
| **Tamaño APK (`arm64-v8a` Debug)** | **`13.04 MB`** | `37.65 MB` *(2.89×)* | `87.81 MB` *(6.73×)* |
| **Cold Start TTID / TTFD real (`Fully drawn` p50)** | **`2.178 ms` / `2.178 ms`** *(min 2.074)* | `1.130 ms` / `4.145 ms` *(3 s en blanco esperando Metro)* | `3.204 ms` / `3.204 ms` *(min 2.927)* |
| **Warm Start p50 (N=5)** | **`94 ms`** *(min 91)* | `131 ms` *(min 123)* | `132 ms` *(min 122)* |
| **Scroll 1.000 ítems — Blanking mid-fling (3 capturas)** | **`0 / 3` (`52 px` máx)** | **FALLO `3 / 3` (`1.622 px` en blanco — 99.5 % vacío)** | **`0 / 3` (`122 px` máx)** |
| **Scroll 1.000 ítems — Frame time p50 / p90 / p95 / p99** | `38.0 / 61.0 / 65.0 / 73.0 ms` *(38.57 % jank, CMake `-O0`)* | `15.0 / 31.0 / 105.0 / 250.0 ms` *(blanking severo)* | **`10.06 / 12.20 / 13.41 / 15.99 ms`** *(1.12 % jank, 356 frames)* |
| **Mutación 1.000 ítems — p50 / p95 / p99** | **`9.0` / `150.0` / `300.0 ms`** *(3.37 % jank)* | `15.0 / 450.0 / 500.0 ms` *(1.47 % jank)* | `62.77 / 105.31 / 105.31 ms` *(6 frames JIT)* |
| **Memoria Post-Scroll + Mutación (`Total PSS` / `Native Heap`)** | **`145.95 MB` / `19.92 MB`** | `291.08 MB` / `130.76 MB` | `302.28 MB` / `38.17 MB` |

---

## 3. Veredicto honesto y balanceado

1. **Flutter `3.47.0` (Impeller) es el rey de fluidez pura (frame pacing)**: gana tanto en Release (`p50 5.9–6.4 ms`, `p95 9.2–11.7 ms`, mutación `4.5 / 6.1 ms`) como en Debug (`p50 10.1 ms`, `p95 13.4 ms`) con `0` blanking. Su costo está en **tamaño de APK (`14.83 MB` Release / `87.81 MB` Debug)**, **Warm Start (`132 ms`)** y **memoria (`154 MB` Release / `302 MB` Debug, ~67 MB en GL/EGL)**.
2. **Elur Universal (`0.4.2+fix`, Hermes + `RecyclerView` + Taffy, 0 KB Skia) brilla en eficiencia del sistema y supera claramente a React Native `0.88.1` en scroll real, mutación, memoria y tamaño**:
   - **Gana en APK (`5.69 MB`, 2.6× más pequeño)**, **Warm Start (`90 ms`)** y **RAM (`83.1 MB` idle → `107.1 MB` post-carga, Native Heap `20.0 MB`)**.
   - **En Release con `RecyclerView` real**: **`0` blanking en pleno fling de 100 ms**, `p50/p90/p95 = 10/12/13 ms` (dentro del presupuesto de 60 fps hasta p95, frente a `19/21 ms` en RN Fabric) y mutación **5.7× más rápida en p95 que RN (`44 ms` vs `250 ms`)**, con **TTFD real `585 ms`** (cero pantalla blanca ni esqueleto, a solo 44 ms de RN `541 ms` y 56 ms por delante de Flutter `641 ms`).
   - **Punto débil honesto detectado en Debug**: aunque `elur-debug` mantiene `0` blanking (mientras `rn-debug` queda 99.5 % en blanco), su frame time en scroll Debug subió a **`38 / 65 ms`** (`38.6 %` jank) porque CMake compila `elurLayout.cpp` y la librería Taffy en modo `-O0` (sin optimización) en builds Debug. Compilar `elur_layout` con `-O2` incluso en Debug es la mejora más directa pendiente.
3. **React Native `0.88.1` (Fabric + Hermes)** logra el mejor TTFD en Release (`541 ms`, aunque precede con `327 ms` de ventana vacía), pero en flings agresivos de `100 ms` su cola `p90/p95` cruza el presupuesto de 60 fps (`19 / 21 ms`), su mutación de 1.000 ítems escala a `250 ms` p95, su memoria salta `+103 MB` (`87.5 → 190.6 MB PSS`, `97 MB` Native Heap), y en Debug sufre blanking severo (`3/3` capturas, hasta `1.622 px` vacíos) con TTFD de `4.145 ms`.
