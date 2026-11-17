# ADR-0210 — Primitivas de navegación fase 3 (Menu/TreeView/Pagination)

Fecha: 2026-11-14 · Estado: aceptado

## Contexto

ADR-0203 y ADR-0205 dejaron pendientes `Menu`, `TreeView` y
`Pagination`, los tres patrones de navegación/listado que la auditoría
P1.3 seguía listando. No hay implementación previa en `src/` ni en
`packages/`; portar Zag/Radix no es viable (DOM-bound).

## Decisión

Nuevo `src/primitives/navigation.ts`, exportado desde
`@elurjs/universal`, con el contrato de las fases anteriores: estado +
prop-getters + `render()` por defecto, DOM-free y sin opcodes.

- **`createMenu`** — `role=menu`/`menuitem`, trigger `button` con
  `expanded`, apertura/cierre, `active` para el resaltado de teclado
  (↑/↓ saltan `disabled`, Enter elige, Escape cierra), cierre al elegir
  (`closeOnSelect`) y `danger` para acciones destructivas. Al cerrar se
  limpia `active` (es un `aria-activedescendant` lógico, no selección
  persistente).
- **`createTreeView`** — `role=tree`/`treeitem`, `expanded` en nodos
  con hijos, `selected` único, `disabled`, indentación por profundidad,
  expandir/colapsar al pulsar la fila y `nodeProps`/estado para
  composición. El glifo `▸/▾/•` es reactivo (`computed`).
- **`createPagination`** — página 1-based, `pageCount` estático o
  signal, ventana de N botones centrada y acotada a los extremos,
  `previous`/`next`/`goTo` con clamp, `selected` en la página actual y
  `disabled` en los bordes. `role=navigation` + label.

Los getters (`triggerProps`, `menuProps`, `itemProps`, `nodeProps`,
`pageProps`) permiten markup propio; `render()` es el funcional.

## Límites declarados

- **Menu**: el foco permanece en el trigger (no hay focus trap ni
  `aria-activedescendant` en `SEMANTIC_PROPS`); un click-fuera no cierra
  (la app/overlay lo compone). El resaltado usa `selected` como estado
  visual/accesible.
- **TreeView**: sin virtualización; para árboles grandes se compone con
  `list` o se pagina. Sin multi-selección ni drag.
- **Pagination**: sin elipsis ("…") ni input "ir a página"; la ventana
  de botones se recalcula al cambiar página. No emite `change`; la app
  observa la signal `page`.

## Alternativas descartadas

- **Nuevos IRNodeType** — viola ADR-0145; roles/estados/eventos alcanzan.
- **Focus trap dentro de Menu** — pertenece a overlays (ADR-0200).
- **Árbol virtualizado en el primitivo** — duplicaría `list` y su
  contrato de ventana/reciclaje.

## Consecuencias

- `@elurjs/universal` exporta los tres controles; la superficie de
  primitivas queda en 14.
- No cambia la matriz de capacidades, el wire ni los backends.
- La auditoría P1.3 queda cerrada salvo el `Combobox` adaptativo
  (BottomSheet/Popover) y `aria-activedescendant`.

## Verificación

- `tests/unit/test-primitives-navigation.test.ts` — 3 casos con
  `renderTestScreen`: menú (teclado/disabled/cierre), árbol
  (expandir/colapsar/selección/roles) y paginación (ventana, límites,
  selección).
- `bun run typecheck` y suite unitaria.
