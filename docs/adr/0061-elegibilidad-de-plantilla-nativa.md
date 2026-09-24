# ADR-0061 — Elegibilidad de plantilla para la lista nativa (U06)

## Estado

Aceptado — 2026-09-23.

## Contexto

La selección del path nativo (`ADR-0054/0056`) solo comprobaba
`cap native-list` + filas template + superficie de views. La plantilla
podía contener features que el inflador de filas del host no expresa —
y la diferencia era **silenciosa**:

- Un binding a un signal de **entorno** (`theme` global en un texto)
  funciona en el path JS (suscribe el signal) pero queda congelado en
  nativo — el host solo recibe `fields` del item.
- Tipos fuera del perfil de fila (`list` anidada → LinearLayout sin
  virtualización ni bindings; `text-input` sin su listener de texto;
  `scroll-view`/`canvas`/`platform-view` sin su maquinaria).
- Eventos no cableables en fila: solo `press` universal, `change`→
  switch, `input`→slider; cualquier otro moría sin listener.
- Keys de layout `STRICT_FLEXBOX` que el mini-flex de fila
  (LinearLayout + params) no puede expresar (`position`, edges,
  min/max, `flexWrap`/`flexShrink`/`flexBasis`, `alignSelf`, `zIndex`,
  `display`, `overflow`, `rowGap`/`columnGap`).

## Decisión

`nativeListEligibility(template, ctx.signals)` — walk DFS del IR que
devuelve el primer motivo de inelegibilidad o `null`:

1. **Tipos**: whitelist `column, row, text, image, button, switch,
   slider` — el resto se rechaza con el tipo en el motivo.
2. **Eventos**: `press` en cualquier tipo; `change` solo en `switch`;
   `input` solo en `slider` — espejo exacto de `wireEvent` del host.
3. **Bindings de entorno**: un `{kind:"signal"|"computed"}` o
   expresión de template cuyo nombre existe en `ctx.signals` es una
   referencia de entorno — el host nunca recibiría sus updates.
   Ambigüedad resuelta a favor del entorno (un campo que colisiona con
   un signal global es indistinguible; el path JS lo resuelve bien).
4. **Layout**: toda key de `STRICT_FLEXBOX_KEYS` fuera del set
   expresable `{width, height, flexGrow, gap, justifyContent,
   alignItems}` — visual styles viajan por `applyRowStyles` sin
   restricción.

El motivo viaja al warning de fallback: `materialization:"host"` ya lo
imprimía; `auto` ahora también lo imprime **cuando la inelegibilidad es
la causa** (la ausencia de cap sigue siendo fallback rutinario
silencioso — es la degradación diseñada, no una pérdida).

## Consecuencias

- Ninguna feature obligatoria se pierde al pasar `nativeList` de false
  a true: la plantilla inelegible cae al path JS con un warning que
  nombra la razón.
- El perfil es v1 deliberadamente estricto — cada tipo/evento/layout
  nuevo que el host aprenda a cablear amplía `NATIVE_ROW_TYPES` /
  `NATIVE_ROW_LAYOUT_KEYS` / la tabla de eventos sin cambiar el
  mecanismo.
- `flexShrink` en la plantilla de feedstress se retiró: el mini-flex
  nunca lo aplicó (peso + 0dp fijan la medida) — el ejemplo queda
  elegible sin cambio visual.
- Pendiente del audit: el corpus diferencial valor/pixel entre paths
  (hoy cubierto por tests de contrato, no de render pixel a pixel).

## Verificación

`test-native-list.test.ts` — 7 casos U06 (entorno, lista anidada,
text-input, evento, layout, auto+inelegible, elegible limpio) + espejo
ES5 en `tests/parity/native-list.js` en qjs y hermes.
