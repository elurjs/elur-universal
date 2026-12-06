# Elur Universal — Public Reproducible Benchmarks

Este directorio es el hub oficial de **benchmarks públicos y reproducibles** de Elur Universal. Cada benchmark incluye el código fuente completo de todas las implementaciones comparadas, el arnés de ejecución, los resultados crudos en JSON y capturas verificables on-device.

> Los protocolos normativos y reportes históricos fechados siguen en [`docs/PERFORMANCE-SUITE.md`](../docs/PERFORMANCE-SUITE.md) y [`docs/benchmarks/`](../docs/benchmarks/). Este directorio (`benchmarks/`) concentra los **proyectos ejecutables y la evidencia pública** de cada nuevo benchmark.

## Catálogo vigente

| Benchmark | Alcance | Plataformas / Frameworks | Resultados y código |
| --- | --- | --- | --- |
| [**`android-pulsefeed-1000/`**](./android-pulsefeed-1000/README.md) | App realista de 1.000 tarjetas ricas con scroll agresivo (`100 ms`), detección visual de blanking, TTFD real (`Fully drawn`), mutación en vivo de 1.000 ítems, memoria PSS/Native Heap y APK `arm64-v8a` | **Elur `0.4.3`** *(Hermes HBC 99 + `RecyclerView` + Taffy, 0 Skia)* vs **React Native `0.88.1`** *(Fabric + Hermes)* vs **Flutter `3.47.0`** *(Impeller + Dart AOT/JIT)* — Debug & Release en Xiaomi Redmi Note 15 (Helio G99, Android 16) | [README + Capturas](./android-pulsefeed-1000/README.md) · [Elur](./android-pulsefeed-1000/elur/src/app.ts) · [RN](./android-pulsefeed-1000/react-native/App.tsx) · [Flutter](./android-pulsefeed-1000/flutter/lib/main.dart) · [JSON](./android-pulsefeed-1000/results/2026-12-05-redmi-note-15-v0.4.3/) |
| [**`sdui-maintenance-bench.mjs`**](./sdui-maintenance-bench.mjs) | Benchmark de mantenimiento iterativo SDUI/A2UI (12 escenarios) | Node / Bun | `bun run bench:sdui-maintenance` |
| **Suite canónica `P1`–`P8`** | Layout Taffy WASM, SDUI crypto/gateway, Linux GTK4, Android físico y Windows 11 WinUI 3 | Multiplataforma | [`docs/PERFORMANCE-SUITE.md`](../docs/PERFORMANCE-SUITE.md) · [`2026-12-05-perf-suite-v0.4.2.md`](../docs/benchmarks/2026-12-05-perf-suite-v0.4.2.md) |

## Convención para añadir nuevos benchmarks

Cada nuevo benchmark vive en su propia subcarpeta `benchmarks/<plataforma>-<nombre>/` con:

1. `README.md` con tabla de resultados finales, metodología, hardware exacto y comandos de reproducción.
2. Subcarpetas limpias por implementación (`elur/`, `react-native/`, `flutter/`, etc.) — solo código fuente y manifiestos (sin `node_modules/`, `build/` ni `.gradle/`).
3. `results/<fecha>-<dispositivo>-<version>/` con los JSON crudos (`*.json`) y capturas visuales clave (`screenshots/*.png`).
