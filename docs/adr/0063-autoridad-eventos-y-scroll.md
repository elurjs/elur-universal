# ADR-0063 — Una autoridad por fuente de eventos: coalescencia por identidad, envelope con nodo, detach real

**Estado**: aceptado · **Fecha**: 2025-09-23 · **Cierra**: U08 (resto tras ADR-0059)

## Contexto

Tras el productor único de scroll por nodo (ADR-0059) quedaban tres
huecos de autoridad:

1. **Coalescencia por nombre de handler**: `postCoalesced(key)` recibía
   solo el nombre del handler — dos filas con el mismo handler continuo
   (`input` de SeekBar en plantilla), dos scroll-views compartiendo
   handler, o dos nodos con el mismo `select`/`input` continuo se
   sobrescribían: el último writer ganaba y el otro evento se perdía.
   Con CESM ocurría igual en la región compartida (`ev:handler:event`
   común → mismos slots).
2. **`dispatchRowEvent` forzaba `origin="user"`** y el SeekBar de fila
   ignoraba `fromUser` — un write programático de `progress` se reportaba
   como interacción (el path no-lista ya era honesto, V14).
3. **Scroll no reconectaba ni desconectaba de verdad**: `attachEvent
   "scroll"` solo cableaba `lv.onScrollReport` si la lista ya existía en
   `nativeLists` — un attach anterior a `set-list-template` dejaba el
   feed muerto; `detachEvent` retiraba el mapa pero no anulaba el
   callback del RecyclerView.

## Decisión

- **`callHandlerWithStringCoalesced(name, value, coalesceKey)`**: la
  clave de coalescencia es `name|coalesceKey`. `coalesceKey` identifica
  la fuente: `scroll:<nodeId>` en scroll, `onScroll:<nodeId>` en el
  canal legacy de scrollY, `row:<itemKey>` en eventos de fila,
  `node:<id>` en el resto de attachEvent (input/select/change/focus/
  blur/press). Cada fuente conserva su último estado — latest-wins por
  origen, no por handler.
- **Envelope con identidad**: los reportes de scroll llevan
  `data.node=<id>` (además de `y`,`vh`,`ty?`); los eventos de fila ya
  llevaban `key`. La generación de sesión NO viaja en el envelope: el
  descarte de trabajo stale ya lo hace `JsThread.generation` +
  `postStamped` + guards nativos — un campo `gen` sin consumidor JS
  sería decoración.
- **CESM por fuente**: la región se clavea
  `ev:handler:event:coalesceKey` — dos nodos no comparten slots.
- **Origen honesto en filas**: `dispatchRowEvent` recibe `origin`;
  `onProgressChanged(fromUser)` reporta `user`/`program` igual que el
  path no-lista. Los ecos de bind siguen suprimidos por `bindGuard`
  (ADR-0062) — un eco no es un evento "program", es ruido.
- **Detach real**: `detachEvent("scroll")` anula
  `nativeLists[id].onScrollReport`. El ScrollView ya queda inerte al
  retirar `scrollHandlers[id]` (lookup lazy en `onOwnScroll`).
- **Reconexión**: `setListTemplate` llama `wireListScroll(id, lv)` tras
  crear la lista — attach→template y template→attach terminan cableados
  en ambos órdenes.

## Verificación on-device (emulator-5554, quickjs-ng, dlAbi=8)

- Scroll tras reinstall: `vis` trackea (`19-65`, `45-81`), `scrollEv`
  fluye, LIVE tick estable, cero FATAL/IllegalState del pid.
- feed→detalle→back: la lista muere (detach → `onScrollReport=null`) y
  remonta — `wireListScroll` reconecta y el feed vuelve a reportar.

## Consecuencias

Sin cambio de ABI: la coalescencia es interna del bridge y el campo
`node` es aditivo en `data` (los handlers existentes lo ignoran). Dos
fuentes continuas con el mismo handler ya no pueden perder eventos entre
sí — cierra la aceptación "dos filas no pierden eventos" estructuralmente.
