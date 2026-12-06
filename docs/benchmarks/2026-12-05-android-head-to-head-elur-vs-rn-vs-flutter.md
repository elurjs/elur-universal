# Benchmark Comparativo en Android: Elur Universal `0.4.3` vs React Native `0.88.1` vs Flutter `3.47.0`

- **Fecha**: `2026-12-05`
- **Dispositivo físico (gama media)**: **Xiaomi Redmi Note 15** (`25100RA69G`, `charoite_global`) · SoC **MediaTek `mt6789` (Helio G99)** · **7.47 GB RAM** · **Android 16 (API 36)** · Pantalla `1080×2392` @ 450 dpi.
- **App idéntica en los 3 frameworks — "PulseFeed 1000"**:
  - Header fijo (`#0F172A`) con título, contador reactivo (`Items: N · Favoritos: M · Filtro: ALL|HIGH`) y 3 botones táctiles (`Todos`, `Alta`, `Invertir` — invierte los 1.000 ítems en vivo).
  - Lista virtualizada de **1.000 tarjetas ricas** (`height: 84 dp`, fila `92 dp`): avatar circular `#0001..#1000`, título + subtítulo + chip de prioridad (`Alta`/`Media`/`Normal`), precio formateado y botón de favorito (`★`/`☆`).
  - **Verificación funcional y visual en los 6 APKs**: `uiautomator dump` (`verifiedUiInit: true` + `verifiedFilterAlta334: true` al pulsar `Alta` → 334 ítems) y capturas `screencap` en reposo y durante flings agresivos de `100 ms`.
- **Metodología**:
  - **Arranque en frío (TTID + TTFD real)**: `am start -W` (**TTID**) y **`ActivityTaskManager: Fully drawn`** (**TTFD real** mediante `Activity.reportFullyDrawn()` en los 3 frameworks una vez pintado el contenido real con tarjetas y texto).
  - **Scroll agresivo y detección visual de blanking**: 12 flings de alta velocidad (`input swipe ... 100 ms`), capturando **3 screenshots en pleno movimiento** (`mid-scroll-1..3.png`) con análisis automático de banda contigua vacía (`maxBlankBandPx`, umbral `> 320 px` = tarjetas desaparecidas).
  - **Frame pacing en los 3 frameworks**: `dumpsys gfxinfo` (HWUI) para Elur y React Native + `SchedulerBinding.addTimingsCallback` (Impeller `buildDuration` + `rasterDuration` + `totalSpan`, agregado en reposo sin logging por frame) para Flutter.
- **Arnés reproducible**: [`cli/bench-compare-android.sh`](../../cli/bench-compare-android.sh) · **Evidencia cruda**: `docs/benchmarks/raw/2026-12-05-compare-v2/`.

---

## 1. Modo Producción (`Release arm64-v8a` — R8 / Dart AOT)

