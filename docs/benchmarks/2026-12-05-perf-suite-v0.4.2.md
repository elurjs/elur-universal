# Elur Universal `v0.4.2` — Reporte Oficial de Performance (`P1`–`P8`)

- **Versión / commit**: `0.4.2` (`ffcf103`, Taffy 0.14 unificado sin Meta Yoga)
- **Fecha**: `2026-12-05`
- **Protocolo**: [`docs/PERFORMANCE-SUITE.md`](../PERFORMANCE-SUITE.md)
- **Evidencia cruda**: [`docs/benchmarks/raw/2026-12-05-perf-v0.4.2/`](raw/2026-12-05-perf-v0.4.2/) (`linux-perf.json`, `android-perf.json`, `windows-perf.json`, `p1-js-runtime/`, `android-raw/`)

---

## 1. Entornos de medición

| Plataforma | Hardware / VM | OS / Runtime | Condición |
| --- | --- | --- | --- |
| **Linux x64** | AMD Ryzen 7 7730U (8c/16t), 38.52 GB RAM | Ubuntu Linux 6.8 (X11 `:0`), GTK4 + QuickJS-ng `0.17.0` + Hermes V1 (`HBC 99`) + Bun `1.3.8` | Bare-metal |
| **Android físico** | **Xiaomi Redmi Note 15** (`25100RA69G`, `charoite_global`), SoC MediaTek **`mt6789`** (Helio G99, gama media), 7.47 GB RAM, `1080×2392` @ 450 dpi | Android 16 (API 36), APK debug `com.elur.universal.dev` con Taffy 0.14 (`libelur-bridge.so` + `libelur-bridge-hermes.so`) | Dispositivo físico USB (cargando; energía `µAh` no aplicable) |
| **Windows 11** | VM VirtualBox (4 vCPU sobre Ryzen 7 7730U, 7.98 GB RAM) | Microsoft Windows 11 Pro (`10.0.26300`), WinUI 3 (`elur-windows.exe` + Taffy 0.14) | **VM VirtualBox** (etiquetado explícitamente) |

---

## 2. Resumen ejecutivo multiplataforma

| Dominio | Métrica clave | Linux x64 (bare-metal) | Android físico (Redmi Note 15) | Windows 11 Pro (VM VirtualBox) |
| --- | --- | --- | --- | --- |
| **Cold Start** | p50 (N=5) | **269.4 ms** (TTFF GTK4) | **602.0 ms** (Hermes HBC) / **615.0 ms** (QuickJS) | **490.8 ms** (WinUI 3 + UIA) |
| **Warm Start** | p50 (N=5) | — | **124.0 ms** (min 118 ms) | — |
| **JS App Init (on-device)** | `elurApp` eval | — | **7.07 ms** (Hermes HBC) vs **145.47 ms** (QuickJS src) | `eval app 1` (`hostInit ok`) |
| **Frame Pacing (10 swipes)** | Jank % · p50 / p95 | — | **0.0 % jank** (1.118–1.156 frames) · **8.0 / 16.0 ms** | — |
| **Memoria** | Residente / Privada | **75.5 MB PSS** (147.6 MB RSS) | **14.9–20.8 MB Native Heap** (151.7 MB PSS post-scroll) | **17.95 MB PrivateBytes** (64.24 MB WorkingSet) |
| **Taffy 0.14 (1.000 Grid)** | p50 | **5.87 ms** WASM (**170.6k nodos/s**) · **5.51 ms** CLI | Enlazado estáticamente (`arm64-v8a`) | **36.14 ms** CLI subprocess Win32 |
| **Deriva CLI ↔ WASM** | 43 casos (31 L1 + 12 Grid) | **0.000 px** | — | — |
| **Binario del host** | Tamaño en disco | **9.40 MB** (`elur-linux`) | **3.20 MB** (`libelur-bridge-hermes.so`) / **4.05 MB** (`libelur-bridge.so`) | **2.13 MB** (`elur-windows.exe`) |

---

## 3. Resultados detallados (`P1`–`P8`)

### P1 — Runtime JS DOM-free (Linux x64, N=5 réplicas alternadas)

Mide el coste puro en JS del reconciler keyed diff, transporte binario ABI 11, parseo de envelope y router `matchUrl` (fuente: [`p1-js-runtime/bench-report.md`](raw/2026-12-05-perf-v0.4.2/p1-js-runtime/bench-report.md)):

| Benchmark | QuickJS-ng `0.17.0` (source) | Hermes V1 (`HBC 99`) | Factor Hermes / QuickJS |
| --- | --- | --- | --- |
| `diff-refresh-n400` | `12.00 µs/item` | **`6.00 µs/item`** | **2.0×** |
| `diff-reverse-n200` (199 ops/upd) | `32.00 µs/item` | **`7.00 µs/item`** | **4.6×** |
| `diff-reverse-n1600` (1.599 ops/upd) | `107.50 µs/item` | **`10.25 µs/item`** | **10.5×** |
| `natlist-reverse-n1600` (1.599 ops/upd) | `90.00 µs/item` | **`10.50 µs/item`** | **8.6×** |
| `encode-ops-m500` (ABI binario) | **`6.50 µs/op`** | `8.90 µs/op` | 0.73× |
| `envelope-parse` | `1.80 µs/op` | **`1.00 µs/op`** | **1.8×** |
| `router-match` | `3.80 µs/op` | **`2.40 µs/op`** | **1.6×** |

