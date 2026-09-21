# ADR-0031 — Modelo de scopes formales y pool LRU de filas

Estado: aceptado — 2026-09-20

## Contexto

ADR-0030 fijó la destrucción recursiva y los ids monotónicos, pero la
propiedad de recursos seguía dispersa en mapas paralelos del reconciler
(`nodeChildren`, `disposesByNode`, `nodeIrIds`, `workletAnims`,
`nodeHandlers`): el "árbol de vida" era implícito y cada recurso nuevo
exigía otro mapa + otra línea de teardown. El plan R1 pedía el modelo
formal (app → pantalla → fila/nodo) y una semántica de retirada de tres
estados: detach, pool reutilizable, destroy.

## Decisión

### 1. `Scope` como unidad de propiedad (R1.1)

`class Scope` en el reconciler: `children: Set<Scope>` + `disposes[]` +
flag `disposed`. Cada nodo IR obtiene un scope hijo del scope de su
padre (`renderNode` lo crea al asignar id); el handle tiene un
`rootScope` virtual. Reglas:

- Todo recurso (effect, handler, worklet, clave de idMap, estado de
  lista) se registra con `scope.addDispose(fn)` y muere con el nodo.
- `dispose()` es recursivo postorder, idempotente y se desliga del
  padre — un subárbol destruido no deja huella en el padre.
- `addDispose` sobre scope ya dispuesto ejecuta el dispose al instante:
  registrar en un scope muerto no puede crear un leak silencioso.
- `destroySubtree` ahora es emit `delete-node` postorder + `dispose()`
  del scope; el teardown por nodo (worklets, handlers, idMap,
  `nodeParents`, `listState`) es un dispose más, registrado al crearlo.
- `handle.dispose()` dispone `rootScope` — cascada completa sin emitir
  ops (teardown del reconciler, no del modelo).

### 2. Tres estados de retirada (R1.2/R1.5)

- **Detach** — `remove-child`: conserva subárbol, scope y estado; la
  instancia sigue viva y sus effects siguen corriendo (bounded por
  estar aparcada en el pool).
- **Pool** — `list.poolSize` (IR v5): al salir del modelo la fila se
  aparca en un Map LRU por key. Si la key reaparece, `create` del diff
  se convierte en `insert-child` + refresh de campos — la instancia
  conserva handlers, foco y estado local.
- **Destroy** — poolSize 0/ausente o expulsión LRU: postorder completo
  de ADR-0030.

El pool solo existe en template-mode: las filas `factory(item)`
cierran sobre su item en closures y no admiten reattach semántico.

### 3. Métricas vivas (R1.6)

`handle.metrics()` expone `nodes`, `lists`, `worklets`,
`idMapEntries` y `effects` (disposes vivos menos los teardowns por
nodo). Contrato para tests de regresión: churn acotado — los
contadores vuelven al baseline, no crecen con el historial.

## Consecuencias

- `IR_VERSION` 4 → 5 (campo aditivo `poolSize`; consumidores v4 lo
  ignoran sin daño — destroy directo sigue siendo el default).
- El bookkeeping por nodo converge en el scope: añadir un recurso nuevo
  = un `addDispose`, no un mapa nuevo.
- Coste: un `Scope` por nodo (~Set + array). Equivalente a los mapas
  que sustituye; O(1) por teardown.
- `getYogaCount()` real en Android queda pendiente — R1.6 cubre el lado
  JS; la métrica del árbol Yoga nativo va con el trabajo de R2.5
  (contadores de cola) porque vive en el mismo canal de diagnóstico.

## Alternativas descartadas

- **Pool implícito sin `poolSize`**: invisibilidad de memoria — una
  lista podía aparcar miles de filas. La cota explícita es el contrato.
- **Dispose perezoso por generación** (marcar y barrer): añade un
  segundo momento de verdad; la recursión inmediata es más simple y ya
  probada por ADR-0030.
