# PulseFeed 1000 — Android Head-to-Head Benchmark

Comparativa reproducible y sin sesgo en dispositivo físico Android de gama media (**Xiaomi Redmi Note 15**, MediaTek `mt6789` Helio G99, 7.47 GB RAM, Android 16 / API 36, `1080×2392` @ 450 dpi) enfrentando la misma aplicación en:

1. **Elur Universal `0.4.3`** ([`elur/src/app.ts`](./elur/src/app.ts)): Hermes V1 (`HBC 99`) + `ElurListView` (`RecyclerView`) + **Taffy 0.14** + Platform Views nativas (**0 KB de Skia**), R8 + split `arm64-v8a`.
2. **React Native `0.88.1`** ([`react-native/App.tsx`](./react-native/App.tsx)): New Architecture (Fabric + JSI + Hermes) + `FlatList` optimizada (`React.memo`, `getItemLayout`, `removeClippedSubviews`), ProGuard/R8 + split `arm64-v8a`.
3. **Flutter `3.47.0` / Dart `3.13.0`** ([`flutter/lib/main.dart`](./flutter/lib/main.dart)): Impeller (Vulkan) + `ListView.builder` (`itemExtent: 92`), `--split-per-abi` (`arm64-v8a`).

## Qué hace exactamente "PulseFeed 1000"

- Header fijo (`#0F172A`) con título, contador reactivo (`Items: N · Favoritos: M · Filtro: ALL|HIGH`) y 3 botones táctiles (`Todos`, `Alta`, `Invertir` — invierte los 1.000 ítems en vivo).
- Lista virtualizada de **1.000 tarjetas ricas** (`height: 84 dp`, fila `92 dp`): avatar circular `#0001..#1000`, título + subtítulo + chip de prioridad (`Alta`/`Media`/`Normal`), precio formateado y botón interactivo de favorito (`★`/`☆`).
- Verificación funcional automática en los 6 APKs (`uiautomator dump`: `verifiedUiInit: true` + `verifiedFilterAlta334: true` al pulsar `Alta` → 334 ítems).

---

## 1. Resultados — Producción (`Release arm64-v8a`)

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

¹ *Flutter Impeller medido directamente mediante `SchedulerBinding.addTimingsCallback` (`buildP50 = 1.6 ms`, `rasterP50 = 3.4 ms`, 367 frames en 12 flings). Elur y React Native medidos por `dumpsys gfxinfo` (pipeline HWUI).*

### Evidencia visual mid-fling (Release — flings `100 ms`)

| Elur Universal `0.4.3` (Release) | React Native `0.88.1` (Release) | Flutter `3.47.0` (Release) |
| :---: | :---: | :---: |
| ![Elur Release mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/elur-release-mid-scroll.png) | ![React Native Release mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/rn-release-mid-scroll.png) | ![Flutter Release mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/flutter-release-mid-scroll.png) |

---

## 2. Resultados — Desarrollo (`Debug arm64-v8a`)

