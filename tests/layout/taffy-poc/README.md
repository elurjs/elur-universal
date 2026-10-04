# PoC Taffy — evaluación §5.7 (ADR-0124)

Evaluación **externa al framework** de Taffy 0.14 (Rust) como motor de CSS
Grid nativo. No viaja por el wire, no toca el renderer, no es una
integración — es el harness reproducible de la evaluación.

```bash
cd tests/layout/taffy-poc && cargo run --release
```

## Resultados (2026-10-03, taffy 0.14.0, host x86_64)

- **Paridad con `GridDelegate` (ADR-0122)**: grid uniforme 3 cols +
  gap + fila al máximo reproduce los mismos rects. Diferencia: Taffy
  distribuye el resto de píxel entre celdas (97/96/97 para 290px);
  el delegado Kotlin trunca a `toInt()` — <1px por celda.
- **Gap de features**: `fr` units, `Line{start,end}` spans, tracks de
  tamaño mixto (px+fr), auto-placement — todo lo que el delegado no
  expresa, Taffy lo resuelve nativo (verificado: header span 3,
  sidebar px+main 2fr, footer span 2).
- **Coste**: `compute_layout` de grid 10×100 (1000 celdas) ≈ 188µs en
  host x86_64 — viable para subárboles reales.

## Conclusión

El mecanismo de delegados ADR-0122 cubre el uso dominante (grid
uniforme, masonry, staggered). Taffy solo se justifica si se exige CSS
Grid completo (named areas, auto-placement denso, intrinsic
min/max-content tracks). Coste de adopción: toolchain Rust→JNI
(cargo-ndk/uniffi), ~1-2MB de .so adicional, y encaje como delegado
built-in detrás de `layout:"grid"` (no sustituye a Yoga en el árbol
principal). **Diferido** — la PoC queda como harness para reabrir la
decisión cuando un consumidor real pida CSS Grid completo.
