# Lista nativa on-device — stress + A/B nativo vs JS (ADR-0054)

- **Fecha original**: 2026-09-21 · **Re-medido**: 2026-09-24 (U14, ADR-0068)
- **Commit de la re-medición**: `bc80afd`
- **Entorno de re-medición**: `sdk_gphone64_x86_64`, Android 15 (API 35),
  EGL `emulation` (SwiftShader — rasterizado por CPU), x86_64,
  1080×2400 @420dpi, build `debug`, engine **QuickJS-ng**.
  **No hay hardware físico en la re-medición** — el Redmi `charoite` de
  la sesión original no estuvo disponible; las cifras de emulador son
  evidencia **relativa entre carriles**, no de producción.
- **Artefacto fijo**: APK `app-debug.apk` sha256
  `23fc4e937f191ec75806d977e432cec240f48fd35ff8ffc27a83d03242932f9a`,
  asset `elurApp.js` sha256 `abfdb83f825492c0f1ee064f24979870e1758b3c07eb59aea21d0a02b3cc7fd2`,
  manifest `build=ffe197c8` (fp por sesión: `fp=ffe197c8`).

## Errata 2026-09-22 (auditoría §12.3, commit `e12198b`)

Las mediciones originales quedan abajo como registro; **no sustentan
los claims con que se publicaron**:

1. **El reorder nativo era incorrecto.** `natlist-reverse` medía un
   diff que emite índices inválidos (caso mínimo n=6 → `from=6`; 73/300
   permutaciones aleatorias terminan en orden erróneo — U02). Los µs
   miden velocidad de una implementación que no preserva el orden.
2. **"µs/op" es µs/item.** El bench dividía por `iter*N`; 50 µs/item
   ×1600 ≈ 80 ms por reversa completa — no 50 µs totales.
3. **"~20 bytes vs un subárbol por fila" es falso.** `list-move` y
   `move-child` (el path JS) ocupan 13 bytes cada uno; un reorder JS no
   emite subárboles.
4. **"Rebind quirúrgico" solo existe en el host.** El transporte enviaba
   el snapshot completo de fields por cada `list-update` (corregido en
   U05/ADR-0060 — ahora el patch lleva solo campos cambiados).
5. **El A/B nativo/JS no estaba verificado.** Además del procedimiento
   que no reconstruía el bundle, `-e` manda *strings*: `getBooleanExtra`
   ante un extra no-booleano devuelve el **default** — ambos carriles
   corrían con el mismo `nativeList` resuelto. Y `onNewIntent` solo
   relanzaba por `asset`/`engine`: un flip de toggle sobre sesión viva
   se tragaba el extra. La evidencia de carril ahora es caps= +
   `[natlist] attach` + toggles resueltos (ADR-0068).
6. **`vis` stale no demuestra congestión de cola.** Causa alternativa
   confirmada en código: doble productor de scroll (U08, cerrado).
7. **`Janky frames: 0` de gfxinfo ≠ certificación.** Heurística agregada
   sin FrameTimeline ni presupuesto por fase; el "idle baseline" no era
   idle (barra animando width cada callback).
8. **"O(n)" del fix era O(n log n)** (treap).
9. **La fila feedstress era inelegible para la plantilla nativa**
   (`backgroundColor` por signal): el carril "nativo" caía a JS con un
   warning que nadie leía. La elegibilidad se corrigió en U14 — las keys
   visuales viajan por `applyRowStyles`; solo las estructurales fuera
   del mini-flex declaran inelegibilidad.

## Protocolo corregido (U14 / ADR-0068)

**CLI (`bun cli/run-bench.mjs`)**: commit + fecha + host + `Bun.version`
+ sha256 del set de módulos generados; ≥3 réplicas **alternadas** por
benchmark; warmup emitido como `*-warmup`, conservado en raw JSON y
excluido de median/min/max; **gate de correctness**: las ops emitidas se
aplican a un shadow del orden del modelo y el orden final se compara —
divergencia → `BENCH-FAIL` y la corrida no produce muestra. Métricas:
`µs/op` (DisplayOp emitida) y `µs/item` (ítem del workload), separadas.

**On-device (`cli/run-device-ab.sh`)**: mismo APK/engine/asset para
ambos carriles; estado inicial = force-stop → cold start; escenario fijo
= settle 4s + 8 swipes idénticos `540,1800→540,700` (250ms, 0.6s entre
swipes) + settle 2s; carril verificado por `caps=…nativeList`,
`[natlist] attach` y `[elur] toggles nativeList=…`; réplica cuya
evidencia no coincide con lo pedido → descartada y reintentada.
Extras con `--ez` (booleano real).

**Qué NO mide esta revisión**: apply/presentación por fase (Perfetto),
consumo de CPU del hilo JS, energía, startup de engine, memoria retenida
por pantallas, ni nada en hardware de producción. `gfxinfo` es
agregado de heurística — la evidencia de presentación por frame está en
`framestats.csv` del raw. Nada de convertir latencia en "FPS".

## Coste JS por op — `bun cli/run-bench.mjs` (commit `bc80afd`, linux/x64, 3 réplicas alternadas, correctness OK)

