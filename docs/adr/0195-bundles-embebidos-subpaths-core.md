# ADR-0195 — Subpaths DOM-free de `@elurjs/core` en bundles embebidos

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`cli/gen-bundle.mjs` externalizaba `@elurjs/core` completo y su shim
`__require` solo devolvía la API de `@elurjs/core/signals`. Las capas de
aplicación añadidas en octubre (`src/context`, `src/forms`, `src/store`)
importan subpaths de core (`@elurjs/core/context`, `/form`, `/store`,
`/plugins`). Bun los dejaba como `__require("@elurjs/core/...")`; el shim
los resolvía al objeto de signals y la primera llamada
(`_pushComponentContext`, `createInjectionKey`, `createForm`, …) lanzaba
`TypeError: not a function` en QuickJS-ng y Hermes.

El fallo no aparecía en Vitest porque Vite resuelve el paquete real, ni
en el APK de referencia porque sus assets eran anteriores al cambio. Un
build fresco de `examples/mareas` (`elur build --target linux`) contenía
la llamada rota.

## Decisión

1. **Solo `@elurjs/core/signals` es external.** Los subpaths DOM-free de
   core se bundlean en el artefacto; su import interno `./signals.js` lo
   redirige el plugin existente al external `@elurjs/core/signals`, de
   modo que sigue habiendo **una única instancia** de signals en
   `globalThis` (la de `elurSignals.js`).
2. **Fail-closed en el generador.** Después del reemplazo de externals,
   si queda cualquier `__require("@elurjs/core/<subpath>")`, el build
   aborta con la lista de subpaths sin bundlear. El dispositivo nunca
   debe descubrir un shim incompleto.
3. **Gate de paridad.** El lane `tests/parity/mount-embedded.js` (y los
   lanes que montan pantallas) debe pasar en qjs y Hermes; se añade un
   smoke de `context`/`form`/`store` al carril de paridad.

## Alternativas descartadas

- **Ampliar el shim con cada subpath a mano** — rechazado: duplica la
  superficie de core en `gen-signals` y vuelve a romperse con el próximo
  subpath.
- **Un `elurCore.js` global separado** — más limpio a futuro, pero exige
  un bundle y un contrato de globals nuevos; el bundleo directo resuelve
  el bug sin ampliar el contrato.
- **Dejar el `__require` y documentar el límite** — rechazado: es un
  fallo silencioso en runtime, no una aproximación.

## Consecuencias

- Los bundles embebidos crecen (context/form/store/plugins inline); se
  acepta a cambio de que no haya `require` en runtime.
- `@elurjs/core/signals` sigue siendo el único punto de identidad
  reactiva; un subpath importado desde un paquete del ecosistema también
  usa el external.
- `tests/unit/test-core-boundary.test.ts` gana un assert de ausencia de
  `__require("@elurjs/core/...")` en `generated/*.js`; `test:parity`
  deja de fallar en `mount-embedded`, `screen-host`, `transitions`,
  `data-entry` y `lifecycle-forms-data`.

## Verificación

- `bun cli/gen-bundle.mjs` de un entry con `provide/inject`,
  `createForm` y `createStore` → 0 `__require` de subpaths; qjs ejecuta
  el bundle.
- `bun run gen:all` → `elurRouter.js`/`elurMount.js` sin `__require`;
  `generated/elurApp.js` de Mareas sin `__require` de core.
- `bun run test:parity` → 0 FAIL en los cinco archivos afectados.
