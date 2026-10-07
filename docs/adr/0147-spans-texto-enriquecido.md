# ADR-0147 — `spans`: texto enriquecido inline en nodos `text`

Estado: implementado — 2026-10-07. Sin cambio de Display List ABI
(viaja por `update-props`) ni de `IR_VERSION` — prop aditiva sobre
un tipo existente, mismo precedente que `stateStyle` (ADR-0131) y
`href` (ADR-0133): un host v10 que la reciba la ignora.

## Contexto

Auditoría externa (`PENDIENTES.md §9`): un nodo `text` solo admite una
cadena plana — no hay forma de decir "estas cinco letras en negrita" o
"esta palabra es un enlace". Bloquea contenido real (artículos,
markdown, menciones, enlaces inline) en un framework que aspira a
paridad web↔nativo.

La sugerencia del pendiente (delegado `layout:"richtext"` sobre
ADR-0122 + Skia Paragraph) mezcla dos problemas: el mecanismo de
delegados posiciona **cajas hijas** (rects por hijo), pero un span
inline **no es una caja** — es un run dentro de un párrafo cuyo
line-breaking es indivisible (un run puede cortarse a mitad de línea;
no existe rect por hijo que asignar). Un delegado no puede expresarlo.

## Decisión

Prop `spans` serializable en nodos `text` — viaja por `update-props`
(JSON, op 4), sin cambio de ABI:

```ts
spans=[{ start: 0, end: 12, style: { fontWeight: "bold" } },
       { start: 21, end: 26, style: { color: "#06c" }, href: "/x" }]
```

**Contrato** (`src/ir/schema.ts`):

- `start`/`end`: offsets UTF-16 sobre el texto **renderizado**
  (post-`textTransform`); los backends clampean — el texto puede venir
  de un binding más corto que los rangos.
- Solapamiento **solo por anidación**: el DOM/HTML no puede expresar
  rangos parcialmente solapados con elementos; el contrato elige la
  intersección expresable en ambos hosts.
- `style`: subset tipográfico (`TEXT_SPAN_STYLE_KEYS`: color,
  backgroundColor, fontSize, fontWeight, fontFamily, fontStyle,
  textDecoration, letterSpacing) — rechazo estructural por
  `validateTextSpans` (orden, enteros, claves, anidación) en el
  reconciler y de nuevo en los backends (la vía binding es dinámica).
- `href`: misma semántica que `href` de nodo (ADR-0133). ```ui```
  `finalizeNode` registra el handler interno `__elur_span_href`
  (payload = url); web despacha same-origin por él con
  `preventDefault` (los externos navegan por el `<a>` nativo) y Android
  lo invoca via `ClickableSpan` → `callHandlerWithString` — el split
  interna/externa vive en `linkNavigator`, igual que el href de nodo.
- Aplica a `text`/`TextView`; `text-input`/`EditText` la ignora —
  spans estáticos sobre contenido IME romperían la composición
  (ADR-0109).

**Backends:**

- Web: `spanTree` (compartido, DOM-free) → `<span>`/`<a>` anidados con
  `applyStyle` por rango; `__elurText`/`__elurSpans` en el elemento y
  re-materialización tras `update-text`/`update-props`.
- SSR (`html-applicator`): mismo `spanTree` serializado a markup — la
  primera pintura hidratada coincide con la servida (mismo patrón que
  la hoja stateStyle compartida).
- Android: `SpannableStringBuilder` → `StyleSpan`/`ForegroundColorSpan`/
  `BackgroundColorSpan`/`AbsoluteSizeSpan`(dp)/`TypefaceSpan` vía
  `ElurFontRegistry.resolve` (misma tripleta familia+peso+cursiva que el
  estilo de nodo, ADR-0135)/`UnderlineSpan`/`StrikethroughSpan`/
  `LetterSpacingSpan`(em = px/fontSize)/`ClickableSpan` +
  `LinkMovementMethod`. `SpanTypeface` (MetricAffectingSpan) cubre
  API 24 donde `CustomTypefaceSpan` no existe. **Medida sin cambio de
  path**: `buildOffUiTextLayout` ya opera sobre `view.text` como
  CharSequence — `PrecomputedTextCompat`/`StaticLayout` procesan
  `Spanned` off-UI igual que hoy (ADR-0116); la identidad de spans entra
  en `measureContentKey` (parámetros tipados por clase de span).
- `reset-node`/pool y `delete-node` limpian `textSpans`/`textRaw` —
  un holder reciclado no hereda rangos del item saliente.

**Autoría**: nivel datos — helpers DOM-free que producen `{text,
spans}` (un futuro `packages/markdown` parsea MD → spans sin tocar el
wire). El azúcar `<text>` anidado queda abierto (aplanaría a
text+spans en Capa 3); no implementado.

## Límite explícito (fase 2, documentada — no implementada)

`spans` no cubre contenido mixto inline (chips/imágenes dentro del
flujo de texto) ni `renderPolicy:"custom"` con shaping completo. Si
llega, el diseño correcto es una **hoja medida por motor de texto**
(Skia Paragraph vía `measureLeaf`, elurYoga.cpp) — no un delegado
ADR-0122. skparagraph/skshaper están en el prebuilt de libskia sin
wiring; el gate §7.1 ya lista "texto con shaping completo" entre sus
condiciones.

## Verificación

- `tests/unit/test-text-spans.test.ts`: validateTextSpans (orden,
  anidación, claves, rangos), spanTree, materialización web (jsdom:
  estructura, estilos, nav por `__elur_span_href`), aplicador SSR.
- `spans` declarada en `PROPS_CAPABILITY` (exact/exact) — el checker
  de divergencias (ADR-0146) la cuenta si un backend cayera a approx.

## Alternativas descartadas

- **Delegado `layout:"richtext"`** (sugerencia del pendiente): los
  delegados posicionan cajas; un run inline puede partirse entre
  líneas — no existe rect por span. El shape correcto de una fase 2
  sería hoja medida por motor, no delegado.
- **Hijos `text` reutilizados como runs**: rompería el invariante
  "1 nodo = 1 caja Yoga" y haría del inline un caso de layout — los
  estilos de span no afectan a cajas hermanas, afectan a la medida del
  párrafo entero.
- **Op wire dedicada**: innecesaria — `update-props` JSON ya transporta
  estructuras arbitrarias; exactamente el precedente que la regla de
  admisión de opcodes (ADR-0145) premia.
