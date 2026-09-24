# ADR-0060 — `list-update` como patch preciso por campo (U05)

## Estado

Aceptado — 2026-09-23.

## Contexto

El canal de datos de la lista nativa enviaba un **snapshot completo**
de `fields` por cada `watch` disparado (`reconciler.ts` —
`emitUpdate` → `toItem(...).fields`). Consecuencias medibles:

- Dos campos escritos en un `batch()` producían **dos snapshots
  idénticos** del item completo.
- El host (`ElurListView.updateFields`) consideraba cambiadas todas las
  keys recibidas: un like re-bindeaba también `src` de la imagen.
- Un campo retirado del item nunca se retiraba: el merge conservaba el
  valor previo para siempre.
- `sameShallowItem` desenvolvía signals con `.value` **dentro** del
  effect estructural del array: el diff quedaba suscrito a cada signal
  de campo — un cambio puramente local re-diferenciaba la lista entera
  (extracción de keys + treap por cada like).
- Los fields se observaban y serializaban **todos**, incluidos los que
  la plantilla no lee (p.ej. `id`, consumido por `keyFn` en JS).

## Decisión

1. **Análisis de plantilla en el reconciler**: `collectTemplateFields`
   recorre el IR de la fila y extrae los nombres de signal referenciados
   por bindings de `style`/`props`/`text` (`kind:"signal"|"computed"` y
   expresiones de `kind:"template"` — que son `{signal}` sin `kind`).
   Solo esos campos se serializan (`toItem`) y solo sus signals se
   observan.
2. **Un `effect` por key** sobre los signals requeridos en vez de un
   `watch` por campo: el runtime deduplica suscripciones por batch —
   N campos escritos en una transacción producen **un solo**
   `list-update` cuyo `fields` contiene exactamente lo que cambió
   (comparado contra el último valor enviado, `Object.is`).
3. **`removed?: string[]` en `list-update`** (DL_ABI 7→8): el refresh
   por key (`diffTemplateFields`) lista los campos requeridos que el
   item nuevo dejó de declarar; el host hace `merged.remove(k)` y re-
   bindea los binds que leen esos campos (leen `null`).
4. **Lecturas no rastreadas**: `sameShallowItem` y `diffTemplateFields`
   desenvuelven signals por `peek()` — ninguna comparación suscribe el
   effect estructural a cambios de campo.
5. **Wire**: `list-update` = `u8 21 · i32 id · str16 key ·
   str32 fieldsJson · str32 removedJson` — el decoder `validateOps` y el
   apply consumen ambos str32 (un solo str32 desincronizaba el frame).

## Alternativas descartadas

- **Dirty-set + flush por microtask**: acumular `(key,field)` en un mapa
  y drenar con `Promise.resolve().then(...)` introduce un salto
  asíncrono entre splices (síncronos) y updates (microtask) — una key
  removida en el mismo tick podía recibir un update huérfano. El
  `effect` por key es síncrono, deduplica gratis vía
  `pendingEffectsSet` y no requiere scheduler portátil.
- **`null` sentinel dentro de `fieldsJson`**: `JSONObject.NULL` se
  confunde con un valor legítimo y obliga a `isNull`-checks en cada
  bind. El array `removed` es explícito y versionado por ABI.

## Consecuencias

- El host ya era quirúrgico (binds con deps por campo); ahora el patch
  realmente acota `changed` — un like solo re-evalúa el texto "♥ N".
- `set-list-items`/`list-splice` items llevan solo campos ligados —
  `id` y demás campos internos ya no viajan al host.
- Invariante: un campo que la plantilla no referencia no se serializa
  ni se observa; añadir un binding nuevo a la plantilla amplía el set
  sin cambios de protocolo.
- Verificación: `test-native-list.test.ts` (5 casos U05) + espejo ES5
  en `tests/parity/native-list.js` (qjs+hermes) + smoke on-device
  (dlAbi=8, LIVE pump con patches por campo).
