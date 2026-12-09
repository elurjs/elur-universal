# ADR-0244 — Elur Forma (`@elurjs/universal-ui`), Oráculo Taffy extendido, canvas Linux, paridad de medida y `fontVariant` (`0.6.0`)

- **Estado**: Aceptado e implementado (`0.6.0`)
- **Fecha**: 2026-12-08
- **Relacionado**: ADR-0020, ADR-0140, ADR-0177, ADR-0222, ADR-0223, ADR-0225, ADR-0231, ADR-0233, ADR-0239
- **Especificación de diseño**: `docs/DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md`

## Contexto

Las superficies SDUI/A2UI generadas por agentes usaban el catálogo básico de Google A2UI (16 componentes) con estética genérica, sin sistema de diseño propio ni validación geométrica más allá del viewport base. En paralelo, la medida de texto en hosts nativos acumulaba divergencias subpíxel (wraps espurios en Android, ellipsis falsos en pills de Linux), el nodo `canvas` (ADR-0020) solo existía en web/Android — bloqueando iconos vectoriales portables — y la escala tipográfica declaraba `tabularNums` sin que ninguna clave del IR lo transportara: los dígitos de KPIs/contadores se renderizaban proporcionales y "bailaban" horizontalmente al cambiar de valor.

## Decisión

### 1. Elur Forma — `@elurjs/universal-ui` (nuevo paquete del workspace, lockstep `0.6.0`)

Design system completo sobre el IR existente, en dos niveles de integración A2UI:

- **Tokens**: paletas semánticas light/dark calibradas a WCAG AA (`createPalette`, `deriveAccentTokens` para acentos de marca con contraste garantizado), escala tipográfica multiplataforma con `lineHeight` unitless (ADR-0140) y `tabularNums` por rol, ritmo espacial 4pt, radios/sombras/motion, presets `elur`/`adaptive` y ergonomía por plataforma (iOS/Android/Web/Linux/Windows: alturas táctiles, SafeArea por defecto, radios de plataforma).
- **Iconos vectoriales 24×24** (86) reducidos a comandos `path` del draw-list `canvas` (ADR-0020) — nada de glifos Unicode ni assets raster.
- **Builders de componentes** (base, data, feedback, navegación, responsive) que componen Taffy CSS Grid real: `repeat(auto-fit, minmax(...))` para grids intrínsecos, `minmax(0, 1fr)` en tracks flexibles, shell sidebar/content en desktop y breakpoints canónicos `compact 600 / medium 840 / expanded 1040` con centrado `maxWidth: 1040`.
- **Nivel A — `A2uiDesignAdapter` no invasivo**: contrato nuevo en `src/sdui/a2ui.ts` (`enhanceNode`/`resolveIcon`) que enriquece los `RichNode` ya bajados del catálogo estándar **sin tocar el wire ni `A2UI_COMPONENTS`** (los 16 componentes de Google quedan bit a bit iguales — test de conformidad). Tabs reciben indicador de activo real sobre Grid `repeat(N, minmax(0,1fr))`, botones/cards/textos/inputs reciben jerarquía visual y estados, los iconos estándar pasan a vector canvas.
- **Nivel B — catálogo firmado `universal-ui/v1`** (`https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json`): 22 componentes `Elur*` con schemas de props, fallbacks declarativos y manifiesto Ed25519 `SignedCatalogManifest` (ADR-0233), registrables con `registerUniversalUiCatalog` / `createCatalogRegistry`.
- Los componentes custom bajan `action` a `events.press` vía `actionToDo` — incluido `action.module` con `requiresPermission` (fail-closed según ADR-0243) — y respetan bindings `{ "@path" }`/`{ "@call" }` e interpolación `${/path}` (ADR-0222).
- `compileSduiSchema` (ADR-0233) compone los props/enums de catálogos custom en los 5 formatos (json-schema/openai/anthropic/gemini/gbnf), y el gateway MCP expone `designAdapter`/`catalogRegistry` en la config, `customCatalogs`/`designEngine` en `sdui_catalog` y `checks` en `*_inspect`.

### 2. Oráculo Taffy extendido (`src/sdui/oracle.ts`, `native/layout-taffy/src/oracle.rs`)

- **Flag `+content`** en el comando `layout` del oráculo: emite columnas extra `cw`/`ch` con el content-size real del subárbol. Retrocompatible — la salida de 5 columnas y los consumidores anteriores no cambian (`parseOracleRects` acepta ambas). Permite detectar clipping silencioso (`overflow:hidden` cortando contenido), imposible con rects de layout solos.
- **`estimateTextWidth` por categorías de glifo**: narrow `0.30` / espacio `0.28` / minúsculas+dígitos `0.53` / dígito tabular `0.58` / mayúsculas `0.66` / wide `0.82` / CJK-emoji `1.00`, bold ×1.06 — error típico de ±20 % a ~±7 % contra el factor plano `0.52` anterior. Dígitos tabulares solo cuando el estilo declara `fontVariant: "tabular-nums"` (§4).
- **`runExtendedOracleChecks`**: pasadas multi-escenario en <3 ms — multi-viewport, SafeArea insets (iOS `top:59`/`bottom:34`), fontScale 1.35 (Dynamic Type) y paridad RTL — más `designRules`/`computeDesignScore` (0–100) y `safeAreaRules`. Nuevas reglas: `sdui.layout.clipped-by-parent`, `sdui.layout.grid-track-overflow`, `sdui.layout.occluded-interactive` (overlap position-aware: los overlays `position:absolute` ya no son falsos positivos), `sdui.layout.safe-area-intrusion`, `sdui.a11y.font-scale-break`, `sdui.a11y.touch-spacing`, `sdui.a11y.interactive-contrast`, `sdui.design.tab-active-distinction` / `primary-competition` / `spacing-rhythm` / `flat-bullet-wall` / `desktop-line-length`.

