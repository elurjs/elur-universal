# ADR-0054 — Lista nativa: `renderPolicy` sobre el nodo `list` (ABI v6)

## Estado

Aceptado — 2026-09-21.

## Contexto

ADR-0033 + ADR-0053 dejaron la virtualización en el reconciler JS con
pool estructural (rebind sobre views vivas). Medido en dispositivo:
queda un blanco residual de ~200-300 ms al inicio de un fling muy duro —
latencia física del pipeline JS (el evento de scroll compite el hilo con
trabajo por frame). Eliminarlo requiere que la ventana la posea el hilo
UI.

Toda plataforma nativa tiene el widget equivalente:

| Plataforma | Widget |
| --- | --- |
| Android | RecyclerView (+ prefetch GapWorker) |
| iOS | UICollectionView / UITableView |
| macOS | NSCollectionView / NSTableView |
| Windows | WinUI ItemsRepeater / ListView |
| Linux | GTK4 GtkListView (factory setup/bind) |
| Web | **no existe** — se queda con ventana JS |

El schema ya declara `RenderPolicy = "auto" | "custom" | "native"` y el
nodo `list` — el hueco contractual estaba previsto.

## Decisión

`list` gana tres materializaciones sobre **una sola API de app** — el
código de aplicación no cambia; `renderPolicy` decide quién ejecuta la
virtualización:

| `renderPolicy` | Materialización | Bind por fila |
| --- | --- | --- |
| `"auto"` (default) | nativa si el host declara cap `native-list` Y las filas son template; si no, JS | según materialización |
| `"native"` | widget de lista nativo del host (RecyclerView en Android) | el host escribe los `fields` en views reciclados — cero JS por fila |
| `"custom"` | superficie Skia: filas = replay de `CanvasCmd[]` (modelo Flutter) | repintar comandos con valores — cero views por fila |
| fallback | ventana JS + pool estructural (ADR-0053) | ops de view normales |

### Contrato de datos (ops nuevas — DL_ABI_VERSION 5 → 6)

El reconciler deja de emitir `create-node`/`insert-child` por fila en el
path nativo. Emite a nivel **item**:

- `set-list-template { id, template }` — el subárbol IR de la fila con
  sus `fields` marcados, una vez por lista (o cuando la plantilla cambia).
  Solo filas **template-mode** (`{kind:"template", fields}`, ADR-0031);
  factory (`render: (it) => …`) no es expresable como datos → fallback.
- `set-list-items { id, items }` — `[{ key, fields: Record<string, value> }]`.
- `list-splice { id, index, removeCount, items? }` — mutaciones granulares
  (inserciones, borrados, refresh por key) sin reenviar la lista entera.
- `list-move { id, from, to }` — reorden por key; índices vivos en el
  orden de aplicación (los emite el mismo `diffKeyed` que el path JS,
  que ahora expone `oldIndex`/`newIndex` desde su treap — recomputar
  con `indexOf` por op sería O(n²) en reversas).
- `list-update { id, key, fields }` — refresh por campo. El host hace
  rebind **quirúrgico**: solo los binds que leen los campos del patch,
  sin `notifyItemChanged` — un tick de datos no es un "item changed"
  (nada de fade ~250ms ni rebind completo con imagen por un like).
  Insert/remove/move sí conservan su animación nativa.
- `attach-event` sobre nodos del template — el host cablea listeners
  por fila y despacha el handler con payload `{key}` del item bound.

El widget nativo es también el scroll container: reporta el mismo
payload `scroll {y, vh, ty?}` (ADR-0053) para bindings de app — la app
no distingue quién virtualiza.

### Fallback y negociación

- Host sin cap `native-list` (web, siempre) → path JS actual, sin
  cambios de semántica.
- `renderPolicy:"native"` explícito sin cap → fallback JS + warning en
  dev (la portabilidad manda sobre la preferencia).
- Filas factory con policy nativa → fallback JS + warning en dev.
- La cap se declara en el descriptor `versions()` del host (V15) — el
  reconciler pregunta antes de elegir.

### Lo que el host gana y lo que paga

- **Gana**: ventana/recycle/bind en el hilo UI → el blanco en fling
  desaparece por construcción (bind síncrono antes de que la fila entre).
  Cero ops por fila durante scroll.
- **Paga**: debe implementar el adapter (inflar template, bind de
  fields, dispatch de eventos por key, supresión de item-animator si se
  quiere look estable). Semántica de identidad por key y teardown la
  define el contrato — el host la implementa, no la decide.

### Política `custom` (Skia) — misma contracto, otra superficie

El mismo `set-list-template` + `set-list-items` alimenta un widget que
dibuja filas con `CanvasCmd[]` (ADR-0020) en vez de Views: modelo
Flutter (ListView.builder recicla render objects, pinta en un canvas).
Gate propio: accesibilidad (árbol virtual — las filas no son Views),
IME en filas (overlay de view real), hit-testing geométrico. Queda
opt-in hasta que esos gates se cierren.

## Alternativas descartadas

- **`platform-view`**: es para widgets opacos (cámara, mapa). Una lista
  tiene contenido IR — texto, imágenes, handlers, a11y — que debe seguir
  siendo vocabulario de primer nivel, no un protocolo paralelo dentro
  del escape hatch.
- **Solo ventana JS más agresiva**: ya medido — la latencia es de
  pipeline (evento → JS → ops → apply), no de creación; más prefetch no
  la elimina.
- **Bind vía callback JS por fila**: `onBindViewHolder` es síncrono en
  el hilo UI — ir a JS por bind bloquea el UI thread. El contrato
  template+fields existe precisamente para que el bind sea datos puros.
- **Window host-side pero ops de view por fila**: mezcla dos niveles de
  abstracción — el host tendría que reinterpretar `insert-child` como
  notificación de adapter. Contrato de datos limpio es más simple y
  testeable.

## Consecuencias

- `DL_ABI_VERSION` 5 → 6 (ops `set-list-template`, `set-list-items`,
  `list-splice`, `list-move`, `list-update`); decoder viejo rechaza —
  bump obligatorio.
- `IR_VERSION` sin cambio: `renderPolicy` ya existe en el schema; la
  semántica de `list` se extiende, no cambia.
- Reconciler: en path nativo no materializa ventana ni pool — emite
  datos. En fallback el comportamiento es idéntico a ADR-0053.
- Identidad por key, orden y teardown son contrato (F04/R5.2/R5.4) —
  tests de conformidad del host obligatorios.
- Tests: unit (emisión de ops de datos vs fallback), parity (misma
  emisión en QuickJS/Hermes), y conformidad del host Android
  (bind correcto tras recycle, eventos por key, scroll payload).
