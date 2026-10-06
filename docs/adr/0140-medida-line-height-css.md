# ADR-0140 — Medida de `lineHeight` unitless como caja CSS exacta en Android

Estado: implementado — 2026-10-06. Sin cambio de wire ni de IR: la clave
`lineHeight` ya viajaba en `update-style`; lo que cambia es la semántica
de medida del host Android.

## Contexto

La paridad geométrica (ADR-0139) destapó que los textos Android medían
sistemáticamente más altos que en web. La causa no era la fuente sino el
mapeo de `lineHeight`:

- `TextView.setLineSpacing(0f, N)` multiplica las **métricas naturales**
  de la fuente (~1.16–1.35em en DejaVu), mientras CSS
  `line-height: N` fija la caja de línea a **exactamente `N × fontSize`**.
- Además, `StaticLayout` con `includeFontPadding` compone el extent de la
  última línea desde `fm.top→fm.bottom` (o `ascent→descent` con
  pad=false) — nunca `N × fontSize` — así que ningún ajuste de
  `setLineSpacing` iguala el modelo CSS.
- `measureKey` no incluía spacing/padding: una medida cacheada antes de
  que el estilo aterrizara quedaba servida de por vida.
- `EditText` estaba excluido del path de medida off-UI y medía con el
  widget — otra matemática distinta.

## Decisión

- `lineHeight` unitless se guarda por vista (`R.id.elur_line_height`) y
  `applyLineHeight` fija `setLineSpacing(lh × textSize, 0f)` +
  `includeFontPadding=false` — el advance interno entre líneas queda
  idéntico a CSS.
- La **medida** (`tryMeasureTextOffUi`, la misma que alimenta Yoga) con
  `lineHeight` declarado devuelve `lineCount × lh × textSize` + padding —
  la caja CSS exacta, en vez del extent de fuente de StaticLayout. El
  `StaticLayout` sigue resolviendo wraps y anchos.
- `measureKey` incluye `lineSpacingExtra`/`Multiplier`/`includeFontPadding`
  — un cambio de line-height invalida la cache como el resto de la
  tipografía.
- `EditText` entra en el path off-UI (la medida solo lee el contenido;
  fallos de plataforma caen al latch como antes).
- `ElurFontScale.reapplyAll` re-calcula `lh × textSize` tras un cambio de
  `fontScale` — el add guardado en px quedaba obsoleto.

## Alternativas descartadas

- `setLineSpacing(0f, N)` (el estado previo): multiplica métricas
  naturales — diverge de CSS en función de la fuente.
- `includeFontPadding=true` con spacing exacto: la última línea suma el
  padding top+bottom de la fuente — la caja queda ~0.8dp alta por texto
  con lh bajo y hasta ~3.6dp con lh alto.
- Interpolar `add = lh×ts − fmNatural` con `mult=1`: mismo problema de
  extent de última línea; solo arregla el advance interno.

## Limitaciones

- Pintado: el primer baseline de un `TextView` con `lh` declarado se sitúa
  por métricas de fuente dentro de la caja `lh×ts`, no centrado por
  half-leading como CSS — diferencia visual sub-píxel, aceptada.
- ~~Filas de lista nativa (`ElurRowYoga.measureRowNode`) miden por el
  widget~~ — **actualización 2026-10-07**: `measureRowNode` aplica la
  misma matemática que `tryMeasureTextOffUi` para `TextView` dentro de la
  fila (`StaticLayout` para wraps + `lineCount × lh × textSize` con `lh`
  declarado, extended padding incluido). El residual ±0.8dp desaparece —
  la última corrida de paridad dio **0 divergentes**.
- Residual de shaping sub-píxel: anchos de texto pueden diferir ~±1dp
  agregado en contenedores intrinsic (el runner usa `text-w-tol`).

## Verificación (2026-10-06)

- Paridad geométrica Mareas web↔Android (viewport 390dp, reloj fijado):
  168 nodos comunes, **1 divergencia residual** (fila de nav anclada a la
  derecha — acumulado de anchos de glifo ≤1.1dp); antes del fix: 121.
- Actualización 2026-10-07: tras `measureRowNode` + tolerancia por clase
  de nodo en el runner (ADR-0143): **168 comunes, 0 divergentes** — el
  residual de shaping quedó absorbido por la tolerancia de contenedores
  text-only.
- `mareas.theme`/`persisted` verificados sobre `com.elur.mareas.dev`:
  el applicationId del host dev viene del `elur.app.json` de la app —
  correr contra `com.elur.universal.dev` testea una instalación obsoleta.
