# ADR-0125 — Paridad visual Android: botones, padding de hojas y barras del sistema

Estado: implementado — 2026-10-05. Sin cambio de ABI ni de IR: corrige el
aplicador Android (`ElurRenderer.kt`) y el árbol Yoga (`elurYoga.cpp`) para
que pinten lo mismo que el backend web con el mismo Display List.

## Contexto

La app de referencia `examples/mareas` (propuesta `dx-y-paridad.md`) pintó por
primera vez un diseño real en ambos targets. El mismo árbol `ui``` dio en
Android seis diferencias que ningún test detectaba:

1. `Button` heredaba del tema Material el texto en mayúsculas, la elevación al
   pulsar y un `minWidth` de 88 dp — en web `<button>` pinta el texto tal cual
   y mide su contenido.
2. El hijo `text` de un `button` se absorbe como label del `Button` nativo y
   su estilo (color, fuente, tamaño) se aplicaba a la vista absorbida, que no
   se monta: el label quedaba con el estilo del tema (texto oscuro sobre fondo
   oscuro en modo noche).
3. `padding` en una hoja (`text`, `text-input`, `button`) agrandaba la caja en
   Yoga pero el contenido se pintaba pegado al borde: la View no llevaba el
   padding. En web el padding insetea el contenido.
4. Con edge-to-edge, la franja de status/nav bar mostraba el fondo del tema
   Material (lila), ajeno a la app y roto en temas oscuros.
5. El placeholder de `text-input` usaba el color de hint del tema: invisible
   sobre fondos oscuros.
6. Un `text` con `display: none` (rect 0 legítimo) disparaba el guard de
   "hoja en rect 0" y se re-medía cuatro veces por frame.

## Decisión

- **Button neutro**: `isAllCaps = false`, `stateListAnimator = null`,
  `minWidth = minimumWidth = 0` (además de las alturas mínimas a 0 que ya
  tenía) y `background = null` — el drawable Material pinta una píldora
  con insets ópticos sin padding de contenido (el label desbordaba la
  píldora una vez medido a ancho de texto); web declara `appearance:none;
  background:transparent` y este es el mismo contrato. Las mayúsculas solo
  existen vía `textTransform`.
- **Estilo del texto absorbido**: `update-style` sobre un hijo absorbido
  reenvía al `Button` las claves tipográficas (`BUTTON_TEXT_KEYS`: color,
  fontSize, fontWeight, fontFamily, fontStyle, letterSpacing, textDecoration,
  lineHeight); al absorber se reenvía el estado acumulado (`styleStates`), y
  la re-medida se marca sobre el `Button`.
- **Padding de hojas — modelo único**: la View lleva el padding
  (`applyLeafPadding`, precedencia de Yoga: borde físico > lógico según
  dirección > eje > `padding`) y la medida de texto ya lo incluye
  (`compoundPadding`/`extendedPadding`). Para no contarlo dos veces, Yoga
  **ignora** las claves `padding*` en nodos con measure func (`yogaSetStyle`,
  `yogaRowStyle`) y limpia el padding de un `button` cuando pasa a hoja medida
  al absorber su texto.
- **Barras del sistema**: el fondo resuelto de cada View se registra
  (`backgroundByView`); cuando cambia el fondo de una pantalla hija del shell o
  cambia la pantalla en cima (insert/remove), `container` toma ese color y los
  iconos de status/nav bar se invierten por luminancia
  (`WindowInsetsControllerCompat`).
- **Placeholder**: `color` en un `EditText` fija también el hint al mismo color
  con alfa 0x99 — misma regla que `::placeholder{color:currentColor}` en web.
- **Guard de rect 0**: solo considera Views visibles.

## Alternativas descartadas

- *Padding en la medida en lugar de en la View* (restar el padding de la
  medida y aplicarlo solo en Yoga): exigía tocar las dos rutas de medida
  (off-UI y `view.measure`) y aun así el texto seguiría pegado al borde, porque
  el inset visual solo lo da el padding de la View.
- *API explícita para el color de las barras*: la regla "las barras toman el
  fondo de la pantalla visible" es lo que hacen las apps nativas y no añade
  superficie; un override explícito puede llegar con el tema
  (`dx-y-paridad.md` §3.7) si hace falta.
- *Estilizar el `Button` vía tema XML*: rompería la paridad en hosts
  embebidos con otros temas; el renderer debe ser autosuficiente.

## Verificación (2026-10-05, emulador Pixel 7 API 35 KVM, ρ=2.625)

- Recorrido de Mareas con `uiautomator` + `input tap`: píldoras con tipografía
  serif y color correcto en día y noche, botón favorito relleno, placeholder
  visible en ambos temas, barras del sistema del color de la pantalla y con
  iconos claros en modo noche; simulación tablet 2560×1600 @320 dpi.
- `gradlew testDebugUnitTest` 89/89; vitest 74/74 archivos (764 tests);
  paridad QuickJS+Hermes 68/68.

## Consecuencias

- El padding de las hojas tiene una sola fuente de verdad (la View); cualquier
  hoja medida nueva debe medir incluyendo su padding.
- Los botones del framework no heredan apariencia del tema del host; su aspecto
  sale entero del estilo.
- La paridad visual necesita una red propia (runner geométrico web↔Android,
  `dx-y-paridad.md` §3.16): estos seis fallos solo aparecieron al pintar.
