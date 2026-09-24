# ADR-0062 — Invalidación completa del adapter de lista nativa

**Estado**: aceptado · **Fecha**: 2025-09-23 · **Cierra**: U07

## Contexto

El `RowAdapter` de `ElurListView` (ADR-0054/0060) tenía cuatro huecos de
invalidación:

1. `updateFields` hacía bind quirúrgico solo si
   `findViewHolderForAdapterPosition` encontraba el holder *attached*. Un
   holder en scrap/prefetch volvía a pantalla **sin rebind** — el campo
   viejo reaparecía (stale row).
2. `setTemplate` re-asignaba `template` + `notifyDataSetChanged`: los
   holders existentes se re-bindeaban sobre la estructura de la plantilla
   vieja — el contrato permite cambiar plantilla en caliente.
3. `stableIds` nunca retiraba keys y `indexOfFirst` hacía O(N) por cada
   `list-update` (un like = un scan lineal del modelo).
4. El pseudo-id derivaba del nodo de plantilla
   (`identityHashCode`) — compartido por todos los holders. Los recursos
   keyed por id en el aplicador (`textTransforms`) colisionaban entre
   instancias. No había `onViewRecycled`: una fila reciclada podía
   reaparecer pressed/focused, y un bind que escribe `isChecked`/
   `progress` disparaba el listener (change/input espurio hacia la key
   nueva).

## Decisión

- **`notifyItemChanged(pos, payload)`** con `payload = campos del patch`
  como invalidación única de `list-update`. Marca dirty al holder en
  cualquier estado (attached → rebind parcial por payloads en
  `onBindViewHolder(3 args)`; scrap/prefetch → rebind al volver).
  `supportsChangeAnimations=false` (ya estaba) evita el fade.
  La notificación va por `recycler.post { notifyItemChanged(...) }` con
  re-resolución de posición por key: notify* durante layout/scroll lanza
  `IllegalStateException` (un like en pleno fling), y un splice posterior
  en el mismo batch pudo mover el item antes del notify.
- **Versión de plantilla = viewType**: `getItemViewType()` devuelve
  `templateVersion`, incrementado en cada `setTemplate`. Los holders de
  la plantilla previa tienen viewType distinto → RecyclerView no puede
  reciclarlos → reinflado con la estructura nueva. `notifyDataSetChanged`
  sigue emitiéndose.
- **`keyToIndex: HashMap`** reconstruido tras cada cambio estructural
  (setAll/splice/move — mismo orden O(N) que la mutación del ArrayList)
  → lookup O(1) por update. `stableIds` retira keys eliminadas por
  splice y reconcilia en setAll (keys ausentes pierden su id — un
  remove+reinsert es identidad nueva, no un move).
- **Pseudo-id por (holder, nodo)**: `TNode` gana `idx` (DFS asignado en
  `setTemplate`); `pid = -(holderSeq * 0x10000 + idx) - 1` — único por
  instancia de holder. Los recursos keyed por id quedan acotados al
  pool de holders.
- **`onViewRecycled`** resetea estado efímero recursivamente
  (pressed/selected/activated/hovered/focus + jumpDrawables). Los campos
  ligados no se tocan — el rebind los escribe.
- **`bindGuard`**: flag por holder activo durante `onBindViewHolder`;
  los listeners de fila lo consultan y no despachan — suprime el eco
  programático de `isChecked=`/`progress=` en rebind/reciclaje.

## Verificación on-device (emulator-5554, quickjs-ng, dlAbi=8)

- Fila #8 actualizada offscreen (BURST con `vis 25-61`): volvió con
  `likes 347` = 346+1 — no stale. Antes: holder en scrap volvía sin
  rebind.
- BURST con filas 0-299 offscreen: `upd 1719→2019` — +300 exacto, sin
  filas nuevas.
- Patches durante fling: cero `IllegalStateException`/`FATAL` del pid.
- LIVE off + scroll/reciclaje intensivo: `upd` congelado exacto — sin
  ecos `change`/`input` programáticos (bindGuard).
- feed→detalle→back remonta la lista: `setTemplate` re-corre →
  `templateVersion++` → holders reinflados con la estructura vigente.

## Consecuencias

El path `list-update` deja de ser un bind manual ad-hoc y pasa por el
mecanismo de invalidación del framework — cubre attached, scrap, cache y
prefetch uniformemente. Sin cambio de ABI (la op `list-update` ya llevaba
`removed` desde ADR-0060); es interno del adapter.
