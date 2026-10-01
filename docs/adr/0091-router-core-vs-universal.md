# ADR-0091 — Router de `@elurjs/core` vs router universal: límite de capas

Estado: aceptado — 2026-09-29

## Contexto

Existen dos routers bajo el mismo paraguas Elur:

- **`@elurjs/core/router`** (paquete npm publicado, v3.x): router de SPA
  web — `createRouter` + `RouterView`/`Link` sobre `window.history`
  (`pushState`/`popstate`) y `html`` templates. Vive acoplado al DOM:
  `window`, `document`, History API.
- **`src/router/` (router universal, Capa 1)**: pipeline DOM-free
  INTENT→RESOLVE→GUARDS→COMMIT con stacks de pantallas, tabs, shells,
  guards async y `NavExecutor` que traduce commits a ops `nav-*`
  (ADR-0032). La plataforma le habla por `HistoryAdapter` (Contrato A):
  en web `createWebHistoryAdapter` puentea `popstate`; en Android el
  host emite `__elur_back`/`__elur_deeplink`.

El paquete core es una dependencia vendored: de él solo consume
`@elurjs/core/signals` (el resto de su superficie —templates, store,
router— no entra al grafo de `src/`). La pregunta pendiente era qué
hacer con el router de core: ¿retirarlo, mantenerlo como capa de
compatibilidad, deprecarlo o redirigirlo al universal?

## Decisión

**Coexistencia por capas — dentro de `@elurjs/universal` el único
router soportado es `src/router`:**

1. **El router de core no es "legacy" aquí — es de otra superficie.**
   Sigue siendo el router canónico para apps SPA de `@elurjs/core`
   (browser puro, sin universal). No se retira ni depreca upstream:
   su lifecycle pertenece al paquete core, no a este repo.
2. **Nada en universal lo importa.** La única superficie consumida de
   `@elurjs/core` es `/signals` — verificado: ningún `src/`,
   `examples/` ni `targets/` referencia `core/router`. Ese es el
   límite permanente: el core router nunca entra al grafo universal.
3. **Sin shim ni redirect.** Mapear `createRouter`/`RouterView` de core
   a la API universal sería peor que incompatibilidad honesta: modelos
   distintos (componente outlet vs stack de pantallas con executor
   nativo). Una app universal que importe `core/router` falla en
   QuickJS/Hermes con `window`/`history` inexistentes — fallo ruidoso
   y correcto.
4. **La paridad DOM-free ya es el enforcement.** Los tests
   `tests/parity` corren `src/router/` en QuickJS real — cualquier
   import de APIs DOM rompe la suite. No hace falta un lint de
   imports aparte.

## Alternativas descartadas

- **Deprecar el router de core**: decisiones del paquete publicado no
  se toman aquí; y para SPAs web sin universal sigue siendo el router
  correcto — deprecarlo castigaría ese uso legítimo.
- **Capa de compatibilidad `RouterView` sobre el router universal**:
  fingir la API de outlet declarativo sobre un stack+executor genera
  un segundo modelo de navegación dentro de universal — dos rutas a lo
  mismo es exactamente lo que este ADR cierra.
- **Unificar en core**: al revés — universal nació porque el pipeline
  INTENT→…→COMMIT con ops `nav-*` no existe en el modelo DOM. Mover la
  navegación universal dentro de `@elurjs/core` arrastraría DOM a un
  paquete cuyo trabajo en este repo es solo signals.

## Consecuencias

- Documentación de `src/router/` y ejemplos siguen siendo la única
  referencia de navegación universal; ningún doc nuevo recomendará
  `core/router` en contexto universal.
- Si alguna vez una app universal necesita deep-linking web con UX de
  outlet, se extiende `src/router` + adapters — no se importa el
  router de core.
- El bundle de apps no carga `core/router` (tree-shake natural: el
  import nunca existe), así que el peso del router muerto no entra al
  APK/web — medido implícitamente: `elurApp.js` no contiene el módulo.
