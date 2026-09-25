# ADR-0068 — Metodología de benchmark: correctness antes que timing, réplicas alternadas y carril verificable (U14)

**Estado**: aceptado · **Fecha**: 2025-09-24 · **Cierra**: U14

## Contexto

La auditoría (§12.3-U14) encontró que el informe del 2026-09-21 medía
una implementación incorrecta y publicaba unidades equivocadas:

- `us/op` dividía por `iter*N` → medía **µs por ítem**, no por op emitida.
- Warmup y medición compartían nombre → el warmup se agregaba a la
  medición (`diff-reverse-n200` mezclaba 3+10 corridas).
- Sin gate de correctness: `natlist-reverse` midió un diff que emitía
  `from=6` para n=6 — velocidad de un resultado incorrecto.
- `bun: process.version` reportaba la capa Node-compat, no Bun.
- Réplicas consecutivas por bench → la deriva térmica se cargaba entera
  a un solo workload.
- El A/B on-device no probaba el carril: `-e` manda strings y
  `getBooleanExtra` devuelve el default ante tipo erróneo — ambos
  carriles corrían con `nativeList` resuelto del default/prefs, y la
  fila de feedstress además era **inelegible** para la plantilla nativa
  (ver abajo), así que el carril "nativo" caía a JS sin que el intent
  lo delatara.
- `onNewIntent` solo relanzaba por `appAsset`/`engine`: un flip de
  `nativeList`/`cesm` sobre una sesión viva se tragaba el extra — la
  sesión seguía midiendo el carril viejo.

## Decisión

### Correctness antes que timing (`tests/bench/bench.js`)

- Todo bench de reorden aplica las ops emitidas a un **shadow** del
  orden del modelo (`insert/remove/move-child` sobre childIds;
  `list-move`/`list-splice`/`set-list-items` sobre keys) y compara el
  orden final contra el modelo: divergencia → `BENCH-FAIL`, la corrida
  no produce muestra. Los índices inválidos de U02 (`from=6`) quedan
  detectados por construcción.
- `emit` reporta `us_per_item` (ítems procesados) y `us_per_op`
  (DisplayOps emitidas) como métricas **distintas** con contadores
  reales, más `ops=`/`items=` crudos.
- Warmup corre con `WARMUP=true` → nombre `*-warmup`: se conserva en
  el raw JSON (`warmup:`) y jamás entra a median/min/max.

### Runner (`cli/run-bench.mjs`)

- `env.bun` usa `Bun.version` real (con fallback `node <v>`).
- `env.modulesSha256` — sha256 del set de módulos generados que corrió
  el bench: dos reportes con hash distinto no son comparables.
- Réplicas **alternadas por benchmark**: la ronda r recorre todos los
  archivos antes de r+1 — la deriva no se concentra en un bench.
- `BENCH-FAIL` descarta la corrida entera y falla el proceso.

### Carril on-device verificable (`cli/run-device-ab.sh`)

- El carril se prueba por **evidencia de sesión**, no por el intent:
  `caps=…nativeList` en el boot log + `[natlist] attach id=N` al crear
  el `ElurListView` (nuevo log en `ElurRenderer.setListTemplate`) +
  `[elur] toggles nativeList=…` resuelto en `MainActivity`.
- Extras booleanos con `--ez` (no `-e` — un string devuelve el default
  y ambos carriles quedan iguales; el piloto lo demostró).
- `sleep 2` tras `force-stop`: el stop es async; un `am start`
  inmediato puede entregar el intent a la task moribunda vía
  `onNewIntent`, que antes NO relanzaba por toggles.
- Réplicas alternadas `native,js,native,js,…`; el script descarta y
  reintenta una réplica cuya evidencia de carril no coincida con lo
  pedido.
- Raw por réplica: logcat, boot, lane, gfxinfo, framestats.csv
  (FrameTimeline por frame), meminfo, screenshot del HUD.

### Correcciones que el carril real obligó

- **Elegibilidad de plantilla** (`nativeListEligibility`, ADR-0061):
  la regla rechazaba toda key `STRICT_FLEXBOX` fuera del mini-flex —
  incluidas las **visuales** (`backgroundColor`, `color`, `opacity`,
  bordes, transforms) que el host sí aplica vía `applyRowStyles` → el
  mismo `applyStyleOnView` del path JS. Solo las keys **estructurales**
  sin expresión en el mini-flex (`position`, min/max, `flexDirection`,
  `flexWrap`, `flexShrink`, `flexBasis`, gaps por eje, edges, `zIndex`)
  declaran inelegibilidad. Sin el fix, la fila de feedstress caía a JS
  y el "carril nativo" medía el path JS.
- **`onNewIntent`** compara `nativeList`/`cesm` además de
  `asset`/`engine`: un flip de toggle sobre sesión viva relanza.

## Consecuencias

- Las cifras del informe 2026-09-21 quedan como registro histórico;
  las comparativas de rendimiento solo se afirman con este protocolo
  (ver `docs/benchmarks/2026-09-21-lista-nativa-ondevice.md`, sección
  re-medida).
- `gfxinfo` se reporta como evidencia suplementaria; el FrameTimeline
  por frame vive en `framestats.csv` del raw. Ninguna cifra del
  emulador es evidencia de producción (SwiftShader rasteriza por CPU).
- El gate de correctness corre en CADA réplica — una regresión de
  orden en el diff invalida la medición, no la "salva" con velocidad.