| Métrica (`PulseFeed 1000`, flings agresivos `100 ms`) | **Elur Universal `0.4.3`** *(Hermes HBC 99 + `RecyclerView` + Taffy, sin Skia)* | **React Native `0.88.1`** *(Fabric + Hermes)* | **Flutter `3.47.0`** *(Impeller + Dart AOT)* | Mejor en este eje |
| --- | --- | --- | --- | --- |
| **Tamaño APK (`arm64-v8a` Release)** | **`5.69 MB`** | `15.03 MB` *(2.64×)* | `14.83 MB` *(2.61×)* | **Elur** *(2.6× más ligero)* |
| **Cold Start TTID (`am start -W` p50, N=5)** | `585 ms` *(min 548)* | `327 ms` *(ventana vacía)* | `641 ms` *(min 551)* | *(ver TTFD real)* |
| **Cold Start TTFD real (`Fully drawn` p50, N=5)** | `585 ms` *(min 548 · p95 723)* | **`541 ms`** *(min 523 · p95 645)* | `641 ms` *(min 551 · p95 968)* | **RN** *(-44 ms vs Elur · -100 ms vs Flutter)* |
| **Warm Start p50 (N=5)** | **`90 ms`** *(min 89 · p95 96)* | `100 ms` *(min 88 · p95 106)* | `132 ms` *(min 126 · p95 168)* | **Elur** |
| **Scroll 1.000 ítems — Blanking mid-fling (3 capturas)** | **`0 / 3` (`52 px` máx)** | **`0 / 3` (`113 px` máx)** | **`0 / 3` (`122 px` máx)** | **Empate (0 blanking)** |
| **Scroll 1.000 ítems — Frame time p50 / p90 / p95 / p99** | `10.0 / 12.0 / 13.0 / 20.0 ms` *(0.11 % jank, 916 frames)* | `7.0 / 19.0 / 21.0 / 25.0 ms` *(0.11 % jank, 926 frames)* | **`5.9–6.4 / 7.9–10.1 / 9.2–11.7 / 11.0–16.4 ms`** *(0.54 % jank, 367 frames¹)* | **Flutter Impeller** *(1.º)* · **Elur** *(2.º, supera a RN en p90/p95/p99)* |
| **Mutación 1.000 ítems (5× Invertir + filtros) — p50 / p95 / p99** | `10.0 / 44.0 / 150.0 ms` *(0.0 % jank)* | `15.0 / 250.0 / 250.0 ms` *(0.0 % jank)* | **`4.53 / 6.06 / 6.30 ms`** *(0.0 % jank¹)* | **Flutter Impeller** *(1.º)* · **Elur** *(2.º, 5.7× menor p95 que RN)* |
| **Memoria Idle (`Total PSS` / `Native Heap`)** | **`83.10 MB`** / **`13.28 MB`** | `87.51 MB` / `15.70 MB` | `168.65 MB` / `26.90 MB` | **Elur** |
| **Memoria Post-Scroll + Mutación (`Total PSS`)** | **`107.05 MB`** | `190.55 MB` | `153.97 MB` | **Elur** *(-83.5 MB vs RN · -46.9 MB vs Flutter)* |
| **Native Heap Post-Scroll + Mutación** | **`19.96 MB`** *(13.3 → 20.0)* | `97.01 MB` *(15.7 → 97.0)* | `27.82 MB` *(26.9 → 27.8)* | **Elur** *(4.9× menos que RN)* |
| **Estabilidad (`ΔPSS` tras carga intensa)** | `+23.95 MB` | `+103.04 MB` | **`-14.68 MB`** | **Flutter** *(Elur estable en ~107 MB)* |
| **Pipeline verificado (`ui-dump` + `logcat`)** | `RecyclerView` · `0` fallbacks JS · `0` Skia | Fabric `FlatList` + Hermes | Impeller Vulkan `SurfaceView` | — |

¹ *Medido directamente desde `SchedulerBinding.addTimingsCallback` (`buildP50 = 1.6 ms`, `rasterP50 = 3.4 ms`, 367 frames en 12 flings). Elur y React Native se miden mediante `dumpsys gfxinfo` (pipeline HWUI).*

---

## 2. Modo Desarrollo (`Debug arm64-v8a`)

| Métrica (`PulseFeed 1000`, Debug, flings `100 ms`) | **Elur Universal `0.4.3`** *(Hermes HBC 99 + `RecyclerView`, CMake `-O0`)* | **React Native `0.88.1`** *(Fabric + Hermes + Metro live)* | **Flutter `3.47.0`** *(Impeller + Dart JIT)* |
| --- | --- | --- | --- |
| **Tamaño APK (`arm64-v8a` Debug)** | **`13.04 MB`** | `37.65 MB` *(2.89×)* | `87.81 MB` *(6.73×)* |
| **Cold Start TTID / TTFD real (`Fully drawn` p50)** | **`2.178 ms` / `2.178 ms`** *(min 2.074)* | `1.130 ms` / `4.145 ms` *(3 s en blanco esperando Metro)* | `3.204 ms` / `3.204 ms` *(min 2.927)* |
| **Warm Start p50 (N=5)** | **`94 ms`** *(min 91)* | `131 ms` *(min 123)* | `132 ms` *(min 122)* |
| **Scroll 1.000 ítems — Blanking mid-fling (3 capturas)** | **`0 / 3` (`52 px` máx)** | **FALLO `3 / 3` (`1.622 px` en blanco — 99.5 % vacío)** | **`0 / 3` (`122 px` máx)** |
| **Scroll 1.000 ítems — Frame time p50 / p90 / p95 / p99** | `38.0 / 61.0 / 65.0 / 73.0 ms` *(38.57 % jank, CMake `-O0`)* | `15.0 / 31.0 / 105.0 / 250.0 ms` *(blanking severo)* | **`10.06 / 12.20 / 13.41 / 15.99 ms`** *(1.12 % jank, 356 frames)* |
| **Mutación 1.000 ítems — p50 / p95 / p99** | **`9.0` / `150.0` / `300.0 ms`** *(3.37 % jank)* | `15.0 / 450.0 / 500.0 ms` *(1.47 % jank)* | `62.77 / 105.31 / 105.31 ms` *(6 frames JIT)* |
| **Memoria Post-Scroll + Mutación (`Total PSS` / `Native Heap`)** | **`145.95 MB` / `19.92 MB`** | `291.08 MB` / `130.76 MB` | `302.28 MB` / `38.17 MB` |

