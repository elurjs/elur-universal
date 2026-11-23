# ADR-0107 — Perfil de layout L1 + oráculo Yoga host-side

Estado: implementado — 2026-10-01.

## Contexto

El v5 §9.2 paso 6 pide: perfil L1 explícito, Yoga pineado, corpus de
casos, comparación contra oráculo con valores medidos. Yoga en Android
es **vendored** (`targets/android/app/src/main/cpp/yoga/`) —
compilado con `YGConfigNew()` sin `useWebDefaults`, lo que diverge del
default CSS en puntos medibles. (Al escribir: 2.0.1; bumped a 3.2.1
por ADR-0110 con el corpus intacto — 19/19 sin cambiar un expect.)

## Decisión

### Perfil L1 — subconjunto contractual

Vocabulario certificado del corpus `tests/layout/corpus/`:

- `flexDirection` row|column, `justifyContent` (incl. space-between/
  around/evenly), `alignItems`, `alignSelf`, `alignContent`, `flexWrap`
- `flex`, `flexGrow`, `flexShrink` (explícito — default 0, no CSS 1),
  `flexBasis`
- `width`/`height` num + `%` + `auto`; `min/maxWidth/Height` num + `%`
- `gap`/`rowGap`/`columnGap`, `padding*`/`margin*` num + `%` + `auto`
- `aspectRatio`, `position: absolute` + insets `left/right/top/bottom`

### Divergencia L1 vs CSS (normativa, medida)

| Regla CSS | L1 (Yoga sin useWebDefaults) |
| --- | --- |
| `flex-shrink: 1` default | `flexShrink: 0` — sin shrink implícito, el overflow desborda. El corpus lo certifica (`no-shrink-by-default-overflow`). |
| `margin %` contra border-box del padre | contra **content-box** (200-20padding=180 → 18) — igual que CSS real, pero documentado porque es la trampa clásica. |

### Oráculo = el engine shipado

`native/layout-oracle/` compila **el Yoga vendored** (`yogacore` +
`oracle.cpp`) host-side — no un `yoga-layout` npm paralelo, que podría
divergir del binario en producción. El runner `cli/layout-oracle.mjs`:

1. Compila `yoga_oracle` si falta (CMake + g++ host).
2. Corre cada caso del corpus → rects `[x,y,w,h]` por nodo.
3. Compara con `expect` (semántica flexbox de Chromium como referencia
   externa del vocabulario) — tolerancia ±0.5 pt (f32 Yoga vs f64 spec).
4. Exit 1 con la tabla de drift si alguna medida diverge.

`bun cli/layout-oracle.mjs` — **19/19 verde** sobre Yoga vendored.

### Pin

`yogacore` = `targets/android/app/src/main/cpp/yoga/` — Yoga **3.2.1**
vendored (C++20; era 2.0.1 al crear este ADR — bump ADR-0110). Bump
futuro = ADR + re-run del oráculo — el corpus es la red de detección
de divergencia.

## Alternativas descartadas

- `yoga-layout` npm (WASM): engine paralelo — un fix de upstream no
  estaría en nuestro .so; el corpus debe probar el binario real.
- Comparar contra Chromium headless on-device: pesado para CI; el
  corpus captura las reglas L1 con expects fijos y el oráculo host
  cubre el engine.

## Fuera de L1 (diferido)

Grid, inline layout, `position:sticky`, aspectRatio con min/max
interacciones — no certificados: no aparecen en el corpus.
