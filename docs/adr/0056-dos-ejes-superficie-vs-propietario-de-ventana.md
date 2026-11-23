# ADR-0056 — Lista: dos ejes ortogonales — `renderPolicy` (superficie) vs `list.materialization` (propietario de ventana) — IR v9

## Estado

Aceptado — 2026-09-23.

## Contexto

ADR-0009 definió `RenderPolicy = "auto" | "custom" | "native"` como la
tecnología de render de un nodo/subárbol — quién **pinta**: vistas del SO
o el renderer Skia. ADR-0054 lo reusó sobre el nodo `list` para elegir la
estrategia de virtualización: `renderPolicy:"native"` pasó a significar
«usa RecyclerView». Eso confla dos preguntas distintas:

- ¿Quién pinta las filas? — vistas del SO vs Skia (superficie).
- ¿Quién posee la ventana? — widget de colección del host
  (RecyclerView/UICollectionView: ventana, reciclaje y bind por campo en
  el hilo UI) vs ventana virtual + pool estructural del reconciler.

La conflación hacía inexpresable una combinación legítima: filas como
vistas nativas materializadas por la ventana JS (superficie `native` +
ventana `js`) — que es exactamente lo que hoy produce el fallback en un
host con cap. Y obligaba a `custom` a arrastrar la semántica de lista
Skia sin que existiera la cap correspondiente.

La propuesta de documento v5 ya fija la separación (§5.3 plan de
plantilla, §5.5 lista/viewport, §7.2 dial): este ADR la hace contrato.

## Decisión

**`renderPolicy` queda restringido al eje de superficie.** Sus valores no
cambian: `auto` | `native` | `custom`, aplicable a cualquier nodo. Sobre
una lista ya no elige widget ni ventana.

**`list.materialization` es el eje de propietario de la ventana:**

| Valor | Quién posee ventana/reciclaje/bind | Requisitos |
| --- | --- | --- |
| `"host"` | Widget de colección del host. El reconciler emite ops a nivel item (`set-list-template`, `set-list-items`, `list-splice`, `list-move`, `list-update`); cero ops de vista por fila durante scroll | cap `native-list` + filas **template** + superficie de views |
| `"js"` | Ventana virtual + pool estructural en el reconciler (ADR-0031/0033/0053): las filas son ops de vista normales | ninguno — es el único camino en hosts sin cap (web) |
| `"auto"` (default) | `host` si se reúnen los requisitos; si no, `js` silencioso | — |

**Matriz completa:**

| renderPolicy | materialization | Resultado |
| --- | --- | --- |
| `native`/`auto` | `host` | RecyclerView/UICollectionView (cap `native-list`) |
| `native`/`auto` | `js` | vistas nativas materializadas por la ventana JS |
| `custom` | `host` | lista Skia — filas = replay `CanvasCmd[]` sobre la superficie Skia; la cap `canvas-list` no existe aún → fallback `js` con motivo |
| `custom` | `js` | superficie Skia ausente → fallback con diagnóstico (ADR-0009) |

Bajo `custom` **no hay nada nativo**: ni vistas del SO ni widgets de
colección. «Host» en esa columna significa siempre la lista sobre la
superficie Skia (ventana/reciclaje dentro del renderer propio); nunca un
RecyclerView u otro widget de plataforma.
| cualquiera | `auto` | `host` si cap + template + views; si no, `js` |

**Degradación con motivo (U06):** `materialization:"host"` que no puede
cumplirse emite warning en runtime con la razón exacta — `cap
'native-list'` ausente, filas factory no serializables, o cap
`canvas-list` ausente. `auto` degrada en silencio (es la preferencia por
defecto, no una exigencia).

**Estilizado idéntico en ambos propietarios.** El estilo se escribe una
sola vez en el vocabulario IR del template: valores estáticos se hornean
en la vista inflada; `{kind:"signal", signal:"<campo-del-item>"}` se
re-bindea por campo — quirúrgico en `host` (`list-update`), `update-style`
en `js`. Un binding a signals ajenos al item hace la fila inelegible para
`host` (cae a `js` con motivo). La app nunca estiliza distinto según quién
virtualiza.

## Compatibilidad

`repeat({policy:"native"})` conserva su efecto práctico: `materialization`
por defecto es `"auto"`, que con cap + template sigue eligiendo el widget
host. El cambio semántico es que `policy:"native"` ya no *exige* el path
host con warning — esa exigencia se expresa ahora con
`materialization:"host"`. Las apps que querían «RecyclerView o nada»
migran una palabra (`examples/feedstress` migrado).

## Consecuencias

- `IR_VERSION` 8 → 9 (campo `list.materialization` nuevo; un consumidor
  v8 ignoraría el campo y podría divergir en la elección de path).
- `DL_ABI_VERSION` sin cambio: las ops de lista no cambian; cambia quién
  las selecciona.
- `custom`+`host` reserva la cap `canvas-list` sin implementarla — el
  diagnóstico explícito ya cumple la regla de ADR-0009 (nunca silencioso).
- El fallback JS queda como primer ciudadano expresable, no como castigo:
  un host puede declarar la cap y la app aun así pedir `js` (p. ej. para
  paridad exacta de comportamiento entre plataformas en QA).

## Alternativas descartadas

- **`renderPolicy` como alias del propietario** (estado anterior):
  reintroduce la conflación y bloquea `native`+`js`.
- **Valores `auto|native|js` para el eje nuevo**: `native` como valor de
  ventana choca con `native` como superficie — misma palabra, dos
  significados. `host` nombra al propietario real.
- **`virtualization`/`window` como nombre de campo**: `virtual` ya es la
  config de la ventana JS (rowHeight/overscan) — un segundo campo con
  «ventana» en el nombre confunde más que aclara; `materialization` es el
  término que ADR-0054 ya usaba en su tabla.

## Verificación — 2026-09-23

- vitest 414/414 — matriz de ejes: `native`+`js` produce ventana JS sobre
  views con cap presente y sin warning; `host` sin cap / con factory /
  con `custom` degrada con motivo distinto por causa.
- parity 34/34 (qjs + hermes) — misma matriz en `native-list.js`.
- `bun run typecheck` limpio; `./gradlew assembleDebug` sin cambios de
  Kotlin (el eje se resuelve entero en el reconciler).
