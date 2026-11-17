# ADR-0199 — Arnés de tests de pantalla DOM-free (`@elurjs/universal/testing`)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

Los tests de pantalla en `@elurjs/universal` se escriben hoy contra
`createReconciler` + un `emit` manual o contra jsdom. Ambos son
verbosos y lentos para el ciclo de desarrollo: montar una pantalla,
buscar un nodo y disparar un evento exige conocer las ops internas o
depender de un DOM/emulador.

El reconciler es DOM-free y la semántica de nodos/eventos es la misma en
web, Android, Linux, QuickJS y Hermes. Por tanto se puede ofrecer un
arnés de tests **en memoria**, sin backend, que use el mismo pipeline.

## Decisión

Añadir el subpath `@elurjs/universal/testing` con:

- `renderTestScreen(uiResult, opts)` — monta el `UIResult` con
  `createReconciler` y un aplicador en memoria (create/update/insert/
  move/delete/attach-event).
- `TestNode` — id, type, props, style, semantics, text, children,
  parent, events.
- `TestScreen` — `root`, `nodes`, `ops`, `signals`, `handlers`,
  `find/findAll`, `byText`, `byRole`, `byLabel`, `text`, `fire`
  (`press`, `input`, `change`, `custom`) y `unmount`.
- `fire` construye el **mismo envelope** que producción
  (`makeEnvelope`, EVENT_CONTRACT_VERSION) y llama al handler del
  `UIResult`; no inventa un contrato paralelo.
- `unmount` ejecuta `destroy()` + `dispose()` del reconciler (emite
  `delete-node` y libera effects/scopes).

No sustituye la paridad: layout, pintado, a11y nativa y backends reales
siguen en `tests/parity`, TCK y paridad geométrica. Es un arnés de
unidad de pantalla.

## Alternativas descartadas

- **Testing Library sobre jsdom** — lento y no corre en QuickJS/Hermes.
- **Un renderer de test propio** — duplicaría la semántica del
  reconciliador; el objetivo es usar el pipeline real.
- **Exportarlo desde el barrel raíz** — metería código de test en el
  bundle de producción; subpath dedicado.

## Consecuencias

- Los tests de pantalla pueden correr en milisegundos y en el mismo
  entorno DOM-free que el resto de la suite.
- `package.json` expone `./testing`; no cambia el bundle de la app.
- El arnés no modela layout (x/y/w/h) ni listas nativas; para eso están
  los carriles de paridad/TCK.

## Verificación

- `tests/unit/test-testing.test.ts` — press/input/change, búsqueda por
  texto/rol/label, handler ausente y unmount.
- `bun run typecheck` y la suite unitaria.