| Métrica (`PulseFeed 1000`, Debug, flings `100 ms`) | **Elur Universal `0.4.3`** *(Hermes HBC 99 + `RecyclerView`, CMake `-O0`)* | **React Native `0.88.1`** *(Fabric + Hermes + Metro live)* | **Flutter `3.47.0`** *(Impeller + Dart JIT)* |
| --- | --- | --- | --- |
| **Tamaño APK (`arm64-v8a` Debug)** | **`13.04 MB`** | `37.65 MB` *(2.89×)* | `87.81 MB` *(6.73×)* |
| **Cold Start TTID / TTFD real (`Fully drawn` p50)** | **`2.178 ms` / `2.178 ms`** *(min 2.074)* | `1.130 ms` / `4.145 ms` *(3 s en blanco esperando Metro)* | `3.204 ms` / `3.204 ms` *(min 2.927)* |
| **Warm Start p50 (N=5)** | **`94 ms`** *(min 91)* | `131 ms` *(min 123)* | `132 ms` *(min 122)* |
| **Scroll 1.000 ítems — Blanking mid-fling (3 capturas)** | **`0 / 3` (`52 px` máx)** | **FALLO `3 / 3` (`1.622 px` en blanco — 99.5 % vacío)** | **`0 / 3` (`122 px` máx)** |
| **Scroll 1.000 ítems — Frame time p50 / p90 / p95 / p99** | `38.0 / 61.0 / 65.0 / 73.0 ms` *(38.57 % jank, CMake `-O0`)* | `15.0 / 31.0 / 105.0 / 250.0 ms` *(blanking severo)* | **`10.06 / 12.20 / 13.41 / 15.99 ms`** *(1.12 % jank, 356 frames)* |
| **Mutación 1.000 ítems — p50 / p95 / p99** | **`9.0` / `150.0` / `300.0 ms`** *(3.37 % jank)* | `15.0 / 450.0 / 500.0 ms` *(1.47 % jank)* | `62.77 / 105.31 / 105.31 ms` *(6 frames JIT)* |
| **Memoria Post-Scroll + Mutación (`Total PSS` / `Native Heap`)** | **`145.95 MB` / `19.92 MB`** | `291.08 MB` / `130.76 MB` | `302.28 MB` / `38.17 MB` |

### Evidencia visual mid-fling (Debug — flings `100 ms`)

| Elur Universal `0.4.3` (Debug — 0 blanking) | React Native `0.88.1` (Debug — 99.5 % blanking) | Flutter `3.47.0` (Debug — 0 blanking) |
| :---: | :---: | :---: |
| ![Elur Debug mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/elur-debug-mid-scroll.png) | ![React Native Debug mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/rn-debug-mid-scroll.png) | ![Flutter Debug mid-scroll](./results/2026-12-05-redmi-note-15-v0.4.3/screenshots/flutter-debug-mid-scroll.png) |

---

## 3. Evidencia JSON cruda

- [`results/2026-12-05-redmi-note-15-v0.4.3/elur-release.json`](./results/2026-12-05-redmi-note-15-v0.4.3/elur-release.json) · [`elur-debug.json`](./results/2026-12-05-redmi-note-15-v0.4.3/elur-debug.json)
- [`results/2026-12-05-redmi-note-15-v0.4.3/rn-release.json`](./results/2026-12-05-redmi-note-15-v0.4.3/rn-release.json) · [`rn-debug.json`](./results/2026-12-05-redmi-note-15-v0.4.3/rn-debug.json)
- [`results/2026-12-05-redmi-note-15-v0.4.3/flutter-release.json`](./results/2026-12-05-redmi-note-15-v0.4.3/flutter-release.json) · [`flutter-debug.json`](./results/2026-12-05-redmi-note-15-v0.4.3/flutter-debug.json)

---

## 4. Cómo reproducir en tu propio dispositivo Android

Requiere `adb`, dispositivo físico conectado con depuración USB, Android SDK/NDK, Node 20+ (o Bun) y Flutter 3.47+.

```bash
# 1. Elur Universal 0.4.3 (Hermes HBC 99 + RecyclerView + Taffy, sin Skia)
cd benchmarks/android-pulsefeed-1000/elur
npm install
npx elur add android
npx elur build --target android --apk --engine hermes --splits
npx elur build --target android --apk --release --engine hermes --minify --splits
adb install -r targets/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk

# 2. Medir con el arnés sin sesgo (TTID + TTFD Fully drawn + 12 flings 100ms + blanking + meminfo)
cd ../../..
bash cli/bench-compare-android.sh \
  --label elur-release \
  --pkg com.bench.elurpulsefeed \
  --act com.bench.elurpulsefeed/com.elur.universal.MainActivity \
  --apk benchmarks/android-pulsefeed-1000/elur/targets/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

Para React Native (`benchmarks/android-pulsefeed-1000/react-native/`) y Flutter (`benchmarks/android-pulsefeed-1000/flutter/`), inicializa la plantilla de proyecto con la versión declarada (`0.88.1` / `3.47.0`), copia los archivos fuente provistos, compila `--split-per-abi` / `arm64-v8a` y ejecuta exactamente el mismo `cli/bench-compare-android.sh`.