---

### P2 — Motor de Layout Taffy 0.14 (Linux x64 Native CLI, WASM 426 KB & Windows 11 x64)

| Workload | Backend | N | Min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Throughput |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Corpus completo (43 casos: 31 L1 + 12 Grid)** | WASM (`layout_oracle.wasm`) | 20 | 0.920 | **1.049** | 1.304 | 1.542 | ~41.000 casos/s |
| **1.000 celdas CSS Grid (`repeat(10, 1fr)`)** | WASM (`layout_oracle.wasm`) | 30 | 5.131 | **5.866** | 6.937 | 7.354 | **170.644 nodos/s** |
| **1.000 nodos Flex anidados (100×10)** | WASM (`layout_oracle.wasm`) | 30 | 3.749 | **3.991** | 4.601 | 4.657 | **250.814 nodos/s** |
| **1.000 celdas CSS Grid** | Linux CLI subprocess | 10 | 5.024 | **5.507** | 7.355 | 7.355 | incl. `fork+exec` |
| **1.000 nodos Flex anidados** | Linux CLI subprocess | 10 | 4.282 | **4.617** | 5.630 | 5.630 | incl. `fork+exec` |
| **1.000 celdas CSS Grid** | Windows 11 VM CLI subprocess | 10 | 34.183 | **36.144** | 39.626 | 39.626 | incl. `CreateProcess` Win32 |
| **1.000 nodos Flex anidados** | Windows 11 VM CLI subprocess | 10 | 35.848 | **36.214** | 39.153 | 39.153 | incl. `CreateProcess` Win32 |

- **Deriva máxima CLI ↔ WASM en los 43 casos**: **`0.000 px`**.

---

### P3 — Pipeline SDUI / A2UI AI-Native (Linux x64)

| Operación | N | Min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Throughput |
| --- | --- | --- | --- | --- | --- | --- |
| **Ed25519 Crypto v2 Sign** (JCS RFC 8785) | 100 | 0.083 | **0.099** | 0.168 | 0.197 | **10.101 ops/s** |
| **Ed25519 Crypto v2 Verify** (JCS RFC 8785) | 100 | 0.116 | **0.130** | 0.203 | 0.315 | **7.692 ops/s** |
| **`updateDataModel` O(1) — 100 campos** | 50 | 0.003 | **0.009** | 0.019 | 0.024 | O(1) |
| **`updateDataModel` O(1) — 1.000 campos** | 50 | 0.001 | **0.002** | 0.005 | 0.006 | O(1) |
| **`updateDataModel` O(1) — 10.000 campos** | 50 | 0.001 | **0.002** | 0.004 | 0.020 | **O(1) confirmado** |
| **`compileSduiSchema` (OpenAI strict)** | 30 | 0.108 | **0.124** | 0.192 | 0.217 | — |
| **`compileSduiSchema` (Gemini / Anthropic)** | 30 | 0.042 / 0.059 | **0.069 / 0.069** | 0.142 / 0.092 | 1.966 / 0.105 | — |
| **`compileSduiSchema` (GBNF)** | 30 | 0.007 | **0.012** | 0.018 | 0.024 | — |
| **Bucle `sdui_verify` completo** (IR→Taffy WASM + layout + WCAG AA + SVG) | 30 | 0.660 | **0.742** | 0.872 | 1.147 | **~1.348 verificaciones/s** |
| **Gateway HTTP `POST /serve` (`@elurjs/sdui-server` TS)** | 200 | 0.430 | **0.536** | 0.970 | 1.912 | **1.590 req/s** |
| **Gateway HTTP `POST /serve` (`elur-sdui-server` Python)** | 200 | 0.330 | **0.392** | 0.498 | 0.884 | **2.354 req/s** |

*(Nota: la optimización de `Connection: close` detectada durante esta suite en `server-sdks/python/elur_sdui_server/gateway.py` elevó el throughput HTTP secuencial de Python de 24 req/s a **2.354 req/s**.)*

---

### P4 — Hosts Desktop Nativos (Linux GTK4 & Windows 11 WinUI 3)

| Métrica (N=5 réplicas frías) | Linux GTK4 (`elur-linux`, X11 bare-metal) | Windows 11 WinUI 3 (`elur-windows.exe`, VM VirtualBox) |
| --- | --- | --- |
| **Cold Start (TTFF / UIA Ready)** | **269.4 ms p50** (min 231.2 · p95 339.6) | **490.8 ms p50** (min 458.1 · max 1.793,6 en 1.ª carga de DLLs WinAppSDK) |
| **Memoria Privada / PSS** | **75.48 MB PSS** (min 69.37 · p95 76.27) | **17.95 MB PrivateBytes** (min 17.71 · max 18.03) |
| **Memoria Residente (RSS / WorkingSet)** | **147.62 MB RSS** (min 140.90 · p95 148.54) | **64.24 MB WorkingSet** (min 64.14 · max 64.98) |
| **CPU Time / Handles** | — | **296.9 ms CPU p50** · **655 handles** |
| **Verificación funcional (`Principle #1`)** | `[rect] id=2..26` layout completo emitido | 5/5 corridas con `bootstrap hr=0x0`, `eval signals 1`, `eval app 1`, `hostInit ok` |

