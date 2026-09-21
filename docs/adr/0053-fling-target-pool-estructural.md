# ADR-0053 — Fling target nativo (`ty`) y pool estructural de filas

## Estado

Aceptado — 2026-09-21.

## Contexto

ADR-0033 definió la ventana virtual, pero en fling rápido quedaban dos
defectos medidos en dispositivo (feedstress, emulador x86_64):

- **Ventana reactiva, no predictiva**: el reconciler solo conocía `y`
  actual; en fling el scroll físico nativo avanzaba mientras el pipeline
  JS (dispatch → effect → diff → encode → JNI → apply) alcanzaba el
  destino ~300-500 ms tarde → zonas en blanco hasta el settle.
- **Pool solo por key**: ADR-0031 aparca filas removidas indexadas por
  key de item, lo que solo sirve al volver atrás. Además solo filas
  template-mode (`fields`) entraban al pool; las filas factory
  (`render: (it) => ui`` `) tenían `fields === undefined` →
  `destroySubtree` completo por fila en cada detach. Un salto de ventana
  de ~35 filas costaba ~2500 ops de display (~85 ms de apply) más la
  re-invocación de factory + inflación de ~8 Views por fila.

Worklets (ADR-0025) y CESM no resuelven esto: el runner actual corre en
el hilo JS y solo actualiza propiedades de views existentes — no puede
materializar las views que faltan. La referencia industrial (FlashList)
ganó con **reciclaje nativo de views + rebind de datos**, no con más
prefetch.

## Decisión

### 1. Target de fling nativo (`ty`)

`ElurScrollView` (ScrollView propio) replica la física del fling con un
`OverScroller` paralelo al interceptar `fling(velocityY)`: conoce el
`finalY` exacto en el instante del gesto. El evento `scroll` extiende su
payload (ADR-0033) con campo **opcional**:

```json
{"y": 0, "vh": 0, "ty": 0}
```

`ty` = destino del fling en unidades lógicas; se limpia en `ACTION_DOWN`.
Campo aditivo — consumidores que no lo lean siguen funcionando; no
constituye bump de ABI.

### 2. Ventana predictiva continua

Con `ty` (o estimación `y + velocidad·120 ms` acotada a 2.5 viewports
cuando falta), el reconciler materializa el rango **continuo**
`[min(y, destino), max(y+vh, destino)]` — nunca excluye el viewport
actual. Span acotado a `2.5·vh` para que un solo diff no sature el hilo
JS; durante ráfaga se aplica throttled (~100 ms) y el watchdog de settle
(el host re-reporta `y` 120 ms tras el último movimiento) garantiza que
la ventana final siempre aplica.

### 3. Pool estructural (rebind sobre views vivas)

Las filas que salen de ventana se aparcan **con su estructura nativa**
(scopes + node ids + views), no solo por key. Al materializar un item
nuevo:

- Se vend una estructura aparcada (LRU, acotada por `poolSize`).
- Se disponen solo los effects de binding (`trackBinding` — suscripciones
  a signals del item viejo), no las views ni el scope.
- `renderNode` en modo *remap* re-renderiza el IR del item nuevo sobre
  los ids existentes: salta `create-node`/scopes/`insert-child`, emite
  `update-style`/`update-prop`/`set-text`/`attach-event` contra los ids
  reutilizados.
- Los handlers re-emitidos referencian el item nuevo (identidad correcta
  tras rebind — `attachEvent` re-emplaza por nombre en el host).
- Overflow del pool → evicción LRU con `destroySubtree` real (cota de
  memoria intacta — ADR-0030).

## Alternativas descartadas

- **Prefetch por velocidad solo** (iteración anterior): estimación que
  falla en flings con rebote/cambio de dedo; `ty` nativo es exacto.
- **UIThreadRunner para crear views**: ADR-0025 fase nativa sigue sin
  implementar y aun así un worklet no conjura views — el cuello era
  inflación, no latencia de evento.
- **RecyclerView como backend nativo de `list`**: máximo rendimiento pero
  rompe el modelo aplicador-puro (el backend tomaría decisiones de
  estructura y el IR perdería el control de la ventana). Candidata a
  evaluación futura si el rebind no basta en listas con filas más pesadas.
- **Pool por tipo de vista explícito (`itemType`)**: API extra sin
  beneficio aquí — todas las filas factory comparten estructura por
  construcción del mismo `render`.

## Consecuencias

- Payload `scroll`: `{y, vh, ty?}` — extensión aditiva, sin bump de
  `DL_ABI_VERSION` (los DisplayOps no cambian).
- `ReconcilerContext` gana bookkeeping de estructuras aparcadas y
  disposers de binding por fila; `createReconciler` los inicializa.
- Medido (feedstress, emulador, commit 3cb4e71): commit de salto de
  ventana ~2500 ops/85 ms → **1233 ops/56 ms**; commits de rebind
  ~222 ops/<2 ms. Filas materializadas llegan con contenido completo.
- Limitación residual honesta: el blanco inicial de un fling muy duro
  (~200-300 ms) es latencia de pipeline JS (el evento compite con trabajo
  por frame en el mismo hilo) — física del modelo actual, comparable a
  FlatList. La eliminación total requiere gestión de ventana nativa.
- Tests: `tests/unit/test-virtual-list.test.ts` (rebind estructural,
  conteos de create/insert) y `tests/parity/virtual-list.js` — mismos
  invariantes bajo QuickJS-ng y Hermes.
