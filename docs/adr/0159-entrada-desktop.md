# ADR-0159 — Entrada de puntero y teclado: vocabulario desktop (EVENT_CONTRACT 4)

Estado: **decisión aprobada — implementación diferida** al primer host
desktop (`targets/linux`, fase 1). El bump `EVENT_CONTRACT_VERSION`
3→4 y los emitters aterrizan en un solo commit junto al aplicador que
los consume; bump prematuro rompería el parse fail-closed de envelopes
entre hosts y apps desalineados.

## Contexto

El vocabulario de eventos (ADR-0047/0152) es táctil:
`press/scroll/focus/blur/input/composition/change/select/action`. Los
targets de escritorio (Linux GTK4, Windows WinUI 3 — propuesta
`docs/propuestas/targets-nativos-nuevos.md` §4) exponen tres huecos de
entrada que las apps reales esperan y que web emitiría gratis.

## Decisión

**Vocabulario nuevo (EVENT_CONTRACT 4):**

| Evento | Payload | Semántica |
| --- | --- | --- |
| `pointer` | `{phase:"enter"|"leave"|"move", x, y}` | Hover/movimiento de puntero (mouse, trackpad, lápiz). `x/y` en unidades lógicas relativas al nodo. |
| `contextmenu` | `{x, y}` | Activación de menú contextual: right-click en desktop; el host móvil puede mapear long-press — la semántica es "menú contextual", no el botón. |
| `key` | `{key, ctrl?, alt?, shift?, meta?}` | Tecla física. `key` usa el vocabulario DOM `KeyboardEvent.key` ("Enter", "Escape", "a", "F5") — los hosts nativos traducen su keycode. |

Reglas:

- `attach-event` ya transporta el nombre — no hay op nueva, solo
  vocabulario. Los tres eventos son **de suscripción**: el host los
  entrega solo si el nodo tiene handler (los hosts no espamean move).
- `pointer` no incluye `down`/`up` — eso sigue siendo `press` (la
  semántica de activación no cambia: un click y un tap son `press`).
- En web los tres son mapeo directo de `pointerenter/leave/move`,
  `contextmenu`, `keydown`. En Android se emiten si el SO los entrega
  (mouse en tablets/chromebooks) — nunca sintetizados.

**Decisiones de política que NO son contrato** (quedan declaradas aquí
para que ningún host las improvisé):

| Tema | Decisión |
| --- | --- |
| Scrollbars | Cromo del host (`GtkScrolledWindow`/ScrollViewer con barra, thumb Android) — ficha de divergencia, nunca prop IR |
| Cursor de mouse | Heurística del host: nodos con `press`/links → cursor `pointer`; sin prop IR |
| Texto seleccionable | `text` no es seleccionable (paridad móvil); `input`/`textarea` lo es por el widget real |
| Back sin origen físico | Desktop: `Alt+←` emite `__elur_back` (convención navegador) |
| suspend/resume | Solo `close` real en desktop; minimize no suspende JS |
| Multi-ventana | Fuera de scope v1 — una ventana por proceso (iPad multi-scene igualmente) |
| Focus traversal | Orden Tab = orden de documento de nodos `focusable`; ring = cromo del host |
| `elur.app.json` | Sección opcional `window {width,height,minWidth,minHeight,resizable,title}` — proyecta a cada target desktop; la añade `gen-host-integration` al materializar el host |

## Consecuencias

- `src/events.ts`: `EVENT_CONTRACT_VERSION` 3→4 + tres entradas en
  `EventDataMap` — a ejecutar con el aplicador Linux, no antes.
- Web emite los tres gratis (DOM); el mismo commit los lleva para no
  dejar paridad rota.
- `elur.app.json`: la sección `window` es aditiva — hosts que no la
  leen la ignoran (sin bump de schema: es config, no contrato).
