# ADR-0206 — A2UI: Tabs, Modal, ChoicePicker e Icon del catálogo básico

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

El adaptador A2UI (`src/sdui/a2ui.ts`) materializaba Text/Image/Row/
Column/List/Card/Button/Divider/CheckBox/TextField/Slider/
DateTimeInput. Cuatro componentes del catálogo básico v0.9 seguían
degradando a `[Componente: no soportado]`:

`Tabs`, `Modal`, `ChoicePicker` e `Icon` (además de Video/AudioPlayer).

La causa no era falta de IR: roles, `selected`/`checked`, `when`,
`display` y eventos `press`/`input` ya existen. Faltaban dos piezas en
el dialecto: pertenencia a arrays (`includes`) y concatenación de
arrays (`arrayConcat`) para la multiselección de `ChoicePicker`.

## Decisión

### Dialecto (aditivo)

- `Expr` gana `{ includes: [Expr, Expr] }`:
  - array → pertenencia estricta (`===`);
  - string → substring;
  - otro → `false` (totalidad, sin lanzar).
- `Expr` gana `{ arrayConcat: Expr[] }`: aplana arrays y anexa
  escalares. `concat` sigue siendo concatenación de strings (no se
  cambia su semántica).
- `validateExpr` valida aridad y tipo de array. Clientes viejos que no
  conozcan las ops fallan cerrado en la validación; la forma del
  envelope no cambia, por eso `SDUI_VERSION` no sube.

### Componentes

- **`Tabs`** → `column` con `row role=tablist`, un `button role=tab`
  por pestaña (`selected` ligado a una signal local
  `__a2ui_tab_<id>`, press → `set`) y cada `child` envuelto en
  `when` con `role=tabpanel` y label del título.
- **`Modal`** → `trigger` (se le antepone `set(open) al press`
  existente) + `column role=dialog` con `when`. Incluye botón
  "Cerrar". Es un diálogo **en flujo**: el posicionamiento flotante y
  el focus trap pertenecen a la capa de overlays (ADR-0200).
- **`ChoicePicker`** →
  - `mutuallyExclusive` → `radiogroup`/`radio` con `checked`; soporta
    value array (`get 0`) o string (compatibilidad).
  - `multipleSelection` → `group`/`checkbox` con `checked` vía
    `includes`; el press escribe el array nuevo con
    `arrayConcat`/`if` (mantiene seleccionados + toggle del pulsado).
  - `value` con path `/x` escribe la signal del data model; literal
    usa una signal local `__a2ui_choice_<id>`.
  - `displayStyle:"chips"` → `row` con wrap.
  - `filterable:true` añade un `text-input` ligado a
    `__a2ui_query_<id>` y oculta opciones cuyo label no contiene la
    query (substring, **case-sensitive**; sin `lower` en el dialecto).
- **`Icon`** → `text` con `role=img` y label. Los nombres del catálogo
  básico se mapean a glifos Unicode (`ICON_GLYPHS`); un nombre
  dinámico (`{path}`) baja a `switch` con un caso por glifo y default
  con el valor crudo. `{svgPath}` usa un glifo genérico + diagnóstico
  (el path vectorial portable sigue pendiente).

### Estado local

`TranslateCtx.locals` recoge las signals internas del renderer.
`envelope()` las declara **solo si el data model no aporta la misma
clave** (el binding del agente tiene prioridad). `scan()` ahora también
recorre `when`, `switch`, `then`, `else`, `default` y `cases` para
declarar refs del modelo que aún no tienen valor durante el streaming.

## Límites declarados

- `Video` y `AudioPlayer` siguen en fallback visible con diagnóstico:
  no hay nodo de media portable en el IR.
- `Icon` con `svgPath` no renderiza el path; requiere `svgPath`
  compartido (Path2D/Android Path/Skia).
- `Modal` no es flotante ni atrapa foco.
- `Tabs`/`Modal` usan estado local por superficie: un `updateComponents`
  estructural que regenere el envelope vuelve al estado inicial (la
  sesión viva O(1) es P2.1).
- El filtro de `ChoicePicker` no normaliza mayúsculas.

## Alternativas descartadas

- **Añadir `contains`/`toggle` como intents** — más superficie de
  contrato que dos ops puras de expresión.
- **Cambiar `concat` para arrays** — rompería la interpolación de
  strings existente.
- **Modal como overlay real desde A2UI** — el envelope no monta la
  capa de overlays; requiere `mountA2uiSurface` (P2.1).
- **Fuente de iconos embebida** — empaquetar TTF/woff y licencias es
  una fase propia; Unicode cubre el catálogo con `role=img`.

## Consecuencias

- Los cuatro componentes dejan de emitir `[no soportado]`.
- El vocabulario de expresiones crece de forma aditiva; los tests de
  validación/aridad cubren las dos ops nuevas.
- `Tabs`/`ChoicePicker`/`Modal` son interactivos en los tres backends
  sin opcodes nuevos: todo baja a roles, estilos, `when` y eventos.

## Verificación

- `tests/unit/test-sdui-a2ui.test.ts` — Tabs (selección/paneles),
  Modal (abrir/cerrar), ChoicePicker (single + multiple escriben el
  model) e Icon (estático/dinámico).
- `tests/unit/test-sdui-expr.test.ts` — `includes` (array/string/
  totalidad) y `arrayConcat`.
- `tests/parity/sdui-a2ui.js` — qjs/Hermes: envelope válido sin
  fallbacks, press de tab y multiselección.
- `bun run typecheck` y suite unitaria.
