# ADR-0203 — Primitivas headless universales (Tabs/Accordion/Select/PinInput)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

El IR tiene 13 tipos de nodo y roles/estados semánticos, pero no una
capa de comportamiento reutilizable para patrones de UI comunes. Las
apps acaban repitiendo estado + roles + eventos (tabs, acordeón,
selector, PIN). `@elurjs/ui-brain` resuelve parte de esto, pero depende
de Zag.js/DOM y no corre en QuickJS/Hermes.

## Decisión

Añadir `src/primitives/` (exportado desde `@elurjs/universal`) con
**estado + prop-getters + render por defecto**, 100 % DOM-free:

- `createTabs({ items, value? })` — `role=tablist/tab/tabpanel`,
  `selected` reactivo, panel `display` reactivo; `tabProps`/`panelProps`
  para composición propia.
- `createAccordion({ items, multiple?, open? })` — secciones abiertas
  (una o varias), `expanded` + `display`.
- `createSelect({ items, value?, open? })` — combobox/listbox con
  `expanded`, `option.selected` y cierre al elegir.
- `createPinInput({ length?, value?, pattern? })` — cajas de un dígito,
  auto-avance con `NodeRef.focus()` (ADR-0202), `setDigit`/`setValue`/
  `clear`.

Cada control ofrece `render(): UIResult` como markup funcional por
defecto, y getters de estado para quien quiera su propio markup. No se
añaden opcodes: todo entra por props/estilos/semántica/eventos
existentes (ADR-0145).

## Alternativas descartadas

- **Portar Zag.js** — DOM-bound; no corre en los motores embebidos.
- **Nuevos IRNodeType por componente** — viola ADR-0145; el
  comportamiento es composición, no un tipo de nodo.
- **Solo componentes opacos** — impediría SDUI/A2UI reutilizar el
  estado; los getters + render cubren ambos.

## Consecuencias

- `src/index.ts` exporta `createTabs`, `createAccordion`, `createSelect`,
  `createPinInput`.
- Las primitivas se prueban con `renderTestScreen` (ADR-0199): 4 tests
  de estado/roles/render.
- El drag del bottom sheet, `Popover` o `Combobox` con búsqueda quedan
  fuera de esta fase (P1.3 siguiente).

## Verificación

- `tests/unit/test-primitives-headless.test.ts` — 4 casos.
- `bun run typecheck` y suite unitaria.
