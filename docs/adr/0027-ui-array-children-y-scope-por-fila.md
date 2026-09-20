# ADR-0027 — ui`` acepta arrays de hijos + scope de signals por fila

Estado: aceptado — 2026-09-12

## Contexto

La prueba de estrés real (`tests/device/feed-stress.ts`, feed interactivo con
virtualización, imágenes remotas y navegación) expuso dos huecos que ninguna
suite automática había cubierto:

1. **Arrays de hijos interpolados.** `${items.map(i => ui`…`)}` — el patrón
   estándar de composición — caía a `String(v)` y renderizaba
   `[object Object],…` en pantalla. `ui`` ya soportaba UIResult/IRNode
   sueltos; faltaba el array.
2. **Scope de signals en filas de lista.** `renderListItem` (path factory
   `render: (it) => ui`…``) hace merge de las signals de la fila sobre
   `ctx.signals` y lo restaura al terminar. Los `effect` de text/style/props
   re-buscan la signal por nombre en `ctx.signals` — que para entonces ya es
   el scope padre. Resultado: mount correcto (`♥ 37`), pero cada update en
   vivo resolvía la signal como ausente y emitía `♥ ` (texto vacío) — y los
   update-style/update-props de la fila morían en silencio.

## Decisión

1. `ui`` acepta `unknown[]` en posición de hijo: cada elemento pasa por el
   mismo pipeline que una interpolación individual (UIResult → splice+merge
   de registries; IRNode → hijo, con `__repeat`; Signal → text expr;
   escalar → chunk de texto). Los arrays no anidan un contenedor extra.
2. Los `effect` del reconciler capturan la signal/scope activos al render
   (`const scope = ctx.signals`), nunca re-consultan `ctx.signals`. Es un
   invariante del reconciler: el mapa de signals es mutable por fila; las
   suscripciones deben sobrevivir al restore.

## Alternativas descartadas

- **Fragmento contenedor explícito** para arrays: añade un nodo fantasma al
  árbol (rompe índices keyed, layout y paridad con JSX-children). El array es
  azúcar de composición, no un nodo del IR.
- **Signals por copia inmutable del scope** en vez de restore: más memoria por
  fila y el bug sigue latente en cualquier lectura diferida del mapa.
- **Coalescing de eventos continuos fuera del bridge**: se consideró en app;
  la decisión final vive en `JsThread.postCoalesced` (ver
  `ElurRenderer` onScroll / SeekBar fromUser). Documentado aquí porque la
  observación que lo motivó es la misma sesión de estrés: scroll rápido
  encolaba ~430 eventos y la ventana virtualizada se montaba con segundos de
  retraso (filas en posiciones ya rebasadas → hueco visual). El runtime solo
  necesita el último estado.

## Consecuencias

- `ui`` DSL: `UIResult[]`, `IRNode[]`, arrays mixtos y anidados soportados en
  posición de hijo. Sin cambio de ABI ni de IR (azúcar del template).
- Updates reactivos dentro de `repeat` con factory funcionan para text,
  style y props — antes solo el mount era correcto.
- `onScroll` (y SeekBar `fromUser`) se coalescen latest-wins en el bridge:
  la cola JS ve como mucho un evento pendiente por clave.
- Tests: `test-ui.test.ts` (arrays) + `test-keyed-list.test.ts` (scope por
  fila) + `tests/parity/ui-array.js` (qjs + hermes).
