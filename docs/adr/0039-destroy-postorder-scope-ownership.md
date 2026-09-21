# ADR-0039 — Destrucción postorder, ownership de handlers y `ScreenCtx.onCleanup`

## Estado

Aceptado — 2026-09-20.

## Contexto

La auditoría v4.1 (§11, V02/V03) reprodujo fugas reales tras 20 ciclos
push/pop de navegación: el modelo de nodos del backend quedaba en 63
(baseline 3), 20 handlers de pantalla seguían registrados y 20 effects
creados por código de app seguían disparando tras salir de su pantalla.

Causas:

- `ScreenHost.destroy()` solo disponía el reconciler y emitía un único
  `delete-node` del raíz — los descendientes quedaban en el mapa de
  nodos del backend (web) y en registries de listeners.
- Los handlers que `ScreenHost` mergeaba al registry global por pantalla
  (`handlers` del factory result) no se trackeaban por instancia: al
  destruir la pantalla quedaban registrados para siempre.
- `@elurjs/core` 3.6.2 no expone API pública de owner-scope para
  capturar `effect()`/`watch()` creados por código de usuario dentro de
  una factory — el reconciler solo puede disponer lo que él creó.
- `Scope.dispose()` propagaba la primera excepción de un cleanup y
  abortaba los siguientes: un cleanup que lanza dejaba recursos vivos.
- `ScreenHost.dispose()` no impedía que un render asíncrono en vuelo
  (`await factory()`) completara después del dispose y re-montara
  pantallas sobre un host muerto.

## Decisión

### 1. `ReconcilerHandle.destroy()` — teardown completo del árbol

Nueva operación distinta de `dispose()`:

- `destroy()` emite `delete-node` en **postorder** (hojas primero, raíz
  al final) para que el backend retire cada elemento del DOM/modelo en
  orden correcto, dispone el scope del nodo raíz **y** el `rootScope`
  del reconciler (donde viven `onDispose`/`onCleanup` de pantalla),
  y vacía registries internos (idMap, worklets, listas).
- `dispose()` sigue existiendo como liberación de recursos **sin**
  emisión de ops — para paths donde el backend ya desapareció.
- `renderIR().unmount()` (web) ahora llama `reconciler.dispose()` antes
  de vaciar el contenedor — antes dejaba effects y señales vivas.

### 2. Ownership de handlers por pantalla

`ScreenInst` registra qué nombres de handler aportó su factory al
registry compartido. `ScreenHost.destroy()` los elimina — y solo esos:
los handlers de filas factory siguen gestionados por `nodeHandlers` del
reconciler (compartidos por siblings — borrarlos por nodo rompería a
los hermanos, descartado tras revisión).

### 3. `ScreenCtx.onCleanup` — ownership explícito de efectos de app

Como Core 3.6.2 no expone captura automática de scopes de usuario, el
contrato es explícito: `ctx.onCleanup(fn)` registra disposers que
`ScreenHost` ejecuta al destruir la entry. Es la única vía correcta de
amarrar `effect()`/`watch()`/suscripciones creadas por la app al ciclo
de vida de su pantalla. Captura automática queda como trabajo futuro
en el core (item A0 del plan).

### 4. `Scope.dispose()` tolerante a errores

Los cleanups corren en orden inverso de registro (LIFO); una excepción
se captura, se acumula y **no aborta** los restantes. Al final se
relanza un `AggregateError` si hubo fallos — disponer recursos nunca
queda a medias por un cleanup defectuoso.

### 5. `ScreenHost` cerrado

`dispose()` marca `closed`; los renders asíncronos en vuelo verifican
el flag tras cada `await` y descartan su resultado. `push`, `pop`,
`popPreview`, `cancelPopPreview` lanzan/no-op sobre un host cerrado.

## Consecuencias

- Probe de auditoría: baseline 3 nodos → tras 20 ciclos: 3 nodos, 0
  handlers, 0 effects de app vivos (antes 63/20/20).
- `renderIR().unmount()`: métricas del reconciler a 0 (nodos, listas,
  worklets, idMap, effects).
- Contrato nuevo `destroy()`/`onCleanup` — sin cambio de wire format;
  no requiere bump de ABI/IR.
- Obligación documentada: factories que creen effects propios deben
  registrarlos vía `ctx.onCleanup`.
