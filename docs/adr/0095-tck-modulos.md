# ADR-0095 — Carril TCK-módulos (`elur.tck` + `runModuleTck`)

Estado: aceptado — 2026-09-30

## Contexto

El spec §18 exige un carril de conformidad: el módulo de contrato que
ejercita todas las primitivas del ABI (commands, eventos
discrete+continuous, cancel cooperativo, host objects, permisos) y un
harness que certifica un host como *module-capable* (regla D-I). Sin
él, un target nuevo (iOS, desktop) no tiene gate objetivo — cada port
interpretaba el spec a su manera.

## Decisión

Tres piezas en `src/native/tck.ts` (DOM-free, va en el bundle
`elurNative`):

- **`tckModuleDef`** — def canónico `"elur.tck"`: `echo` (any),
  `slow` (worker, nunca responde solo), `fail` (propaga código
  canónico pedido), `emitTick`/`emitFrame` (disparan eventos
  `tick`/`frame` desde el host — el TCK no puede encender un producer
  sin comando), host object `probe` (`create`/`bump`/`release`) y el
  permiso `tck-perm`.
- **`createTckModuleImpl()`** — impl JS conforme (`WebModule`) de
  referencia; corre el carril completo en tests/parity sin host
  nativo.
- **`runModuleTck(rt)`** — harness reutilizable: negocia el módulo
  (required presente + optional fantasma → sentinel), recorre el
  checklist (echo, unknown_command, código canónico, permission.request
  declarado y ajeno, orden/payload de tick, último-valor de frame,
  gate de unsubscribe, cancel→`cancelled`, ciclo de vida de probe,
  epoch → handle muerto) y devuelve `TckReport` — un host roto es un
  report `failed`, nunca una excepción del TCK.

Y el espejo host: **`ElurTckModule.kt`** — impl Android conforme que
ejercita el wire real (cola worker en `slow`, carril coalesced en
`frame`, `onSessionEnd` respondiendo `session_reset` a pendings).

## Invariante de orden

Un evento emitido durante `onCommand` se postea al hilo JS antes que la
reply del comando — por eso `await invoke("emitTick")` basta para
observar la entrega sin timers (los engines embebidos no exponen
`setTimeout`).

## Consecuencias

- El carril corre en 3 lanes: vitest (`test-module-tck`), parity
  (`tests/parity/module-tck.js` — QuickJS + Hermes) y JVM
  (`ModuleRegistryTest` — 7 casos TCK). On-device queda registrar
  `ElurTckModule` y correr `runModuleTck` contra el runtime real.
- Un host nuevo es *module-capable* cuando `runModuleTck` reporta
  `ok:true` — certificación ejecutable, no checklist manual.
- `TckReport.hello` expone el descriptor del handshake para el reporte.
