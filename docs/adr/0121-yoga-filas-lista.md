# ADR-0121 — Árboles Yoga por view-holder en ElurListView

Estado: implementado — 2026-10-03. Sin cambio de ABI (las ops
`set-list-template`/`set-list-items`/`list-update`/`list-splice`/`list-move`
conservan su wire format; la geometría de fila es detalle del host).

## Contexto

`ElurListView` posicionaba las hijas de cada fila con un **mini-flex**
propio sobre `LinearLayout`/`FrameLayout`: `flexGrow` → `layout_weight`,
`alignItems`/`alignSelf` → `gravity`, `justifyContent` → spacers,
márgenes/padding → `MarginLayoutParams`. El resultado era una
aproximación con deuda explícita:

- `flexShrink`, `alignContent`, `boxSizing`, `aspectRatio`,
  `min/max*` y posición absoluta no existían dentro de filas — el mismo
  estilo renderizaba distinto dentro y fuera de una lista.
- Los spacers de `justifyContent` insertaban Views extra por fila.
- Todo estilo de layout bindable (U12) solo retocaba `LayoutParams` —
  sin recálculo real de sus efectos combinados.

El árbol principal ya resolvía todo esto con Yoga 3.2.1 (ADR-0118) en
unidades lógicas con `PointScaleFactor` (ADR-0120). Las filas eran la
única superficie de layout no-Yoga del host.

## Decisión

**Un árbol Yoga por view-holder**, compartiendo `g_config` con el árbol
principal (mismas unidades lógicas y errata):

- `elurYoga.cpp` exporta `yogaRowTreeCreate/Node/Style/StyleReset/
  Layout/Free` bajo `ElurRowYoga` (JNI). `g_rowTrees` es un arena
  separada de `g_nodes` — el árbol principal no se entera de que existen
  (sin dirty-marking cruzado: `applyStyleProp` devuelve bool y solo el
  path principal marca `g_dirty`).
- Las hojas de fila llevan `measureLeaf` con el **contexto marcado**
  (`ROW_CTX_MARK` = bit 62 + treeId + pseudo-key): `measureLeaf` enruta
  a `ElurRowYoga.measureRowNode(treeId,key,…)` en vez de al renderer
  principal. La medida corre en el thread de `onMeasure` (UI) — mismo
  contrato px→lógico en el borde JNI.
- `YogaRowScope` (ViewGroup sin reglas propias) reemplaza a los
  LinearLayout anidados: lee los rects del árbol y despacha bounds
  exactos — cada scope corresponde a un nodo contenedor y solo la raíz
  (`isTreeRoot`) invoca `YGNodeCalculateLayout` al medir.
- La plantilla se registra al inflar (`ElurRowYoga.node` por TNode con
  `rowPseudoId(seq, t)` — pseudo-ids negativos por instancia, igual que
  el resto de rows); la dirección por defecto sale del **tipo**
  (`"row"`/`"column"`, igual que `yogaCreateNode`) y un `flexDirection`
  de estilo la sobrescribe.
- `width`/`height`/margin/padding/etc. bindables (ROW_LAYOUT_BIND_KEYS)
  parchean el nodo Yoga del holder (`null` → reset a default); el resto
  sigue el path visual. Padding en **hojas** es visual
  (`View.setPadding`) porque alimenta la medida intrínseca — mandarlo
  además a Yoga doblaría el inset. En contenedores el padding es puro
  Yoga (el padding de un ViewGroup es inerte).
- `rowHeight` se fija como `height` lógica en el nodo raíz del árbol —
  las hijas miden contra ella; el `RecyclerView.LayoutParams` conserva
  el contrato de altura fija en px.
- Ciclo de vida: árboles por holder (no por item — se rebindan vía
  parcheo), `liveTrees` los guarda hasta `setTemplate` (cambio de
  plantilla = viewType nuevo, los viejos no se reciclan) o `release()`
  desde `deleteNode`. `yogaReset` libera el arena entera como red
  de seguridad; `g_nextRowTreeId` es monótono — sin colisión de ids.

## Consecuencias

- **Cubierto**: direction por tipo + estilo, gap, justify, align*,
  flexGrow/flexShrink, aspectRatio, width/height/min/max, margin,
  padding, insets — todo el vocabulario de `applyStyleProp` (ADR-0118),
  con medida intrínseca real de cada hoja.
- `display:contents`/`position:static`/baseline no tienen caso de uso
  en filas hoy (baseline func no se instala — Yoga usa borde inferior);
  el path los hereda sin soporte dedicado.
- Los árboles no caben en el oráculo host (`layout-oracle` corre el
  árbol principal); su verificación es on-device — feedstress con
  traza `rowLayout`/`rowMeasure`.
- Riesgo controlado: un holder reciclado conserva su árbol (parcheo
  barato por bind); el coste de memoria es `#holders × #nodos` nodos
  Yoga — acotado por el pool del RecyclerView.

## Verificación (2026-10-03, Pixel_7 API 35, ρ=2.625)

- `rowLayout` traza: imagen `21,26,137,137` (pad 8dp, alignItems center
  vertical, 52dp); columna `x=184` (pad+img+gap) `w=470` flexGrow;
  textos apilados; switch `x=679` centrado; botón `x=828, h=105` (40dp).
- Bug real corregido en verificación: contenedores `"row"` quedaban en
  dirección Column — faltaba el mapa tipo→dirección de `yogaCreateNode`.
- Scroll + recycling + binds por item + toggle switch (`change
  handler=rowToggle`) + Coil: correctos, 56 fps, 600 items.
- TCK app: 28/28 QuickJS + 28/28 Hermes — contrato de lista intacto.

## Alternativas descartadas

- **Un solo árbol Yoga compartido para todas las filas visibles**:
  obligaría a reconciliar hijos por scroll (parcheo continuo
  hijo↔holder) — más código y sincronización que un árbol por holder.
- **Subárbol por instancia en el árbol principal**: rompe la medida —
  las hojas de fila miden Views recicladas del pool, no nodos `g_nodes`.
- **Conservar mini-flex solo como fallback**: el fallback era el bug —
  duplicar caminos mantiene el drift que se quería eliminar.
