# ADR-0118 — Vocabulario Yoga 3.2.1: bordes lógicos, boxSizing, static, contents, baseline

Estado: implementado — 2026-10-02.

## Contexto

ADR-0110 vendored Yoga 3.2.1 pero el wrapper (`elurYoga.cpp`) solo
exponía el subconjunto flexbox de L1: `alignContent`, `aspectRatio`,
`boxSizing`, `direction` por nodo, edges lógicos (Start/End/Inline/Block),
`position:static`, `display:contents`, baseline y widths de borde por
edge quedaban inalcanzables aunque el motor los soporta. El documento
maestro los prometía; §5.3 de PENDIENTES exigía exponerlos de verdad.

## Decisión

Ninguna clave nueva de wire: `update-style` ya es opaco JS→C++
(`dlEncoder` → `yogaSetStyle`), así que ampliar el vocabulario es
extender el switch del wrapper + `StyleKey`/validación del esquema
(`src/ir/schema.ts`). Web lo recibe gratis — el aplicador es genérico
camelCase→CSS y todas las claves tienen equivalente CSS nativo.

| Clave | Semántica | Android | Web |
| --- | --- | --- | --- |
| `alignContent` | reparto del cross axis en wrap multilínea | `YGNodeStyleSetAlignContent` (incl. `baseline`, `space-evenly`) | CSS `align-content` |
| `aspectRatio` | ratio w/h numérico | `YGNodeStyleSetAspectRatio` — **unitless**: usa `num` crudo, nunca el valor ×density (bug detectado on-device: `h=w/(r·ρ)`); min/max ganan al ratio | CSS `aspect-ratio` |
| `boxSizing` | `content-box` suma padding+border fuera del width declarado | `YGNodeStyleSetBoxSizing` | CSS `box-sizing` |
| `direction` | `ltr`/`rtl` por nodo y descendientes: resuelve Start/End e invierte el orden flex | `YGNodeStyleSetDirection` | CSS `direction` |
| `padding*/margin*Inline\|Block(Start\|End)` | spacing por borde lógico | `edgeOf` extendido → `YGEdgeStart/End/Horizontal/Vertical/Top/Bottom` | CSS logical props |
| `inset`, `inset*` | offsets por borde (físico y lógico) | `YGNodeStyleSetPosition*` | CSS `inset*` |
| `position:static` | en flujo, ignora top/left | `YGPositionTypeStatic` | CSS `position:static` |
| `display:contents` | el nodo no genera caja; los hijos se elevan al flex del abuelo | `YGDisplayContents` + **aproximación de emisión** (ver abajo) | CSS nativo |
| `alignItems/alignSelf:baseline` | alineación por línea base | `YGBaselineFunc` → `ElurRenderer.baselineNode` (StaticLayout off-UI para texto; `view.baseline`; fallback `h`) | CSS `baseline` |
| `border*Width` por edge | Yoga reserva el espacio por edge | `YGNodeStyleSetBorder` por edge; el **stroke visual sigue siendo uniforme** (`borderWidth`) — Yoga lo usa solo como reserva | CSS per-edge real |

## `display:contents` en Android — aproximación documentada

Yoga calcula el nodo `contents` como 0×0 en (0,0) y entrega los hijos
en coordenadas del abuelo — márgenes correctos de fábrica. Pero una
`View` 0×0 no despacha `draw` a sus hijas bajo HWUI aunque el clip esté
desactivado (verificado on-device: hijas presentes en el árbol Yoga,
ausentes en pantalla y en `uiautomator dump`).

La emisión expande el bounds de la View `contents` al **bbox de todas
sus hijas** (máx. right/bottom acumulado por hija — un bug inicial solo
expandía hasta la primera hija con `h>0`, la segunda quedaba fuera).
La View no pinta fondo y desactiva clipping; los toques despachan a
hijas o caen al sibling. Divergencia conocida: hit-test en huecos del
bbox cae en el wrapper, no atraviesa — aceptable para L1.

## `baseline` — solo bajo baseline-layout

Yoga invoca `YGBaselineFunc` únicamente cuando una línea flex usa
baseline (`alignItems/alignSelf:baseline`) — en layout ordinario nunca
se llama (verificado en `yoga/algorithm/Baseline.cpp` y on-device).
Kotlin mide el baseline con el mismo `StaticLayout` off-UI de la medida
de texto (ADR-0116), sin latch a main. On-device: `baselineNode` devuelve
67.0 para ambas hojas del probe (`alignItems:baseline` → baseline real
por línea, no el fallback `h`).

## Alternativas descartadas

- **Mapear logical edges en el aplicador Kotlin** — perdería el
  `direction` por nodo que Yoga resuelve internamente (Start/End por
  subárbol RTL sin propagar claves).
- **Emular `contents` ocultando la View** — `visibility:g` rompe el
  dispatch a hijas; el bbox transparente es la mínima invasión que HWUI
  dibuja.
- **Baseline síncrono con measure** — Yoga lo pide en un punto distinto
  del algoritmo (tras medir, durante la fase de alineación de línea);
  compartir StaticLayout con la medida evita doble layout de texto.

## Verificación

- Oráculo host (`native/layout-oracle`, mismo Yoga vendored):
  `tests/layout/corpus/yoga-3-2-features.json` — 7 casos (RTL+logical
  padding, content-vs-border box, contents eleva hijas, static ignora
  offsets, insetInlineStart RTL, borderWidths reservan espacio,
  logical-margin RTL) + `aspect-ratio-*` en `flex-advanced.json` —
  **28/28 casos, 0 drift >0.5pt**.
- Unit: `test-ir.test.ts` — 25/25 (enums, dims lógicas, strict keys).
- On-device (emulator-5554, API 35, 2026-10-02): probe
  `examples/yogafeatures` con `--ez trace` —
  RTL (hijo A en borde derecho con paddingInlineStart 20dp),
  content-box 315px vs border-box 263px (100dp±padding 10dp @2.625),
  contents: wrapper bbox 121×431 con ambas hijas dibujadas,
  static (0,0) ignorando top/left vs relative (53,39),
  `baselineNode` → 67.0 real, aspectRatio 105×53 (2:1) y 26×53 (0.5:1).
  Screenshot confirma las 8 cajas visibles.

## Consecuencias

- `StyleKey`/`ENUMS`/dims/`STRICT_FLEXBOX_KEYS` cubren el vocabulario
  completo — el linter de módulos (§3.2) y `strictStyles` lo validan
  sin cambios.
- `grid`, `sticky`, `display:inline` siguen fuera del vocabulario
  portátil (§5.4) — Yoga los soporta pero web/IR no los declaran.
- La aproximación `contents` (bbox, hit-test en huecos) queda
  documentada como divergencia aceptada de L1.