---

### P5, P6 y P7 — Android Físico (Xiaomi Redmi Note 15 `25100RA69G`, MediaTek `mt6789`, Android 16 / API 36)

#### P5 — Startup On-Device (N=5 réplicas alternadas, APK debug `v0.4.2` con Taffy 0.14)

| Modo / Motor | N | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) | `elurSignals` + `elurApp` eval (`logcat`) |
| --- | --- | --- | --- | --- | --- | --- |
| **Cold Start — Hermes V1 (`hermes-hbc`, HBC 99)** | 5 | 584 | **602** | 639 | 639 | **`0.36 ms + 7.07 ms` (total init `7.11 ms`)** |
| **Cold Start — QuickJS-ng (`source`)** | 5 | 584 | **615** | 637 | 637 | `5.75 ms + 145.47 ms` |
| **Warm Start — QuickJS-ng** | 5 | 118 | **124** | 156 | 156 | — |

#### P6 — Frame Pacing & Jank bajo Scroll Sostenido (10 swipes idénticos `540,1850→540,550`, 250 ms)

| Motor (Taffy 0.14) | Frames totales | Janky frames | **Jank %** | **p50 (ms)** | **p90 (ms)** | **p95 (ms)** | **p99 (ms)** | Presupuesto 60 Hz (16.67 ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **QuickJS-ng** | 1.118 | **0** | **0.0 %** | **8.0** | **13.0** | **16.0** | 24.0 | **PASS** (`p95 < 16.67 ms`) |
| **Hermes V1 (HBC 99)** | 1.156 | **0** | **0.0 %** | **8.0** | **13.0** | **16.0** | 25.0 | **PASS** (`p95 < 16.67 ms`) |

- Métrica interna de host (`ElurMetrics` en Hermes V1): `1.200 commits / 2.470 ops` aplicados en `665.4 ms` totales (**~0.55 ms promedio por commit** en hardware gama media).

#### P7 — Memoria On-Device (`dumpsys meminfo`, idle vs post-scroll sostenido)

| Motor | Estado | Total PSS (MB) | Native Heap (MB) | Dalvik/ART Heap (MB) | GL/EGL mtrack (MB) | ΔPSS post-scroll |
| --- | --- | --- | --- | --- | --- | --- |
| **QuickJS-ng** | Idle | 173.96 | 17.23 | 7.77 | 80.11 | — |
| **QuickJS-ng** | Post-scroll (10 swipes) | **155.46** | 23.64 | 10.86 | 44.11 | **-18.50 MB** (sin fuga) |
| **Hermes V1 (HBC 99)** | Idle | 173.68 | **14.88** | 8.43 | 75.86 | — |
| **Hermes V1 (HBC 99)** | Post-scroll (10 swipes) | **151.71** | **20.82** | 8.88 | 40.36 | **-21.97 MB** (sin fuga) |

*(Nota: APK compilado en `debug` con símbolos y todas las libs incluidas; un build `release` + ABI split `arm64-v8a` reduce significativamente el PSS de código y el tamaño del APK. Al estar conectado por USB cargando, la medición de descarga en `µAh` se realiza por separado vía WiFi con `cli/run-energy.sh`.)*

---

### P8 — Huella de Artefactos y Binarios (`v0.4.2`)

| Artefacto | Plataforma | Tamaño exacto |
| --- | --- | --- |
| `layout_oracle.wasm` (Taffy 0.14, sin WASI) | Universal (Web / Node / Bun / Deno / Workers) | **425.7 KB** |
| `@elurjs/sdui-server` (`dist/index.mjs`) | Universal Server JS/TS | **451.2 KB** |
| `layout_oracle.exe` | Windows x64 | **465.0 KB** |
| `layout_oracle` (`darwin-arm64` / `darwin-x64` / `linux-x64`) | macOS / Linux | **570.3 KB / 629.7 KB / 669.6 KB** |
| `elur-windows.exe` (+ `Microsoft.WindowsAppRuntime.Bootstrap.dll`) | Windows x64 (WinUI 3 + QuickJS-ng + Taffy) | **2.13 MB** (+ **384.8 KB**) |
| `elur-linux` | Linux x64 (GTK4 + QuickJS-ng + Taffy) | **9.40 MB** |
| `libelur-bridge-hermes.so` (`arm64-v8a`, debug) | Android (Hermes + Taffy) | **3.20 MB** (+ `libhermesvm.so` **2.57 MB**) |
| `libelur-bridge.so` (`arm64-v8a`, debug) | Android (QuickJS-ng + Taffy) | **4.05 MB** |
| `app-debug.apk` (multi-ABI `arm64-v8a` + `x86_64`, incluye Skia opt-in + ambos engines) | Android Debug | **27.82 MB** |
