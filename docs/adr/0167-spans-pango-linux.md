# ADR-0167 — `spans` en Linux: PangoAttrList + hit-test de href

Estado: implementado — verificado en máquina real con
`examples/spans` (capturas X11 + dispatch `__elur_span_href`).

## Contexto

ADR-0147 define `spans`: rangos inline `{start,end,style,href}` sobre
nodos `text` — un run tipográfico dentro del párrafo, no una caja. Los
offsets son unidades UTF-16 sobre el texto RENDERIZADO (post
textTransform); el backend clampea al largo vigente. Web materializa
`<span>`/`<a>` por `spanTree`; Android `Spannable` + `ClickableSpan`.
`style` es el subset cerrado `TEXT_SPAN_STYLE_KEYS`.

En GTK4/Pango hay dos caminos posibles:

- `gtk_label_set_markup` — string XML (`<span fgcolor=…>`), exige
  escapar el texto entero y conlleva parsing del markup completo en
  cada materialización. El `href` vendría gratis como `<a>` con
  `activate-link`.
- `gtk_label_set_attributes` — `PangoAttrList` de rangos sobre el texto
  ya puesto por `update-text`, sin reescribirlo.

## Decisión

**`PangoAttrList`**. Razones:

- El texto fuente ya lo pone `update-text` (`gtk_label_set_text`) —
  con markup habría que reescribir el texto como XML en cada cambio y
  escaparlo entero; con attrs solo se reconstruye la lista de rangos.
- La medida hereda los attrs gratis: `measureTextLayout` ya copia
  `pango_layout_get_attributes` del layout real del label — un span
  `fontSize` mayor agranda la línea medida igual que en Android
  (verificado: span 18px → 20px de alto vs 15px base; 22px → 23px).

Detalles del port:

- **UTF-16 → byte UTF-8**: `PangoAttrList` indexa bytes; los rangos
  llegan en unidades UTF-16 (semántica JS). `utf16ToByte` recorre el
  texto contando unidades (surrogates = 2). Clamp en unidades UTF-16
  ANTES de convertir — igual que `spanTree`/`applySpans`.
- **Estilo**: `color`/`backgroundColor` por `gdk_rgba_parse` (acepta la
  sintaxis CSS completa, no solo hex) → `foreground/background` +
  `*_alpha` si `a<1`. `fontSize`/`letterSpacing` en px × `fontScale_` →
  `size_absolute`/`letter_spacing` (sp-semántica Android). `fontWeight`
  número o `"bold"`→700 clamped a 100–1000. `fontStyle`→italic/oblique,
  `fontFamily`→family, `textDecoration`→underline/line-through.
- **`href`**: `GtkGestureClick` sobre el label + hit-test
  `pango_layout_xy_to_index` (coords de widget −
  `gtk_label_get_layout_offsets`) contra los rangos byte de los links.
  Acertar despacha `callHandlerStr("__elur_span_href", url)` — el split
  interna(router)/externa vive en JS, igual que el ClickableSpan de
  Android. Un `EventControllerMotion` pone cursor `pointer` solo sobre
  el rango del link (paridad cursor de web).
- **Re-materialización**: `updateText` con spans activos reconstruye el
  attrlist (el texto puede venir de un binding más corto — los rangos
  se clampean). Los labels absorbidos por un `button` conservan sus
  spans (paridad del `<span>` interior de web).
- La prop llega como `JSValue` → `JS_JSONStringify` + el mini-`Json`
  de `elur_modules` → `n.spans` — estructura C++ propia sin retener
  JSValues fuera del flush.

## Verificado (máquina real, XTest + captura)

`examples/spans` muestra: `fontWeight:bold`, `color:#1F6F8B`,
`fontStyle:italic`+`textDecoration:underline`, `fontSize:22`+
`color:#B3261E`+`href`, `backgroundColor:#FFF3CD`+`letterSpacing:3` —
todos pintados. Click en el rango del link → `__elur_span_href <-
/puerto/gijon` → handler JS actualiza el `<text>` de log; click fuera
del rango no navega. La discrimación del hit-test es exacta al byte.

## Limitaciones declaradas

- `fontWeight` numérico se mapea 1:1 a PangoWeight (100–1000); los
  pesos interpolados dependen de que la familia los provea.
- `textDecoration:"underline dotted"` y variantes con color de línea
  propio no se mapean (el contrato solo garantiza `underline` /
  `line-through` / `none`).
- El link span no cambia de estilo en `:hover` (web hereda `a:hover`
  del UA stylesheet; el contrato no define estado de enlace).
