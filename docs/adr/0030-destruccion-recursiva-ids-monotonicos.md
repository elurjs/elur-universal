# ADR-0030 — Destrucción recursiva explícita e IDs monotónicos

Estado: aceptado — 2026-09-20

## Contexto

Dos defectos acoplados del mismo contrato (F01/R1.3/R1.4):

1. **Retirada sin destrucción.** El diff keyed de `renderList` emitía
   `remove-child` para la key saliente y soltaba la referencia: el nodo
   quedaba vivo en `elementMap` con sus effects suscritos y sus handlers
   registrados. El caso reducido: 101 ciclos remove/reinsert de una fila
   dejaban **102 handlers** activos y un update de texto emitía 102 ops —
   el trabajo crecía con el historial, no con lo visible.
2. **Asignador de ids reciclable.** `toId()` era `map.size + 1`: mientras
   nada liberaba keys era monotónico por accidente; al liberar keys en
   destroy, `size` decrece y el siguiente id asignado colisiona con el de
   un nodo vivo. Lo mismo para las keys `auto-${size+1}` de nodos sin id
   de autor — tras un destroy, la key auto-N podía ser la de un nodo vivo
   y `toId` devolvía su id (hijack del nodo ajeno).

`delete-node` además era ambiguo: el backend web borra solo el id
recibido de `elementMap` (no el subárbol), así que alguien tenía que
emitir un delete por cada descendiente — y nadie lo hacía.

## Decisión

1. **Destroy explícito en postorder.** `destroySubtree(id)` recorre el
   subárbol (via `nodeChildren`) y por cada nodo: ejecuta sus disposes de
   effects, borra sus handler names del registry, cancela sus worklets,
   limpia el bookkeeping (`nodeParents`, `nodeChildren`, `listState`,
   `nodeIrIds`) y emite `delete-node`. Contrato único: el reconciler
   emite deletes por TODOS los nodos del subárbol; los aplicadores
   tratan `delete-node` como operación sobre el id recibido.
2. **Detach ≠ destroy** queda como antes pero ahora es real: detach
   (`remove-child`) conserva subárbol, estado y suscripciones para
   re-attach; destroy libera todo. La retirada por diff keyed es destroy.
3. **Ids monotónicos por IdMap.** `toId` usa un contador por mapa
   (`WeakMap<IdMap, number>`) que nunca decrece; `map.delete` libera la
   key pero no el número. Nodos sin id de autor reservan id vía
   `allocId()` y derivan la key del propio número (`auto-${id}`) —
   unique forever, independiente del size.
4. **`ReconcilerHandle.rootId`**: el reconciler expone el id de la raíz
   que renderizó. Los callers (ScreenHost, render-page SSR) dejan de
   recomputar la key `auto-N` por fuera — esa reconstrucción dependía de
   `idMap.size` y era exactamente el patrón que colisionaba.

## Alternativas descartadas

- **Delete recursivo en los aplicadores**: menos ops en el wire, pero
  exige que cada backend (web, Android Views, futuro Skia) replique la
  misma semántica de recorrido y libere sus índices internos — más
  fácil de violar que "delete-node afecta solo al id". Postorder
  explícito es más ops pero un contrato más simple y verificable.
- **Pool/reset de contador**: reintroduce la colisión. Monotonía
  estricta es más barata que auditar cada reuse.
- **`crypto.randomUUID`/timestamp para keys**: no existe en QuickJS y
  rompe la determinismo que SSR/hidratación necesitan (mismos ids en
  servidor y cliente para el mismo árbol).
- **Scope tree formal** (Core `createRoot`/`onCleanup`): es R1.1 y la
  dirección correcta, pero exige el perfil Core 4 (D01). El tracking
  por nodo actual implementa la misma semántica sin bloquear el fix.

## Consecuencias

- Aplicadores: `delete-node` de un id desconocido debe ser no-op
  tolerante (postorder + overlays de transición pueden producir deletes
  de ids ya procesados). El backend web ya lo cumple (guard en
  `elementMap.get`); el decoder/aplicador Android debe verificarse.
- `IdMap` pierde entradas al destruir: el `size` deja de significar
  "próximo id". Nadie debe derivar ids de `map.size` — el contrato queda
  escrito en `toId`/`allocId`.
- Sin bump de `DL_ABI_VERSION`/`IR_VERSION`: el vocabulario de ops no
  cambia; se clarifica su semántica y el deber de tolerancia.
- SSR: `rootId` por handle mantiene determinismo — mismos ids para el
  mismo árbol en servidor y cliente.
- Tests: `test-keyed-list.test.ts` (churn 101 → 1 handler vivo; ids no
  reciclados tras destroy) + `test-screen-host.test.ts` (pops/push
  completos siguen verdes).
