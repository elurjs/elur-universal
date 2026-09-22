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
- **A/B**: se intentó `policy:"custom"` para forzar el path JS —
  **inválido**: el procedimiento (`gen:all` + Gradle) no reconstruye el
  bundle de la app ni verifica qué política llevaba el APK instalado.
  Las filas "JS" de abajo pueden ser el mismo path nativo. Ver Errata.

## Errata 2026-09-22 (auditoría §12.3, commit `e12198b`)

La auditoría posterior reproduce fallos que invalidan parte de las
conclusiones. Las mediciones quedan como registro; las interpretaciones
corregidas:

1. **El reorder nativo era incorrecto.** `natlist-reverse` medía un
   diff que emite índices inválidos (caso mínimo n=6 → `from=6`; 73/300
   permutaciones aleatorias terminan en orden erróneo — U02). Los µs
   miden velocidad de una implementación que no preserva el orden.
   Re-medir tras el fix.
2. **"µs/op" es µs/item.** El bench divide por `iter*N`; 50 µs/item ×1600
   ≈ 80 ms por reversa completa — no 50 µs totales.
3. **"~20 bytes vs un subárbol por fila" es falso.** `list-move` y
   `move-child` (el path JS) ocupan 13 bytes cada uno; un reorder JS no
   emite subárboles.
4. **"Rebind quirúrgico" solo existe en el host.** El transporte envía el
   snapshot completo de fields por cada `list-update` — un tick de `likes`
   sigue serializando `img` (U05). El ahorro real fue omitir la animación
   "change" y no re-asignar bindings en el View.
5. **El A/B nativo/JS no está verificado** (ver nota de A/B arriba — U13).
   Las dos filas "0% jank" pueden medir el mismo path dos veces.
6. **`vis` stale no demuestra congestión de cola.** Existe una causa
   alternativa confirmada en código: RecyclerView y el ScrollView ancestro
   escriben el mismo signal `scrollFeed` (U08) — falta la traza que
   discrimine.
7. **`Janky frames: 0` de gfxinfo ≠ certificación.** Es la heurística de
   gfxinfo sobre framestats, sin Perfetto/FrameTimeline ni presupuesto por
   fase; y el "idle baseline" no era idle (barra animando width).
8. **"O(n)" del fix era O(n log n)** (treap) — y el espejo de keys no era
   el único defecto: ver punto 1.

Queda pendiente re-ejecutar todo el protocolo tras cerrar U02/U05/U08/U13
con el procedimiento de medición corregido (auditoría §12.3-U14).

## Qué ejercita

| Área | Cómo |
| --- | --- |
| Diff nativo JS-side | `benchNativeList`: reverse n=1600 → 1599 `list-move` |
| Scroll físico | RecyclerView posee ventana/bind — cero ops por fila |
| Churn estructural | `+500` → `list-splice`; reverse → `list-move` por key |
| Updates por campo | pump LIVE → `list-update` con snapshot completo → rebind host solo de binds afectados |
| Congestión de cola | `BURST×300` + fling simultáneo |
| Navegación | tap fila → `data.key` → detalle → atrás |

## Coste JS por op — `bun run bench` (commit aa64d3f, linux/x64, 3 runs)

| benchmark | quickjs | hermes |
|---|---|---|
| diff-reverse-n1600 (path JS) | 52.6 µs/op | 19.4 µs/op |
| **natlist-reverse-n1600** | **50.0 µs/op** | **18.9 µs/op** |
| encode-ops-m500 | 14.7 µs/op | 20.9 µs/op |

Coste de CPU equivalente al diff JS *en este benchmark* — sin ventaja
de payload (ambas ops de move son 13 bytes; errata 3). La ventaja real
del nativo es que **durante el scroll emite 0 ops** (la ventana no pasa
por JS). Los índices emitidos eran incorrectos (errata 1): este número
mide una implementación que no preserva orden.

**Regresión encontrada y corregida en esta sesión**: la primera
implementación re-simulaba posiciones con `indexOf`+`splice` por op →
`natlist-reverse-n1600` = **263.6 µs/item** (5.3× peor). `diffKeyed` ya
calculaba esas posiciones en su treap — ahora las emite como
`oldIndex`/`newIndex` y el espejo de keys se asigna una vez al final.
*Post-data 2026-09-22: los índices que el treap emite son inválidos en
reorders (errata 1) — el fix de velocidad queda, el de corrección no.*

## On-device — `dumpsys gfxinfo framestats`

### Hardware real — Redmi `charoite` (Android 16, GPU real)

| Escenario | frames | janky | p50 | p90 | p99 | GPU p50/p99 |
| --- | --- | --- | --- | --- | --- | --- |
| Idle baseline | 598 | **0.00%** | 17ms | 25ms | 34ms | 3ms/— |
| **Nativo — estrés completo** | 972 | **0.00%** | **8ms** | 13ms | 17ms | 2ms/5ms |
| **JS — estrés completo** | 1534 | **0.00%** | **9ms** | 13ms | 16ms | 2ms/6ms |

Protocolo idéntico en ambos: 5 flings largos + `+500` (600→1100) +
`BURST×300` + 2 flings duros + fling de vuelta + navegación a
detalle. `gfxinfo` reporta **0% janky frames en los dos paths** bajo su
heurística (errata 7) — p99 ≤ 17ms, en el límite del vsync de 60Hz
(16.6ms). La app reporta ~40fps propios durante el churn (su contador
mide frames que ella agenda, no vsync). El A/B no está verificado
(errata 5): tratar ambas filas como una sola medición del build nativo.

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
| `vis` bajo congestión | correcto siempre (49-85 con #61-71; 128-163 con #141-150) | **stale en AMBOS dispositivos**: `0-23` mostrando #179-189 (emulador) y #298-307 (Redmi) bajo BURST — causa no demostrada: congestión de cola *o* doble productor de scroll (RecyclerView y ScrollView ancestro escriben el mismo signal, U08) |
| Dependencia de la cola JS en scroll | **ninguna** — scroll/bind/notify nativos | total — scroll event → JS → diff → ops → JNI |
| Animación de reorder/insert | ItemAnimator nativo (gratis) | salto instantáneo |
| Jank medido (Redmi) | 0.00% | 0.00% |

Lectura corregida: en hardware real **ambas mediciones dan 0% jank**,
pero el A/B no verificó que el APK llevara la política alterna (errata
5) — la comparativa nativo-vs-JS on-device sigue abierta. El `vis`
stale observado tiene dos causas candidatas sin discriminar (errata 6).
Lo que sí sostiene la diferencia estructural: en el path nativo el
scroll/bind/notify no transita la cola JS *por construcción* — eso es
verdadero independientemente de la medición, pero su beneficio visible
en este workload no está demostrado.

## Fixes aplicados en esta sesión (commit aa64d3f)

1. **O(n²)→O(n log n)** en el diff nativo (arriba) — velocidad
   recuperada, orden aún incorrecto (errata 1).
2. **Rebind por campos en el host**: cada bind declara los campos que
   lee y `list-update` solo re-corre esos binds en el View — pero el
   wire sigue llevando el snapshot completo de fields (errata 4); el
   ahorro real es no re-asignar la imagen ni disparar animación.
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