---

## 3. Desglose de librerías nativas `arm64-v8a` (Release)

- **Elur Universal `0.4.3` (`5.69 MB` APK — 0 KB de Skia)**:
  - `libelur-bridge-hermes.so` (Taffy 0.14 + JSI bridge): `2.44 MB`
  - `libhermesvm.so` (Hermes V1 HBC 99): `2.57 MB`
  - `libelur-bridge.so` (QuickJS-ng, aún empaquetado junto al template; excluirlo en builds `engine=hermes` reduciría el APK a **~3.8 MB**): `3.38 MB`
  - `libc++_shared.so` (`1.23 MB`), `libfbjni.so` (`0.17 MB`), `libjsi.so` (`0.11 MB`)
- **React Native `0.88.1` (`15.03 MB` APK)**:
  - `libreactnative.so` (`6.72 MB`), `libhermesvm.so` (`2.58 MB`), `libc++_shared.so` (`1.23 MB`), `libnative-imagetranscoder.so` (`0.56 MB`), `libjsi.so` (`0.39 MB`), `libnative-filters.so` (`0.26 MB`), `libfbjni.so` (`0.17 MB`), `libreact_codegen_safeareacontext.so` (`0.15 MB`), `libappmodules.so` (`0.14 MB`), `libhermestooling.so` (`0.13 MB`)
- **Flutter `3.47.0` (`14.83 MB` APK)**:
  - `libflutter.so` (Impeller + Dart runtime): `11.20 MB`
  - `libapp.so` (Dart AOT de `PulseFeed 1000`): `3.13 MB`

---

## 4. Resumen de hallazgos

1. **Fluidez pura (frame pacing)**: **Flutter `3.47.0` (Impeller)** lidera en Release (`p50 5.9–6.4 ms`, `p95 9.2–11.7 ms`, mutación `4.5 / 6.1 ms`) y en Debug (`p50 10.1 ms`, `p95 13.4 ms`) con `0` blanking, a cambio de mayor APK (`14.83 MB` Release / `87.81 MB` Debug), Warm Start más lento (`132 ms`) y mayor consumo de RAM (`154 MB` Release / `302 MB` Debug).
2. **Eficiencia general y superioridad sobre React Native**: **Elur Universal `0.4.3`** lidera en **tamaño APK (`5.69 MB`, 2.6× menor)**, **Warm Start (`90 ms`)** y **memoria (`83.1 → 107.1 MB PSS`, Native Heap `20.0 MB`)**. En Release logra **`0` blanking** en flings de `100 ms`, `p50/p90/p95 = 10/12/13 ms` (por debajo de 16.67 ms hasta p95, superando los `19/21 ms` de RN), mutación **5.7× más rápida en p95 que RN (`44 ms` vs `250 ms`)** y TTFD real de **`585 ms`** sin pantalla blanca inicial. En Debug mantiene `0` blanking pero penaliza en frame time (`38/65 ms`) por compilación CMake `-O0` (ver `ADR-0240`).
3. **React Native `0.88.1` (Fabric + Hermes)**: logra el menor TTFD en Release (`541 ms`, precedido por `327 ms` de ventana vacía), pero bajo flings de `100 ms` su cola `p90/p95` supera los 16.67 ms (`19/21 ms`), su mutación alcanza `250 ms` p95, su PSS crece `+103 MB` (`87.5 → 190.6 MB`, Native Heap `97 MB`), y en Debug sufre blanking severo (`3/3` capturas, hasta `1.622 px` vacíos) con TTFD de `4.145 ms`.
