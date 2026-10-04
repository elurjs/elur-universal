# ADR-0122 — Delegado de layout por subárbol

Estado: implementado — 2026-10-03. Sin cambio de ABI (el vocabulario
nuevo viaja por `update-style`/`update-props` existentes; `layout` es un
StyleKey y `layoutParams` una prop portable).

## Contexto

§5.8 del documento maestro pide el mecanismo de **layout delegado por
subárbol** (patrón `RenderObject` de Flutter): un nodo opta por un
layout no-flex — masonry, flow, staggered — y un delegado registrado
resuelve su tamaño y la posición de sus hijos, que Yoga no debe
flex-posicionar.

El diseño inicial pensaba la "caja opaca" como una measure func de Yoga
— el nodo dejaría de tener hijos flex y el delegado los mediría con
`YGNodeCalculateLayout` anidado. La implementación chocó con una
invariante dura: **Yoga 3.2.1 prohíbe hijos en nodos con measure func**
(`assertFatal` lanza `std::logic_error` — no es debug-gated) tanto al
instalar la func como al insertar el primer hijo.

## Decisión

El nodo delegado queda **contenedor Yoga normal** (sus hijos siguen
adjuntos y flex-layoutean en la pasada principal — sus rects se
descartan después). El delegado corre en una fase post-pasada dentro de
`yogaLayoutIfDirty`, en dos pasos:

- **A — medida**: `ElurRenderer.customMeasure(id, wPx, hPx)` recibe el
  tamaño que flex computó y devuelve el deseado. Solo las dimensiones
  cuyo **estilo es auto** (`YGUnitUndefined/Auto`) se materializan con
  `YGNodeStyleSetWidth/Height` + un recálculo — una dimensión explícita
  siempre gana. Se salta si el padre también es custom (entonces el
  delegado del padre decide el rect).
- **B — rects**: `ElurRenderer.customLayout(id, wPx, hPx)` devuelve los
  rects de hijos directos `[childId,l,t,w,h]*` px → `g_customRects`.
  `emitLayout` los usa en vez de los de Yoga y los excluye de la
  expansión de bbox. DFS pre-orden ⇒ un custom dentro del hijo de otro
  ya tiene su rect cuando le toca (su propia fase A quedó saltada).

Contrato del delegado (`ElurCustomLayout.Delegate` + `Ctx`):

- `Ctx.measureChild(childId, wPx, hPx)` corre `YGNodeCalculateLayout`
  standalone del subárbol del hijo (adjunto — el cálculo anidado solo
  re-deriva sus coords internas al ancho que el delegado ofrece; hojas
  internas miden por el path normal de `measureLeaf`).
- Unidades: `layoutParams` y estilos en **lógicas** (como todo el
  pipeline ADR-0120); medidas y rects en **px** en la frontera JNI —
  C++ los pasa a lógicas para `g_customRects`/`emitLayout`.
- Orden de hijos: `childOrder` (insert/remove/move) — `Ctx.children`
  es el orden declarativo, no el de Yoga.

`layout` es **StyleKey** (nombre del delegado como string; `null`/`""`
→ off y vuelve flex normal). Viaja por `update-style` porque el árbol
nativo es **JsThread-confined**: el op se espeja a `yogaSetStyle` en el
hilo JS y `yogaSetCustomLayout` solo marca `Entry.custom` + `g_dirty`.
Un setter JNI directo desde main habría mutado `g_nodes` fuera de hilo.

Kotlin mantiene el registro de delegados (`ElurCustomLayout` —
`"masonry"` de referencia) y el estado por nodo. El flag C++ se activa
en el pase anterior a que `applyStyleOnView` registre el nombre en main
— sin ese registro `customCtx` falla y el nodo sigue en flex
(**degradación graceful**: delegado desconocido = flex, no 0×0). El
registro llama `requestRemeasure([id])`, que vía `JsThread.post` marca
el nodo dirty (`yogaMarkLeafDirty` honra `custom` con `g_dirty`) y
flushea un frame — convergencia determinista, no por timing.

`layoutParams` es prop portable (`update-props` → `JSONObject` en
`Ctx.params`): Android la aplica al delegado; web la recibe e ignora
explícitamente (`approx` — sin delegados aún). `layout` en web cae al
mapeo genérico de estilos (CSS `layout` inexistente — inerte).

