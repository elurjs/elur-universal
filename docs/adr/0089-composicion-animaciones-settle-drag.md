# ADR-0089 — Composición de animaciones (`kind:"seq"`) y settle post-release de drag

Estado: aceptado. Extiende el canal de ADR-0087 sin cambiar su wire
base: añade un kind de spec (`"seq"`), dos signals externas más del
canal táctil (`_vx`/`_vy`) y el campo opcional `release` en specs
`kind:"drag"`. Cierra los dos pendientes de
`docs/propuestas/ui-worklet-capacidades-exclusivas.md`.

## Contexto

ADR-0087 entregó los drivers primitivos del contexto UI: `animate`
(timing), `spring` (física), `scroll`, `drag` y `bind`. Dos piezas de
composición quedaron declaradas pendientes:

1. **`withSequence`/`withRepeat`**: encadenar animaciones exigía
   esperar `finished` en el JsThread y lanzar el siguiente tramo — un
   salto JS entre tramos (un frame ocioso de costa, y congelado del
   todo bajo busy-wait del JsThread).
2. **Drag-to-dismiss / swipe-back**: el canal táctil entrega delta
   crudo + fase; la decisión del gesto (¿dismiss o snap-back?) y el
   asentamiento animado ocurrían sin soporte — el worklet podía decidir
   en `phase=0`, pero el viaje animado al destino tenía que volver al
   JsThread.

## Decisión

### Composición in-context: `kind:"seq"`

`WorkletRunner.sequence?(steps, iterations)` es un método **opcional**
del runner (ADR-0025). `withSequence`/`withRepeat`
(`src/animations/compose.ts`) lo usan si existe; si no, encadenan por
`finished` con `chainAnimation` — semántica idéntica, un salto JS por
tramo.

- `AnimationStep` = `{kind:"animate", wk, timing} |
  {kind:"spring", signal, to, config}` — el discriminante coincide con
  el kind serializado del spec.
- El spec `kind:"seq"` serializa TODOS los tramos una sola vez:
  `steps[]` con `src`+`capture`+`timing` por tramo animate, y
  `name`(global)+`spring{}` por tramo spring. `spec.capture` usa
  pseudo-locales únicos (`seq<i>:<local>`) cuya única función es
  sembrar `values` y producir los `finals` de la unión de signals — el
  modelo JS recibe el estado final de todas.
- En el prelude, `__uiwkStepTiming`/`__uiwkStepSpring` son los drivers
  compartidos de tramo: los consumen las entradas top-level, los steps
  de la seq y el settle de drag. Un step spring se siembra perezoso
  (`x`/`v` del valor real al primer tick del tramo) — parte donde lo
  dejó el tramo anterior.
- `iterations` del spec es de la composición entera (`-1` = infinito,
  `0` = resuelve sin correr); el `timing.iterations` de cada paso
  sigue siendo válido dentro del tramo.
- Claims compositor: el spec `kind:"seq"` reclama la unión de binds de
  todos sus tramos por toda su vida (§conflicts de ADR-0087) — un
  tramo futuro ya disputa el target desde el registro.

### Settle post-release de drag: `release` + `_vx`/`_vy`

El gesto entero (seguir, decidir, asentar) corre en el contexto UI:

- `VelocityTracker` en `attachDrag` alimenta `__drag_<id>_vx|_vy` en
  unidades lógicas/s al soltar (0 en DOWN/MOVE). La fn del worklet pasa
  a `(dx, dy, p, vx, vy)`. ACTION_CANCEL evalúa igual que UP — la
  decisión final es del worklet.
- `worklet(fn, {release: {drive, target, commit?, spring?}})` declara
  el settle: al evaluar `p=0`, el worklet escribe el destino en la
  scratch `target` y la decisión en `commit`; el prelude arma entonces
  un spring in-context sobre `drive` (lazy-seed desde el translate al
  soltar) hacia el valor de `target`.
- Al asentar: `commit`≠0 → la entrada termina (`done` con `finals` —
  la decisión vuelve al modelo); `commit`=0 → snap-back y la entrada
  **rearma** para el gesto siguiente sin emitir done.
- Un gesto nuevo (dirty con `p`≠0) interrumpe el settle y devuelve el
  control al feed — re-agarre mid-settle no pelea con el spring.
- `__uiwkHasActive` cuenta entradas en settle como frame-driven — el
  Choreographer sigue posteando hasta el reposo.

### Helper declarativo: `swipeDismiss`

`swipeDismiss({signal, dismissed, axis, threshold, fling, offscreen,
spring, onDismiss})` (`gestureWorklets.ts`) genera el worklet completo
sobre el canal crudo — sin tocar el reconciler ni la API `dragFx`:

- Sigue el dedo en el eje anclado al translate vigente (scratch
  `anch` — el patrón scratch-signal de ADR-0087 §gestures).
- En `p=0` decide: `|x| ≥ threshold` (default 96) o fling alineado
  `v·dir > fling` (default 800 lógicas/s) → commit hacia
  `±offscreen` (default 480) con `dismissed=1`; si no, snap-back a 0.
- `onDismiss` corre en el JsThread cuando el `finals` devuelve
  `dismissed=1` (watch sobre la signal real) — navegar o desmontar es
  decisión del modelo, no del contexto UI.
- El `src` se genera con las constantes horneadas en el literal —
  la captura por closure no existe en el contexto remoto (ADR-0088).

## Alternativas descartadas

- **Secuencia por `finished` únicamente**: cada tramo pagaría un salto
  JsThread y moriría bajo busy-wait — la composición dejaría de ser
  una capacidad UI-thread real.
- **Decisión de dismiss en Kotlin** (umbral/velocidad en el host):
  convierte cada UX de gesto en un campo del spec — la semántica del
  gesto pertenece al worklet (misma razón por la que el feed es delta
  crudo).
- **Reusar `timing.iterations` para la composición**: las iteraciones
  de un tramo y las de la secuencia son ejes ortogonales; mezclarlos
  en un solo campo rompe el spec de `animate` existente.
- **`swipeDismiss` como API nativa separada** (`attachSwipe`):
  duplicaría el canal táctil; el canal crudo + release ya expresan la
  semántica sin código de host nuevo.

## Consecuencias

- `AnimationStep.kind` queda reservado (`"animate"|"spring"`) — un
  driver nuevo de tramo requiere extender el tipo y el prelude.
- El settle de drag fija el destino al valor de `target` **en el
  momento de la evaluación de `p=0`** — un write tardío del worklet a
  la scratch no redirige el spring en curso.
- `withRepeat` con tramo `animate` solo usa `timing.iterations` — no
  crea spec `seq`; cualquier otra forma (spring, o seq real) cruza por
  `runner.sequence`/cadena.
- Los finals de un `kind:"seq"` reportan la unión de signals
  capturadas — el modelo refleja el estado visual final completo, no
  solo el del último tramo.
