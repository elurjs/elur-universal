# Lista nativa on-device — stress + A/B nativo vs JS (ADR-0054)

- **Fecha**: 2026-09-21
- **Commit**: `aa64d3f` (incluye los fixes de esta sesión — ver abajo).
- **Entorno**: emulador `sdk_gphone64_x86_64`, Android 15 (API 35),
  EGL `emulation` (SwiftShader — rasterizado por CPU), build `debug`,
  engine **QuickJS-ng** (default del intent).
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

| Escenario | frames | janky | p50 | p90 | p99 |
| --- | --- | --- | --- | --- | --- |
| **Idle baseline** (sin tocar nada) | 154 | 76.6% | 40ms | 46ms | 65ms |
| Nativo — estrés completo | 408 | 76.5% | 46ms | 73ms | 101ms |
| Nativo — solo flings ×4 | 100 | 76.3% | 61ms | 77ms | 89ms |
| JS — estrés completo | 524 | 74.8% | 44ms | 65ms | 97ms |
| JS — solo flings ×4 | ~similar | ~75% | ~45ms | — | — |

**Lectura honesta**: el suelo del emulador es ~40ms/frame *sin hacer
nada* (SwiftShader rasteriza por CPU; `gpu percentile` reporta 4950ms
constante — métrica no interpretable). Ambos paths rinden **en el
baseline del emulador**: el overhead medible del framework es ≤6ms
mediana. Estas cifras no prueban nada sobre hardware real — para eso
hace falta el dispositivo físico + Perfetto (ver "pendiente").

## Hallazgos cualitativos (donde sí hay diferencia real)

| Observación | Nativo | JS |
| --- | --- | --- |
| Filas completas mid-flight | siempre (bind síncrono en UI) | sí en esta sesión — el pool estructural ya evita el blanco aquí |
| `vis` bajo congestión | correcto siempre (49-85 con filas #61-71) | **stale**: mostró `0-23` mostrando #179-189 bajo BURST — el scroll handling se encoló tras 300 updates |
| Dependencia de la cola JS en scroll | **ninguna** — scroll/bind/notify nativos | total — scroll event → JS → diff → ops → JNI |
| Animación de reorder/insert | ItemAnimator nativo (gratis) | salto instantáneo |

El blanco mid-flight del path JS (documentado en sesiones previas)
**no se reprodujo** en esta sesión — ADR-0053 ya lo mitiga bajo estas
condiciones. La diferencia que sí se observó es la **resistencia a la
congestión**: en nativo el scroll no compite con la cola JS, punto.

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

- **Dispositivo físico**: repetir esta tabla en el Xiaomi `charoite`
  de `2026-09-12-feed-stress-interactivo.md` — allí sí hay GPU real y
  las cifras de jank significan algo.
- **Perfetto/FrameTimeline**: separar UI-thread vs raster vs JNI por
  frame durante el fling.
- **A11y**: los hijos del RecyclerView no aparecen como nodos en el
  dump de uiautomator — gate de accesibilidad pendiente (ADR-0054).
