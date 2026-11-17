# ADR-0216 — Paridad nativa de `<switch variant>` y props/eventos de `<scroll-view>` y `<list>` (P1.1 fases 2–3)

Fecha: 2026-11-15 · Estado: aceptado

## Contexto

ADR-0196 declaró `no` nativo en `variant`, `horizontal`, `scrollLeft`,
`paging`, `inverted`, `columns`, `refreshing`, `endReachedThreshold`,
`refresh` y `endReached`. Las bases nativas ya existían (`ElurListView` con
`RecyclerView` en Android por ADR-0054 y `GtkScrolledWindow` en Linux por
ADR-0033), pero faltaba conectar las propiedades y eventos sobre ellas y
unificar el payload completo de `scroll`.

## Decisión

1. **`<switch variant="switch" | "checkbox" | "radio">`**:
   - Web: `<input type="checkbox|radio">` con `role` e `indeterminate` para
     `"mixed"`.
   - Android: `Switch` / `CheckBox` / `RadioButton` (`CompoundButton`) en
     `ElurRenderer` (con swap preservando estado y canal `change`) y creación
     directa en `ElurListView`.
   - Linux: `GtkSwitch` / `GtkCheckButton` (con `.elur-radio`, `inconsistent`
     para `"mixed"` y `GtkAccessibleRole`).
2. **Payload completo de `scroll` `{ y, x, vh, vw, ch, cw, ty?, node? }`**:
   emitido en unidades lógicas por Web, Android (`ElurScrollView`,
   `ElurHorizontalScrollView` y `ElurListView`) y Linux (`GtkScrolledWindow`
   sobre `vadjustment` y `hadjustment`).
3. **`endReachedThreshold` + `@endReached` en el reconciliador**:
   auto-cableado sobre el hub compartido de `scroll` (`ensureScrollHub`),
   evaluando `pos + view >= content * threshold` en el eje activo (`y/vh/ch` o
   `x/vw/cw`), disparando una sola vez por tamaño de contenido y re-armándose
   al crecer `ch`/`cw` o retroceder.
4. **Eje, snap, multi-columna y pull-to-refresh**:
   - Android: `ElurListView.applyListConfig` (`RecyclerView.HORIZONTAL`,
     `reverseLayout`/`stackFromEnd`, `GridLayoutManager(cols)`,
     `PagerSnapHelper`, `scrollToLogicalX`, `ProgressBar` + gesto pull-down) y
     `ElurScrollView` / `ElurHorizontalScrollView`.
   - Linux: `scrollLeft`, `horizontal`, `inverted`, `paging` (settle al
     múltiplo de página), `columns` en `list` vía Yoga (`row` + `wrap` +
     `100/N%` en hijos sin ancho explícito) y `@refresh` sobre
     `GtkScrolledWindow::edge-overshot`.
   - Web: `refreshing` (`data-elur-refreshing`) y `@refresh` (gesto pull-down
     táctil en `scrollTop === 0` + `elur:refresh`).

## Consecuencias

- Las 8 propiedades y 2 eventos pasan a ser portables en los tres backends
  (`0` entradas en `"no"` dentro del lote).
- `variant`, `horizontal`, `scrollLeft`, `inverted`, `columns`,
  `endReachedThreshold` y `endReached` suben a `exact/exact/exact` en
  `VERIFIED_EXACT_*`; `paging`, `refreshing` y `refresh` quedan con
  aproximación declarada.
- El presupuesto `budget.aproximacion` baja de **44 a 41**.