Threading del estado Kotlin: `customLayoutNodes`/`customLayoutParams`
/`childOrder` se escriben en main (ops) y se leen en el hilo de layout
JS (fases A/B) — `ConcurrentHashMap` + `CopyOnWriteArrayList`
(snapshots sin locks; escrituras raras, lecturas por pasada).

## Consecuencias

- **Cubierto**: mecanismo completo + `masonry` y `grid` built-in de
  referencia (masonry = greedy por columna más baja; grid = columnas
  uniformes con fila al máximo de sus hijas — ambos leen
  `columns`/`gap` por `layoutParams`), dims auto desde el delegado,
  hijos dinámicos, custom anidado (el padre da el rect; el hijo
  posiciona los suyos), toggle `layout` on/off por signal (null → str
  vacío → flag off — los encoders emiten `""` para null y
  `applyStyleProp` lo trata como ausente universal).
- Los hijos del nodo delegado consumen una pasada de flex "en vano"
  (sus rects se sustituyen) — precio del invariante de Yoga; el coste
  es O(subárbol) por pasada, igual que el layout normal.
- El primer pase tras activar `layout` puede emitir rects de flex una
  vez (flag nativo llega antes que el registro en main) — convergencia
  determinista en el siguiente flush (`requestRemeasure`), dentro del
  mismo batch.
- Un custom dentro del hijo de otro custom recibe su rect del delegado
  padre y posiciona los suyos — pero su propia medida auto interna es
  aproximación (el `measureChild` del padre devuelve su altura flex, no
  la del delegado hijo): nested-delegates se documentan como
  aproximados, no prohibidos.
- El delegado mide sus hijos en cada pasada (fase A + fase B) — el
  reference impl no cachea entre fases; un delegado con cache propio
  puede evitarlo.
- `ElurCustomLayoutTest` (JVM, 4 casos) verifica el math de ambos
  delegados; la paridad `strict-mode` cubre el vocabulario; la
  verificación end-to-end es on-device (ver abajo).

## Verificación (2026-10-03, Pixel_7 API 35, ρ=2.625, examples/masonry)

- `[trace] layout`: fase inicial (delegado aún no registrado) emite
  columna — box `h=893` = suma; tras `frame=-1` (requestRemeasure):
  box `h=515px`=196dp (columna más alta), hijos en 2 cols de 487px +
  gap 21px — m1/m4/m5 en col 0 (y=0/179/318), m2/m3/m6 en col 1
  (x=508, y=0/100/357); tail a y=557 justo bajo el box. Greedy
  verificado item a item contra el algoritmo.
- `GridDelegate` on-device (mismo run, sección grid del ejemplo):
  3 cols × 321px + gap 16px sobre `columns=3, gap=6`; fila 0 a
  `max(h)=158px`, fila 1 en y=173 (=158+16) con 2 celdas; box
  `h=304px`; tail2 a y=956 justo debajo.
- `ElurCustomLayoutTest`: 4/4 — asignación greedy masonry, altura del
  box, defaults `columns=2`/`gap=0` y `columns=1`; grid posiciona por
  celda con fila al máximo.
- Paridad `strict-mode`: 14/14 — `layout`/`layoutParams` pasan
  strictStyles/strictProps sin warnings.
- `test-ir`: 28/28 — `layout` es StyleKey válido, `layoutParams`
  portable, contrato emitido por `update-style`/`update-props`.

## Alternativas descartadas

- **Measure func en el nodo + hijos detachados de Yoga**: la "caja
  opaca" real del patrón Flutter — exige mantener un árbol virtual de
  hijos detachados (re-attach al quitar `layout`, routing de
  insert/remove/move, reordenamiento de collectCustom sin árbol). Yoga
  3.2.1 lo impide directamente (assertFatal); el path de dos fases
  logra la misma semántica visible sin árbol paralelo.
- **Direct JNI `setCustom` desde Kotlin**: mutaría `g_nodes` desde
  main — el árbol es JsThread-confined; el canal `update-style` ya
  corre donde debe.
- **Esperar al siguiente op para converger**: la primera activación
  quedaría en flex hasta cualquier op ajeno — `requestRemeasure` cierra
  el hueco determinísticamente.
