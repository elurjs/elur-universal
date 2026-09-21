# ADR-0033 — Lista virtual: ventana materializada en el reconciler (IR v6)

## Estado

Aceptado — 2026-09-20.

## Contexto

R5.4 exige virtualización como contrato del framework, no como patrón de
aplicación. Hoy coexisten tres mecanismos parciales:

- `list.poolSize` (ADR-0031) acota el *lifecycle* de filas removidas pero
  no limita cuántas filas se materializan.
- `content-visibility:auto` en web delega en el navegador el skip de
  pintado — no existe en Android ni produce acotación de nodos.
- La app `feedstress` virtualiza a mano (`computed` → `slice` + filas
  absolutas): lógica duplicable, no portable como contrato, y cada app
  re-implementa el cableado de scroll.

Sin virtualización a nivel IR, una lista de 10⁵ filas materializa 10⁵
subárboles de nodos — memoria y trabajo de layout crecen sin cota.

## Decisión

`list.virtual` (IR v6) declara ventana virtualizada:

```ts
virtual?: { rowHeight: number; overscan?: number; scroll?: Binding }
```

- **Geometría fija**: `rowHeight` en unidades lógicas; la fila `i` vive
  en `top = i*rowHeight`. El reconciler emite `update-style`
  `{position:absolute, top, left:0, right:0, height:rowH}` por fila
  (solo cuando el top cambia — dedupe por key) y `height =
  items*rowHeight` sobre el contenedor lista (rango de scroll real).
- **Feed de scroll**: `scroll` = binding a un signal `{y, vh}` en
  unidades lógicas. Si falta, el reconciler **auto-cablea** el evento
  `scroll` del `scroll-view` ancestro más cercano (pila de scrolleables
  durante el render): emite `attach-event` con handler interno
  `__elur_vscroll:<listId>` que escribe el feed interno; el dispose del
  nodo lista emite `detach-event` y borra el handler.
- **Payload normalizado del evento `scroll`** (contrato cross-engine):
  `{y, vh}` en unidades lógicas. Web: `scrollTop`/`clientHeight` (CSS px)
  con reporte inicial de viewport en microtask. Android: JSON
  `{"y":px/density,"vh":px/density}` despachado por el ScrollView con
  `callHandlerWithStringCoalesced` (latest-wins) + reporte en attach y
  en resize de viewport.
- **Ventana**: `virtualWindow(count, y, vh, rowH, overscan)` — pura,
  DOM-free, exportada para tests. `vh=0` (viewport no reportado) →
  `[0, overscan)`: SSR/primer frame materializan un mínimo acotado y el
  primer reporte real expande.
- **Interacción con `poolSize`**: las filas que salen de ventana se
  aparcan (reattach sin recrear al volver). Recomendado
  `poolSize >= 2*overscan`. El diff keyed existente opera sobre la vista
  — create/remove/move/refresh por key sin cambios de semántica.

## Alternativas descartadas

- **Spacer nodes en vez de absolute positioning**: exige nodos extra
  arriba/abajo y participación del backend en la geometría; con filas
  absolutas el backend solo aplica estilos (aplicador puro).
- **Ventana calculada en el backend**: el backend no conoce `items` ni
  `keyFn` — el slice debe vivir donde está el modelo (reconciler).
- **`estimatedRowHeight` + medición dinámica**: rompe la determinación
  de `top = index*rowH` y requiere corrección de scroll bidireccional;
  queda para una fase posterior del contrato.
- **`IntersectionObserver`/APIs web**: no existen en QuickJS/Hermes ni en
  el modelo de Views Android — la ventana es DOM-free por diseño.

## Consecuencias

- `IR_VERSION` 5 → 6. `virtualWindow` exportada del reconciler.
- Evento `scroll`: payload normalizado `{y, vh}` — los backends web y
  Android lo producen; el reconciler y las apps lo consumen igual.
- Una lista virtual debe estar dentro de un `scroll-view` (o recibir
  feed explícito) — sin feed, la ventana queda en `[0, overscan)`.
- Filas con `renderItem` factory conservan la limitación del pool
  (misma key no refresca campos — ADR-0031).
- `examples/feedstress` migra de slice manual a `list.virtual` —
  elimina el código de ventana de la app.
