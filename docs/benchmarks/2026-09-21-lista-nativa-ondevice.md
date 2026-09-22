# Lista nativa on-device — stress + A/B nativo vs JS (ADR-0054)

- **Fecha**: 2026-09-21
- **Commit**: `aa64d3f` (incluye los fixes de esta sesión — ver abajo).
- **Entorno A (físico)**: Xiaomi/Redmi `charoite` (25100RA69G,
  MediaTek gama media), Android **16 (API 36)**, arm64-v8a, GPU real,
  1080×2392, display 60Hz, build `debug`, engine **QuickJS-ng**.
- **Entorno B (emulador)**: `sdk_gphone64_x86_64`, Android 15 (API 35),
  EGL `emulation` (SwiftShader — rasterizado por CPU), x86_64.
- **App**: `examples/feedstress` embebida en `elurApp.js` — feed de
  600→1600 items, filas template (`policy:"native"`), pump LIVE de
  likes, `+500`, `BURST×300`, navegación a detalle.
- **A/B**: el mismo build con `policy:"custom"` fuerza el path JS
  (ventana + pool estructural ADR-0033/0053) — misma app, mismo
  dispositivo, mismos gestos.

## Qué ejercita

| Área | Cómo |
| --- | --- |
| Diff nativo JS-side | `benchNativeList`: reverse n=1600 → 1599 `list-move` |
| Scroll físico | RecyclerView posee ventana/bind — cero ops por fila |
| Churn estructural | `+500` → `list-splice`; reverse → `list-move` por key |
| Updates por campo | pump LIVE → `list-update` por key → rebind parcial |
| Congestión de cola | `BURST×300` + fling simultáneo |
| Navegación | tap fila → `data.key` → detalle → atrás |

## Coste JS por op — `bun run bench` (commit aa64d3f, linux/x64, 3 runs)

| benchmark | quickjs | hermes |
|---|---|---|
| diff-reverse-n1600 (path JS) | 52.6 µs/op | 19.4 µs/op |
| **natlist-reverse-n1600** | **50.0 µs/op** | **18.9 µs/op** |
| encode-ops-m500 | 14.7 µs/op | 20.9 µs/op |

Paridad total: el path nativo cuesta lo mismo que el diff JS *en CPU*,
pero cada `list-move` son ~20 bytes de payload vs un subárbol de ops
por fila — y **durante el scroll el nativo emite 0 ops** (la ventana
no pasa por JS).

**Regresión encontrada y corregida en esta sesión**: la primera
implementación re-simulaba posiciones con `indexOf`+`splice` por op →
`natlist-reverse-n1600` = **263.6 µs/op** (5.3× peor). `diffKeyed` ya
calculaba esas posiciones en su treap — ahora las emite como
`oldIndex`/`newIndex` y el espejo de keys se asigna una vez al final.

## On-device — `dumpsys gfxinfo framestats`

### Hardware real — Redmi `charoite` (Android 16, GPU real)

| Escenario | frames | janky | p50 | p90 | p99 | GPU p50/p99 |
| --- | --- | --- | --- | --- | --- | --- |
| Idle baseline | 598 | **0.00%** | 17ms | 25ms | 34ms | 3ms/— |
| **Nativo — estrés completo** | 972 | **0.00%** | **8ms** | 13ms | 17ms | 2ms/5ms |
| **JS — estrés completo** | 1534 | **0.00%** | **9ms** | 13ms | 16ms | 2ms/6ms |

Protocolo idéntico en ambos: 5 flings largos + `+500` (600→1100) +
`BURST×300` + 2 flings duros + fling de vuelta + navegación a
detalle. **Cero frames perdidos en los dos paths** — p99 ≤ 17ms, en
el límite del vsync de 60Hz (16.6ms). La app reporta ~40fps propios
durante el churn (su contador mide frames que ella agenda, no vsync).

### Emulador SwiftShader (solo como referencia — no vale para claims)

| Escenario | frames | janky | p50 | p90 | p99 |
| --- | --- | --- | --- | --- | --- |
| Idle baseline | 154 | 76.6% | 40ms | 46ms | 65ms |
| Nativo — estrés completo | 408 | 76.5% | 46ms | 73ms | 101ms |
| JS — estrés completo | 524 | 74.8% | 44ms | 65ms | 97ms |

El suelo del emulador es ~40ms/frame *sin hacer nada* (SwiftShader
rasteriza por CPU). Ambos paths quedan en el baseline — las cifras
del emulador no prueban nada sobre producción; las del Redmi sí.

## Hallazgos cualitativos (donde sí hay diferencia real)

| Observación | Nativo | JS |
| --- | --- | --- |
| Filas completas mid-flight | siempre (bind síncrono en UI) | sí — el pool estructural evita el blanco en ambos dispositivos |
| `vis` bajo congestión | correcto siempre (49-85 con #61-71; 128-163 con #141-150) | **stale en AMBOS dispositivos**: `0-23` mostrando #179-189 (emulador) y #298-307 (Redmi) bajo BURST — el scroll handling se encola tras los updates |
| Dependencia de la cola JS en scroll | **ninguna** — scroll/bind/notify nativos | total — scroll event → JS → diff → ops → JNI |
| Animación de reorder/insert | ItemAnimator nativo (gratis) | salto instantáneo |
| Jank medido (Redmi) | 0.00% | 0.00% |

Lectura: en hardware real **los dos paths llegan a 0% jank** — la CPU
del Redmi procesa el pipeline JS entero dentro del vsync. La
diferencia observable es la **resistencia a la congestión**: el `vis`
stale del path JS bajo BURST se reproduce en ambos dispositivos y es
el síntoma visible de que el scroll depende de la cola JS. Hoy la
cola se vacía a tiempo en este workload; bajo una app real (más JS
por frame) ese margen desaparece — en nativo el margen no existe
porque el scroll no pasa por JS. El blanco mid-flight del path JS
documentado en sesiones previas no se reprodujo (ADR-0053 ya lo
mitiga en este workload).

## Fixes aplicados en esta sesión (commit aa64d3f)

1. **O(n²)→O(n)** en el diff nativo (arriba).
2. **Rebind quirúrgico**: cada bind declara los campos que lee;
   `list-update` solo re-corre los binds del patch — antes un tick de
   `likes` re-bindeaba la fila entera (imagen incluida).
3. **`supportsChangeAnimations=false`**: `notifyItemChanged` disparaba
   el fade "change" de ~250ms por cada update — semánticamente
   incorrecto para datos por campo. Insert/remove/move siguen animados.
4. **Remeasure guard**: el cache-hit de imagen llamaba
   `requestLeafRemeasure(pseudoId)` → post+JNI a un nodo Yoga
   inexistente; ahora solo `id >= 0` (igual que el path async).

## Pendiente (medición honesta)

- **Perfetto/FrameTimeline**: separar UI-thread vs raster vs JNI por
  frame durante el fling — gfxinfo da el agregado, no la composición.
- **Carga JS adversa**: el claim "el scroll no depende de JS" se
  probaría definitivo con un workload que sature el hilo JS (worklets
  + loader pesado simultáneos al fling) — aquí la cola se vació a
  tiempo en ambos paths.
- **A11y**: los hijos del RecyclerView no aparecen como nodos en el
  dump de uiautomator — gate de accesibilidad pendiente (ADR-0054).
