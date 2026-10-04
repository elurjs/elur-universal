# ADR-0124 — Evaluación Taffy como motor de CSS Grid nativo

Estado: evaluado, **diferido** — 2026-10-03. PoC externa en
`tests/layout/taffy-poc/` (Rust, fuera del framework — no viaja por el
wire ni toca el renderer).

## Contexto

§5.7 del documento maestro pide la evaluación externa de **Taffy** (el
motor de layout Rust sucesor de Stretch — flexbox + CSS Grid completo)
como alternativa/complemento a Yoga para layout nativo. La pregunta
real: ¿qué aporta Taffy sobre Yoga 3.2.1 + el mecanismo de delegados
ADR-0122 que ya cubre `grid`/`masonry`?

## Evaluación (taffy 0.14.0, host x86_64 — harness reproducible)

- **Paridad con `GridDelegate`**: grid uniforme de N cols con gap y
  fila al máximo reproduce los mismos rects que el delegado Kotlin.
  Diferencia honesta: Taffy distribuye el resto de píxel entre celdas
  (97/96/97 sobre 290px); el delegado trunca a `toInt()` — <1px.
- **Gap de features real**: `fr` units, `Line{start,end}` spans, tracks
  de tamaño mixto (px + fr), auto-placement, min/max-content tracks —
  Taffy lo resuelve nativo (verificado en la PoC: header span-3,
  sidebar px + main 2fr, footer span-2). El delegado Kotlin de 60
  líneas no lo expresa ni lo expresará sin reescribir el algoritmo.
- **Coste**: `compute_layout` sobre grid de 1000 celdas ≈ 188µs en
  host — viable para subárboles reales.
- **API**: `TaffyTree` con estilos explícitos — el modelo es equivalente
  al del wrapper Yoga (árbol + style props + layout out).

## Decisión

**Diferir la adopción.** El mecanismo ADR-0122 cubre el uso dominante
(grid uniforme, masonry, staggered) con ~120 líneas de Kotlin y cero
toolchain nuevo. Taffy solo se justifica cuando un consumidor real exija
CSS Grid completo (named areas, auto-placement denso, intrinsic tracks).

Si se adopta, el encaje natural es **delegado built-in detrás de
`layout:"grid"`** (mismo patrón que GridDelegate — Taffy calcula el
subárbol; Yoga sigue siendo el motor del árbol principal — no se
sustituye): coste = toolchain Rust→JNI (cargo-ndk + bindings
uniffi/manual), ~1-2MB de .so adicional, y un `GridDelegate` que
delegue en el `TaffyTree` en vez de calcular a mano.

## Alternativas descartadas

- **Sustituir Yoga por Taffy en el árbol principal**: reescritura del
  pipeline entero (emit/apply, measure funcs, baseline, PointScaleFactor,
  row trees, delegados) — coste desproporcionado frente al gap real.
- **No evaluar**: la alternativa "esperar a que llegue la necesidad" sin
  datos era exactamente lo que §5.7 pedía cerrar — ahora hay cifras y un
  harness reproducible para reabrir la decisión.