| benchmark | quickjs | hermes |
| --- | --- | --- |
| diff-refresh-n400 | 26.0 µs/op · 26.0 µs/item | 14.5 µs/op · 14.5 µs/item |
| diff-reverse-n1600 (1599 ops/update) | 169.9 µs/op · 169.8 µs/item | 17.8 µs/op · 17.8 µs/item |
| diff-reverse-n200 (199 ops/update) | 44.7 µs/op · 44.5 µs/item | 11.6 µs/op · 11.5 µs/item |
| encode-ops-m500 | 11.0 µs/op · 11.0 µs/item | 13.6 µs/op · 13.6 µs/item |
| envelope-parse | 2.8 µs/op · 2.8 µs/item | 2.0 µs/op · 2.0 µs/item |
| natlist-reverse-n1600 (1599 ops/update) | 156.8 µs/op · 156.8 µs/item | 18.4 µs/op · 18.4 µs/item |
| router-match | 6.0 µs/op · 6.0 µs/item | 4.4 µs/op · 4.4 µs/item |

Lectura honesta:

- El orden final del reverse fue **verificado correcto** en ambos paths
  (JS `move-child` y nativo `list-move`) — el gate habría descartado la
  corrida si no.
- El reverse de 1600 ítems emite ~1599 ops en ambos carriles — una
  reversa completa cuesta ~272ms en QuickJS y ~28ms en Hermes en este
  host (mediana × ops). `natlist` no es más barato en CPU de diff: su
  ventaja estructural es no transitar la cola JS *durante el scroll*.
- La varianza entre corridas del host es alta (el emulador convive en
  la misma máquina) — tratar las medianas como orden de magnitud.
- Raw: `generated/bench/bench-report.json` (muestras + warmup +
  `correctnessFails` + `modulesSha256`).

## On-device A/B verificado — emulador, 3 réplicas alternadas por carril

Feed `elurApp.js` (600 ítems, pump LIVE, scroll físico). Carril
verificado por sesión en cada réplica (`caps=` + `[natlist] attach` +
toggles log). Raw en `docs/benchmarks/raw/2026-09-24-ab-nativeList/`.

| carril | réplica | frames | janky | p50 | p90 | p99 | deadline missed | native heap |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| native | r1 | 761 | 1.05% | 17ms | 22ms | 27ms | 8 | 25.4MB |
| native | r2 | 801 | 1.00% | 16ms | 23ms | 31ms | 8 | 24.7MB |
| native | r3 | 804 | 0.87% | 21ms | 23ms | 31ms | 7 | 25.1MB |
| js | r1 | 781 | 2.18% | 16ms | 25ms | 77ms | 17 | 29.8MB |
| js | r2 | 804 | 1.74% | 16ms | 20ms | 32ms | 14 | 29.0MB |
| js | r3 | 789 | 2.15% | 21ms | 24ms | 40ms | 17 | 31.6MB |

Medianas: **native** jank 1.00%, deadline-missed 8, heap ~25.1MB;
**js** jank 2.15%, deadline-missed 17, heap ~29.8MB. HUD final (mismo
scroll, ventana vis ~86-12x en ambos): r3-native `fps 38 scrollEv 624`;
r3-js `fps 32 scrollEv 167` (el RecyclerView reporta scroll con mayor
frecuencia que el path JS coalescido — los contadores no son
intercambiables 1:1).

**Lo que la tabla sostiene**: en este escenario fijo y emulador, el
carril nativo muestra consistentemente ~la mitad de deadline-missed y
~5MB menos de heap nativo. **Lo que NO sostiene**: certificación de
frame-budget en producción (SwiftShader infla el baseline), ventaja
bajo congestión adversa de JS (el workload no saturó la cola), ni
superioridad frente a otros frameworks. La ventaja estructural del
nativo — scroll/bind/notify sin transitar la cola JS — es cierta por
construcción; su beneficio visible aquí es modesto y medido con
evidencia de carril real.

## Mediciones originales 2026-09-21 (registro histórico — inválidas para sus claims)

### Hardware real — Redmi `charoite` (Android 16, GPU real)

| Escenario | frames | janky | p50 | p90 | p99 |
| --- | --- | --- | --- | --- | --- |
| Idle baseline (no idle real) | 598 | 0.00% | 17ms | 25ms | 34ms |
| "Nativo" — estrés | 972 | 0.00% | 8ms | 13ms | 17ms |
| "JS" — estrés | 1534 | 0.00% | 9ms | 13ms | 16ms |

Ambas filas pueden medir el mismo path (errata 5+9); `0%` es la
heurística de gfxinfo (errata 7). Se conservan como registro del
procedimiento, no como evidencia.

### Emulador SwiftShader (referencia — nunca válida para claims)

| Escenario | frames | janky | p50 | p90 | p99 |
| --- | --- | --- | --- | --- | --- |
| Idle baseline | 154 | 76.6% | 40ms | 46ms | 65ms |
| Nativo — estrés | 408 | 76.5% | 46ms | 73ms | 101ms |
| JS — estrés | 524 | 74.8% | 44ms | 65ms | 97ms |

## Pendiente (medición honesta)

- **Perfetto/FrameTimeline por fase** (UI vs raster vs JNI) durante el
  fling — `framestats.csv` da la línea por frame, no la composición.
- **Hardware físico**: repetir el protocolo `run-device-ab.sh` en el
  Redmi — el emulador no certifica producción.
- **Carga JS adversa**: el claim "el scroll no depende de JS" se
  probaría con la cola saturada (worklets + loader pesado durante el
  fling).
- **Release profile**: esta corrida es `debug`; U14 pide perfiles
  release para claims — pendiente.
- **A11y**: los hijos del RecyclerView no aparecen como nodos en el
  dump de uiautomator — gate pendiente (ADR-0054).
