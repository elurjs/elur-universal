# ADR-0128 — Pantallas que llenan el shell, scroll sin receta y fragmentos transparentes

Estado: implementado — 2026-10-06. Sin cambio de ABI (las ops no cambian;
cambian los defaults que el reconciler emite y el layering web de nav-*).

## Contexto

En Mareas, montar "una pantalla con scroll" exigía una receta: raíz con
`flexGrow/flexShrink/flexBasis/minHeight`, `scroll-view` con el mismo
clamp, y CSS global apuntando a `[data-elur-type="shell"]` para que el
shell llenara el viewport. Además:

- **Bug del router web**: durante `nav-push`/`nav-pop` aparecía una
  barra de scroll horizontal y las páginas "se movían mal" — el overlay
  absoluto del saliente se anclaba al viewport (shell sin
  `position:relative` ni recorte) y, en push, se re-insertaba **encima**
  de la entrante que se estaba animando.
- **Fragmentos rompían el layout**: interpolar un `ui``` con varios
  nodos raíz dentro de un `<row gap=…>` envolvía todo en una columna
  sintética que capturaba el `gap`/`flexWrap` del padre.

## Decisión

- **`ReconcilerOptions.screenRoot`** (emitido por `renderPage`/`mount`):
  la raíz del documento recibe `flexGrow:1; flexShrink:1; flexBasis:0;
  minHeight:0` — *rellena* el shell y *se encoge*. Con `height`/`flex`
  explícito solo aplica el clamp (`flexShrink:1; minHeight:0`), nunca
  `flexGrow`.
- **Defaults de rol** en `resolveStyle`: `scroll-view` recibe
  `flexShrink:1; minHeight:0` (puede encogerse dentro de su padre — la
  condición de scroll). El estilo del autor gana siempre por clave.
- **Shell web**: `ELUR_BASE_CSS` lo declara `position:relative;
  overflow-x:clip` — el overlay de transición se ancla al shell y lo que
  se sale se recorta, sin scroll horizontal fantasma.
- **Layering de transición**: `nav-push` → la **entrante** queda arriba;
  `nav-pop` → el **saliente** queda arriba (es el que se retira). En jsdom
  `animate()` mockeado puede no devolver `finished` — la limpieza tolera
  su ausencia.
- **Fragmentos disueltos** (`ui```): interpolar un UIResult con varios
  nodos raíz inserta los hijos directamente (la antigua columna sintética
  desaparece). Una `list` **no virtual** emite `display:contents` — sus
  filas participan del layout del padre (gap, wrap, columnas).

## Limitaciones

- `overflow-x:clip` recorta en X; el recorte vertical lo decide el shell
  nativo (altura de viewport vía `ELUR_BASE_CSS`, `height:100dvh`…).
- `display:contents` elimina la caja del `list`: fondo/borde propios de
  una lista no virtual no pintan (declararlos es contradictorio con no
  generar caja — strict no lo prohíbe aún).

## Verificación (2026-10-06)

- `tests/unit/test-l1-layout.test.ts`, `test-web-transitions.test.ts`
  (10 — layering y cleanup sin `finished`), `test-ui-dynamic.test.ts`
  (fragmentos), paridad `dx-authoring.js` + `ui-array.js`.
