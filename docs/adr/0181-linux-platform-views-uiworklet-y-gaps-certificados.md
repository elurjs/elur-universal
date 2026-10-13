# ADR-0181: Linux — platform views, uiWorklet por fallback declarado y gaps certificados en TCK

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

Tras ADR-0178 la matriz de capacidades nombraba Linux, pero tres huecos
seguían siendo solo prosa:

- `platform-view` era `— (sin platform views)` en el catálogo aunque el
  wire (ops 14–16, ADR-0080 §13) y el reconciler ya emitían las ops; el
  host caía al `warnOnce` de desconocidas.
- `uiWorklet` no declaraba cap — el fallback existía pero sin decisión
  registrada ni verificación.
- Los gaps sin equivalente GTK4 (`semantics.actions`, `enterkey`,
  `shell`/`activeTab`) emitían warnOnce o aceptaban en silencio, sin un
  carril que certificara que la señal existe.

## Decisión

### Platform views (implementadas, paridad ADR-0080 §13)

`ElurPlatformViewSource` en `elur_modules.h` (port de la interface
Kotlin): el módulo declara `view → factory(nodeId, emit) → GtkWidget`.
`createPlatformView` resuelve contract-first — la factory declarada por
el módulo gana; el registry ad-hoc por proceso
(`Applicator::registerPlatformView`, paridad `PlatformViews`) queda como
escape hatch. Sin ninguna de las dos → `warnOnce` y el nodo no se crea
(mismo observable que Android: la vista inexistente no entra al árbol).

El resto del contrato viaja sin cambios:

- `update-platform-view-props` = el mismo bucle de `update-props`
  (paridad `updateProps` → `applyPropsOnView`).
- `set-platform-view-visible` → `gtk_widget_set_visible`.
- Eventos propios de la vista: `attach-event` sobre nodo PV guarda el
  bind sin controller GTK; `pvEmit` enruta por `n.events[event]` — sin
  attach vivo el evento se descarta (gate `pvHandlers`). El bind muere
  con el nodo en `delete-node`.

### uiWorklet — fallback declarado, no segundo contexto

Linux NO declara la cap `uiWorklet`: es un host de hilo único
(ADR-0158) — el contexto QuickJS-ng **es** el hilo de UI y
`requestFrame` → `gtk_widget_add_tick_callback` ya entrega vsync real
(certificado por el carril de sesión). Un segundo `JSContext` correría
en el mismo hilo y escribiría por las mismas ops: el único delta sería
aislamiento de globals para código generado — cero cambio observable.
`MainThreadRunner` es el fallback **declarado** del contrato
(`src/backends/native/hostAbi.ts`), no una ausencia.

### Gaps certificados, no documentados

La clasificación honesta distingue *inalcanzable por API* de *rechazado
con causa* — solo `enterkey` es lo primero:

- `enterkey` — **inalcanzable por plataforma**: GTK4 no tiene API de
  hint para la tecla Enter (es concepto de teclado virtual). `approx`
  declarado: aceptada sin portador, Enter=submit certificado por
  TCK-EV-SUBMIT (nota TCK-GAP-ENTERKEY).
- `semantics.actions` — **spike viable, no implementado**: el
  `GtkAccessible` genérico no expone acciones por instancia, pero un
  `AtspiObject` custom por nodo podría implementar la interfaz Action
  — esfuerzo sustancial, no imposibilidad. Mientras tanto `warnOnce`
  `semantics: actions→AT-SPI` — TCK-GAP-ACTIONS afirma el warn (la
  prop no se traga).
- `shell`/`activeTab` — **decisión de diseño**: la barra de tabs es
  cromo móvil sin equivalente en desktop. `warnOnce` `prop-pendiente`
  — TCK-GAP-SHELL.
- Delegado `layout`, scrollbars de cromo, `flushBinary` —
  **rechazados con causa, no inalcanzables**: `layout` no tiene
  consumidor (canal abierto por `layoutParams`); scrollbars son cromo
  que `GtkScrolledWindow` ya dibuja (controlable por
  `set_overlay_scrolling` si el contrato lo pide); `flushBinary`
  optimiza una frontera de serialización que en Linux no existe
  (`flushOps` pasa JSValue in-process). Ninguno llega al host porque
  el reconciler no emite esos caminos sin su cap.

## Verificación

- `cli/tck-platform-linux.mjs`: **36/36** — cinco carriles PV nuevos
  (create, missing-factory, evento propio, props `disabled`→sensitive,
  teardown por nav-pop) + dos aserciones de gap + una nota.
- Factory de contrato real: `ElurTckModule` implementa
  `ElurPlatformViewSource` con `tck → probe` (GtkButton que emite
  `probeTap` por `clicked` — un GtkGestureClick ajeno quedaría denegado
  porque el botón reclama la secuencia).
- Regresión: sesión 35/35, módulos 17/17, unitaria y paridad sin tocar —
  el cambio es íntegro host-side.

## Consecuencias

- La matriz de plataforma honesta ya no es solo advertencia: cada `no`
  tiene o implementación o un carril que afirma su señal.
- `uiWorklet` en Linux queda decidido (no "futuro"): si un consumidor
  demuestra una necesidad de aislamiento real, el segundo contexto es
  técnicamente viable (`JS_NewContext` in-process) — se reabre con un
  caso concreto, no por completitud nominal.
- Resto de ops desconocidas (native-list, layout delegado, batch-update)
  siguen en `warnOnce` — caps que el bridge no declara y que el
  reconciler no emite para este host.
