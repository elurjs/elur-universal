# Elur Universal — Protocolo y Suite Oficial de Performance (`P1`–`P8`)

Este documento define las **métricas oficiales, metodología de medición y formato de reporte** que Elur Universal usa a partir de `v0.4.2` para medir rendimiento de forma honesta, reproducible y comparable entre versiones y plataformas (**Linux GTK4**, **Android físico** y **Windows WinUI 3**).

---

## 1. Principios de rigor metodológico

1. **Correctitud antes que tiempo (*Correctness before timing*)**: si un caso falla su aserción funcional (orden del diff, firma Ed25519, geometría Taffy, árbol UIA/AT-SPI), la réplica se invalida y el carril falla. Nunca se mide velocidad de código roto.
2. **Warmup separado**: las iteraciones de calentamiento (JIT, caché de instrucciones, precarga de páginas) nunca se incluyen en los estadísticos reportados.
3. **Percentiles sobre réplicas múltiples**: mínimo **N = 5** corridas para startup y macro-benchmarks (y N ≥ 20 iteraciones internas para micro-benchmarks). Siempre se reportan **p50 (mediana), p95, p99, min y max**; nunca solo un promedio aislado.
4. **Réplicas alternadas en comparativas A/B**: al comparar carriles (p. ej. QuickJS-ng ↔ Hermes V1 en Android), las corridas se alternan (`A, B, A, B, …`) para repartir la deriva térmica y de GC.
5. **Huella completa del entorno**: cada reporte registra versión semver, commit SHA, CPU/SoC, RAM, OS/API, resolución/DPI, modo de build y condición de ejecución (bare-metal vs VirtualBox VM, USB vs batería).
6. **Prohibido inflar métricas**:
   - Nunca se convierte `1 / latencia_js` en "FPS" (los FPS/jank reales solo se miden desde `FrameTimeline` / `dumpsys gfxinfo` del SO).
   - Las mediciones en VM (Windows VirtualBox) se etiquetan explícitamente como `VM (VirtualBox)` y se separan de bare-metal.
   - Con Android conectado por USB (cargando), la energía en `µAh` del `Charge counter` no se declara como consumo de descarga (requiere `adb` sobre WiFi desenchufado con `cli/run-energy.sh`).

---

## 2. Catálogo oficial de métricas (`P1`–`P8`)

| ID | Dominio | Plataformas | Qué mide exactamente | Unidades y estadísticos |
| --- | --- | --- | --- | --- |
| **P1** | **Runtime JS DOM-free** | Linux (QuickJS-ng, Hermes V1) | Keyed diff 1.000 ítems (`tests/bench/bench.js`), transporte binario ABI 11 (encode/decode), parseo de eventos y router `matchUrl` | `µs/item`, `µs/op`, `total_ms` (p50/p95/min/max) |
| **P2** | **Motor de Layout Taffy 0.14** | Linux x64, Windows x64, WASM (426 KB) | Corpus completo (43 casos: 31 Flex L1 + 12 CSS Grid), stress **1.000 celdas CSS Grid** (`repeat(10, 1fr)`), stress **1.000 nodos Flex anidados**, deriva CLI↔WASM | `ms` (p50/p95/p99), `nodos/s`, deriva `px` (`0.00 px`) |
| **P3** | **Pipeline SDUI / A2UI AI-Native** | Linux (Bun/Node, TS SDK + Python SDK) | Firma y verificación Ed25519 Crypto v2 (JCS RFC 8785), `updateDataModel` O(1) a 100 / 1.000 / 10.000 campos, `compileSduiSchema` (4 proveedores), bucle `sdui_verify` completo (Taffy WASM + WCAG AA + wireframe SVG), throughput HTTP del gateway (`/serve` y `/publish`) en `@elurjs/sdui-server` (TS) y `elur-sdui-server` (Python) | `ms` (p50/p95/p99), `ops/s`, `req/s` |
| **P4** | **Host Desktop Nativo** | Linux GTK4 (`elur-linux`), Windows WinUI 3 (`elur-windows.exe`) | Cold start hasta ventana/árbol accesible (AT-SPI/UIA o primer commit), memoria **RSS/PSS** (Linux) o **WorkingSet/PrivateBytes** (Windows) en reposo y post-interacción, tiempo de CPU, handles/GDI/USER (Windows) | `ms` (p50/p95), `MB` (idle / post-scroll / Δ), handles |
| **P5** | **Startup Móvil On-Device** | Android físico (QuickJS-ng & Hermes V1 HBC 99) | **Cold start** (`am force-stop` + `am start -W`, N=5 alternadas): `TotalTime`, `WaitTime` y tiempo hasta `engine ready` en `logcat`. **Warm start** (HOME → relaunch, N=5): `TotalTime` | `ms` (p50/p95/min/max) |
| **P6** | **Frame Pacing y Jank** | Android físico | `dumpsys gfxinfo <pkg> framestats` sobre **10 swipes idénticos** (`540,1800→540,600`, 250 ms, pausa 500 ms) tras warmup: total frames, % janky frames, p50 / p90 / p95 / p99 frame time frente a 16.67 ms (60 Hz) y 8.33 ms (120 Hz) | `ms` (p50/p90/p95/p99), `jank %`, `frames` |
| **P7** | **Memoria On-Device y Plateau** | Android físico | `dumpsys meminfo <pkg>` post-boot (idle) y post-scroll sostenido: Total PSS, Native Heap, Dalvik/ART Heap, Graphics/EGL/GL, Code y `ΔPSS` (detección de fugas) | `MB` (idle / post-scroll / ΔPSS) |
| **P8** | **Huella de Artefactos** | Linux, Android, Windows, WASM | Tamaño real en disco de APK, `libelur-bridge*.so`, `libelur_layout_taffy.a`, `elur-linux`, `elur-windows.exe`, `layout_oracle*`, `layout_oracle.wasm` y tarballs npm | `KB` / `MB` exactos |

