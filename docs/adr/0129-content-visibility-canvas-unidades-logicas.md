# ADR-0129 — `content-visibility` solo en filas de `list` y `canvas` Android en unidades lógicas

Estado: implementado — 2026-10-06. Sin cambio de contrato; son
correcciones de backend destapadas por Mareas (propuesta §3.15).

## Contexto

1. El backend web aplicaba `content-visibility:auto;
   contain-intrinsic-size` a **toda** `row` insertada en un
   `scroll-view`. La optimización nació para listas virtualizadas
   (ADR-0121), pero una `row` cualquiera (cabeceras, tarjetas fijas) la
   recibía igual: el navegador las saltaba al hacer scroll y las
   mediciones del inspector/layout divergían de Yoga.
2. `canvas` en Android interpretaba el draw-list en **píxeles físicos**
   mientras el layout (Yoga, ADR-0120) trabaja en unidades lógicas
   (dp/pt). Un rectángulo de `width:100` lógico ocupaba 100 px en una
   pantalla ×3 — un tercio de lo esperado — y el mismo draw-list daba
   tamaños distintos por densidad. La mitad Skia (`elurSkia.cpp`) hacía
   lo mismo.

## Decisión

- **`content-visibility:auto` únicamente cuando el padre es `list`** —
  mismo guard en `backends/web` y en el aplicador SSR (`html-applicator`).
  Fuera de una `list` el contenido se renderiza siempre.
- **Canvas en unidades lógicas**: `ElurCanvasView` y `elurSkia` escalan el
  lienzo una vez por `resources.displayMetrics.density` (y el canvas JS
  declara su tamaño en unidades lógicas), en vez de escalar cada magnitud
  del draw-list. El draw-list es así agnóstico de densidad — igual que el
  resto del IR.

## Verificación (2026-10-06)

- `tests/parity/ssr-html.js` actualizado: la `row` dentro de una `list`
  lleva `content-visibility:auto`; la suelta en `scroll-view`, no.
- Mareas: la cabecera fija deja de "aparecer tarde" al hacer scroll en
  web; el marigrama pinta igual en ambas densidades.
