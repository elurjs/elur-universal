# ADR-0058 — Scope provisional de montaje con commit/rollback (U10)

## Estado

Aceptado — 2026-09-23.

## Contexto

El montaje de una pantalla (`screen-host.mountEntry`) y el render
inicial de `createReconciler` son procedimientos por fases que adquieren
recursos a mitad de camino: cleanups del factory (`ctx.onCleanup`),
handlers mergeados al registry compartido, suscripciones de binding,
ids del mapa, views del backend. Un throw en cualquier fase posterior
dejaba todo lo anterior sin dueño:

- factory o importer de layout lanzaba → `entryCleanups` huérfanos.
- `createReconciler` lanzaba a mitad del walk (p. ej. `list.renderItem`
  con factory ausente) → los bindings ya suscritos seguían emitiendo
  ops tras el fallo y las views creadas quedaban huérfanas en el
  backend; los handlers mergeados quedaban en el registry.
- La delegación (`onDelegate`, retorno no-UIResult) descartaba los
  cleanups del factory sin correrlos.
- `renderIR().unmount()` / `createWebApplier().destroy()` vaciaban el
  DOM pero conservaban los listeners: un elemento detachado retenido
  por referencia seguía despachando.
- `ModuleRuntime.reset()` rechazaba pendientes pero no vaciaba
  `listeners`: eventos post-reset invocaban closures de la sesión
  muerta.

## Decisión

**Ownership provisional por fase; el commit transfiere, el fallo
revierte.** No hay objeto "scope" nuevo — el scope ya existente del
reconciler ES el contenedor provisional: si el render lanza, todo lo
registrado hasta ese punto muere donde vive.

1. **`createReconciler` es transaccional**: si el walk inicial lanza,
   emite `delete-node` postorder por cada raíz creada (compensa las
   creates ya emitidas al backend), dispone `rootScope` (cascada:
   effects, bindings, handlers de filas factory, worklets, ids) y
   relanza. El estado observable vuelve al baseline previo a la llamada.
2. **`mountEntry` revierte por fase**: factory/importer que lanzan →
   `runEntryCleanups()`; `createReconciler` que lanza → además se
   des-mergean los `handlerNames`. Errores de cleanup se reportan por
   `onError` sin enmascarar el error original. La delegación corre los
   cleanups — nada quedó montado para poseerlos.
3. **Teardown explícito en backends web**: `unmount`/`destroy` hacen
   `removeEventListener` por cada (nodo, evento) registrado antes de
   limpiar `elementMap`/`listeners`. `ModuleRuntime.reset()` vacía
   `listeners` además de rechazar pendientes.

## Consecuencias

- Sin cambio de ABI ni de IR — es semántica de fallo, no de wire.
- `createReconciler` ahora puede emitir `delete-node` durante su
  propio throw: los backends deben tolerar deletes de ids que nunca se
  insertaron en un padre (ambos ya lo hacen — delete es idempotente
  sobre el índice).
- `attach-event` web captura el handler resuelto (no el nombre): el
  removeEventListener explícito es la única forma de desconectar un
  elemento retenido — limpiar mapas solos no bastaba.

## Alternativas descartadas

- **Buffer de ops durante el montaje** (no emitir hasta commit):
  aplazaría el render entero al commit — el backend deja de ver ops
  parciales pero rompe la propiedad de que `emit` es síncrono y ordenado
  (ADR-0028 commit por frame ya hace el batching; un segundo buffer es
  otra frontera con sus propios casos borde).
- **Scope provisional como objeto aparte**: duplica la jerarquía de
  scopes que ya existe — el `rootScope` + scopes por nodo ya cubren el
  ownership; faltaba solo el rollback al lanzar.

## Verificación — 2026-09-23

- vitest 424/424 — `test-mount-rollback.test.ts` (7 casos): fault
  injection tras factory, importer de layout, delegación y
  createReconciler; rollback interno del reconciler (delete-node ==
  create-node, cero ops post-fallo); unmount web retira listeners DOM;
  module reset vacía listeners.
- parity 34/34 — `keyed-list.js` espejo ES5 del rollback del reconciler
  en qjs y hermes.
- `bun run typecheck` limpio.
