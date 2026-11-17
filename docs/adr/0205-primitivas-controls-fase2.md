# ADR-0205 — Primitivas headless fase 2 (controles)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

ADR-0203 añadió Tabs, Accordion, Select y PinInput. La auditoría P1.3
seguía debiendo los controles de formulario y disclosure más usados:
stepper numérico, valoración, segmentos, pasos, tooltip, popover y
combobox con búsqueda. Portar Zag.js no es viable (DOM-bound).

## Decisión

Añadir `src/primitives/controls.ts`, exportado desde
`@elurjs/universal`, con el mismo contrato de ADR-0203: **estado +
prop-getters + `render()` por defecto**, DOM-free y sin opcodes nuevos.

- **`createNumberInput`** — clamp min/max, paso, precisión y formato.
  Semántica `spinbutton` (`valueMin`/`valueMax`/`valueNow`/`valueText`)
  en el `text-input`; botones −/+ con `role=button`.
- **`createRatingGroup`** — `radiogroup` con N `radio`, estado `checked`
  y `allowClear`; los puntos se pintan con `★/☆` y cada radio lleva
  `label` accesible.
- **`createSegmentedControl`** — selección única `radiogroup/radio`
  (`checked`) para 2–4 segmentos visibles.
- **`createSteps`** — índice acotado (`goTo/next/previous`), `status`
  computed ("Paso N de M") y un botón `selected` por paso.
- **`createTooltip`** — `open` por `pointer` enter/leave, `focus`/`blur`
  y `longPress` (táctil); el contenido viaja también como `hint`
  (`aria-description` / `hintText` / descripción GTK). El tooltip es un
  nodo `role=tooltip` con `display` reactivo.
- **`createPopover`** — trigger `button` con `expanded` y panel
  `role=dialog` con `display` reactivo. En flujo: el posicionamiento
  flotante pertenece a la capa de overlays (ADR-0200), no al primitivo.
- **`createCombobox`** — búsqueda por substring, `listbox`/`option`,
  teclado ↑/↓/Enter/Escape, `aria-expanded`, selección con cierre,
  resaltado por teclado (`active`) y `submit` del IME para seleccionar.
  La opción seleccionada se muestra en el input cuando está cerrado.

Los getters (`inputProps`, `itemProps`, `triggerProps`,
`contentProps`, …) permiten composición propia; `render()` es el markup
funcional por defecto.

## Límites declarados

- **Combobox**: no emite `aria-controls`/`aria-activedescendant` (no
  están en `SEMANTIC_PROPS`); el foco permanece en el input y la opción
  activa se comunica visualmente. Añadirlos exige ampliar el
  vocabulario semántico (ADR + `SEMANTICS_VERSION`).
- **Popover/Tooltip**: sin posicionamiento flotante ni detección de
  click-fuera; para eso se compone con overlays (`createModal`,
  `createBottomSheet`) o el host.
- **Steps** no bloquea pasos futuros: la política (solo avanzar,
  validar) es de la app.

## Alternativas descartadas

- **Portar Radix/Zag** — DOM y eventos de plataforma; no corre en
  QuickJS/Hermes.
- **Nuevos IRNodeType** — viola ADR-0145; todo entra por roles,
  estados, estilos y eventos existentes.
- **Un `Combobox` con lista virtual propia** — duplicaría `list`; el
  primitive asume listas cortas de opciones.

## Consecuencias

- `@elurjs/universal` exporta los 7 controles nuevos.
- La superficie de primitivas queda en 11 componentes; siguen fuera
  `Menu`, `TreeView`, `Pagination`, `NumberInput` con máscara localizada
  y `Combobox` con `aria-activedescendant`.
- No cambia la matriz de capacidades ni el wire: son composiciones del
  vocabulario existente.

## Verificación

- `tests/unit/test-primitives-controls.test.ts` — 7 casos con
  `renderTestScreen` (estado, roles/estados, render y eventos de
  pointer/focus/teclado).
- `bun run typecheck` y suite unitaria.