### 3. Canvas en Linux GTK4 y paridad de renderers

- **Linux**: nodo `canvas` implementado como `GtkDrawingArea` + Cairo en `elur_applicator.cpp` — parser SVG path completo (M/L/H/V/C/S/Q/A/Z con conversión de arcos elípticos a Bézier cúbicas), colores hex/rgb(a)/named, transforms save/restore/translate/rotate/scale. La prop `draw` pasa a `exact` en la matriz (ADR-0177 queda superado en Linux; Windows sigue `no` — divergencia documentada).
- **Web**: `replayCanvas` DPR-aware (backing store = css×devicePixelRatio + `setTransform`), cachea el draw-list en `__elurDraw` y repinta al cambiar width/height por estilo; caps/joins round.
- **Android**: `ElurCanvasView` añade `arc`/`svgPath`/caps round y `parseElurColor` acepta `rgb()/rgba()`; `MeasureSpec` con `ceil()` (fix wraps subpíxel) y `max(lineMax, lineWidth)`; `ElurScrollView.syncContentExtent()` fija `layoutParams.height` + `requestLayout()` (contenido de scroll ya no queda cortado).
- **Medida de texto uniforme**: `ceil` en Android/Windows y Pango natural-width en Linux — el contrato es medida exacta sin truncamiento subpíxel en los 4 hosts.

### 4. `fontVariant` — nueva clave de estilo aditiva (sin bump de IR_VERSION)

- **Vocabulario**: `fontVariant: "normal" | "tabular-nums"` en `StyleKey`, `STRICT_FLEXBOX_KEYS`, validación enum y catálogo D.4. Solo el eje numérico — `small-caps` y el resto de ejes CSS quedan fuera hasta tener consumidor real.
- **Mapeo por backend**: web/SSR CSS `font-variant[-numeric]: tabular-nums` (passthrough genérico — el shorthand CSS `font-variant` admite valores numeric); Android `TextView.fontFeatureSettings = "tnum"` (mismo Paint en medida y render); Linux CSS GTK `font-variant-numeric` (soportado en GTK4 — alimenta el PangoLayout de render *y* de medida, sin divergencia); **Windows `no`**: WinUI 3 `TextBlock` no expone features OpenType — degrada a dígitos proporcionales (divergencia documentada, clase `aproximacion`).
- **Aditivo y retrocompatible**: los backends que no la implementan la ignoran (contrato best-effort del vocabulario visual — el layout nunca depende de una clave visual). Mismo precedente que `accentColor` (ADR-0225): **no requiere bump de `IR_VERSION`**.
- **Emisión**: `buildText` de `@elurjs/universal-ui` materializa `fontVariant: "tabular-nums"` desde el token tipográfico del rol (`display`/`caption`/`mono`) o del opt explícito `tabularNums` — el opt gana al token en ambas direcciones. El oráculo usa el avance tabular 0.58 solo cuando el estilo lo declara, manteniendo medida ≡ render.
- **Spans** (ADR-0147) quedan fuera de scope: `TextSpanStyleKey` no incluye `fontVariant` (ningún consumidor; ampliación trivial si aparece).

## Alternativas descartadas

- **Fork del catálogo estándar A2UI** en vez del adapter no invasivo: rompe la conformidad con el dialecto Google y duplica mantenimiento; el adapter conserva el estándar intacto y testeado bit a bit.
- **`fontVariant` como prop en vez de StyleKey**: las props no llegan a la medida del oráculo ni participan del pipeline de estilo reactivo (ADR-0024); el texto es materia de estilo, no de props.
- **`font-feature-settings` libre (string) en vez de enum cerrado**: abre la puerta a features no portables (`ss01`, `calt`…) sin mapeo en Android; enum extensible solo cuando haya consumidor.
- **Skia como superficie única de canvas en Linux**: el GtkDrawingArea+Cairo cubre el draw-list completo sin añadir la dependencia Skia al host por defecto (coherente con ADR-0009: platform views por defecto, Skia opt-in).
- **Estimador de texto por fuentes nativas reales** (harfbuzz en el oráculo): multiplica el tamaño del WASM y rompe determinismo cross-host; la tabla de categorías es determinista, suficiente (±7 %) y testeable.

## Consecuencias

- `docs/DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md` §11 queda implementado como `0.6.0`; la matriz de capacidades actualiza `draw` (linux `exact`) y el catálogo D.4 incluye `fontVariant`.
- iOS sigue sin host en `targets/` (ADR-0010 pendiente — requiere Mac): la ergonomía iOS de Elur Forma es configuración anticipada, no soporte verificado.
- Tests: `tests/unit/test-universal-ui-and-oracle.test.ts` (tokens/adapter/catálogo firmado/oráculo extendido/gateway, incluida emisión y medida `tabular-nums`), `tests/unit/test-ir.test.ts` (validación enum + STRICT + wire sin warnings), `native/layout-taffy` tests Rust (`+content`, RTL).