---

## 3. Comandos estándar de ejecución

Todos los scripts viven en `cli/` y emiten JSON crudo en `docs/benchmarks/raw/<YYYY-MM-DD>-perf-v<ver>/`:

```bash
# Linux completo (P1 + P2 + P3 + P4 + P8)
bun cli/perf-suite.mjs --out docs/benchmarks/raw/$(date +%F)-perf-v0.4.2

# Android físico conectado por adb (P5 + P6 + P7 + P8)
bash cli/perf-android.sh --out docs/benchmarks/raw/$(date +%F)-perf-v0.4.2

# Windows 11/10 dentro de VM VirtualBox (P2-Win + P4-Win + P8-Win)
# (vía cli/vm-job-server.py + cli/vm-job.py o VBoxManage guestcontrol)
powershell -ExecutionPolicy Bypass -File cli/perf-windows.ps1 -OutFile perf-windows.json
```

---

## 4. Criterios de regresión (Presupuesto entre versiones)

Al evaluar una nueva versión frente al baseline vigente (`v0.4.2`):

- **P1 / P2 / P3 (deterministas en CPU)**: regresión > **+15 %** en p50 respecto al baseline exige investigación antes de publicar.
- **P2 deriva CLI↔WASM**: debe permanecer exactamente **0.00 px** (tolerancia 0).
- **P5 startup móvil**: regresión > **+10 %** en p50 (mismo dispositivo y mismo build type).
- **P6 jank on-device**: p95 de frame time bajo scroll sostenido debe mantenerse **< 16.67 ms** (presupuesto 60 Hz) y jank **< 5 %** en gama media.
- **P7 memoria plateau**: `ΔPSS` tras scroll sostenido debe estabilizarse (sin crecimiento lineal sin cota).
- **P8 huella WASM**: `layout_oracle.wasm` debe mantenerse **< 500 KB** sin WASI.

---

## 5. Comparativa head-to-head en Android (`PulseFeed 1000`)

Además de la suite interna `P1`–`P8`, `cli/bench-compare-android.sh` ejecuta la misma app de 1.000 tarjetas ricas en Android físico (Debug y Release `arm64-v8a`) midiendo **TTID + TTFD real (`ActivityTaskManager: Fully drawn`)**, **12 flings agresivos de `100 ms`** con **3 capturas mid-fling** para detectar blanking visual (`maxBlankBandPx`), `dumpsys gfxinfo` (HWUI) + `SchedulerBinding.addTimingsCallback` (Flutter Impeller), mutaciones en vivo (`5× Invertir + filtros`) y `meminfo` idle/post-carga.

- Proyecto reproducible completo (código fuente Elur/RN/Flutter, JSONs crudos y capturas mid-fling): [benchmarks/android-pulsefeed-1000/](../benchmarks/android-pulsefeed-1000/README.md) (hub público en [benchmarks/README.md](../benchmarks/README.md)).
- Reporte fechado (`v0.4.3` vs React Native `0.88.1` vs Flutter `3.47.0`): [docs/benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md](benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md).
