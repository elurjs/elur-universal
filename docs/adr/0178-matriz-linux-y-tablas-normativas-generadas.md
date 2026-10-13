# ADR-0178: Linux entra en la matriz normativa + todas las tablas del documento se generan

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

Con el tercer backend en producción la matriz de capacidades era
incompleta de dos maneras:

- `PROPS_CAPABILITY`/`EVENTS_CAPABILITY` solo declaraban columnas `web`
  y `android`. Las 20 divergencias del presupuesto (ADR-0146) se
  computaban sin mirar el segundo host nativo: los gaps de Linux
  (ADR-0177) solo existían en prosa, no en la fuente normativa que
  decide la portabilidad (`strictProps`/`strictEvents`), el gate de
  divergencias ni las tablas del documento.
- La generación de números (ADR-0153) se había extendido a versiones y
  conteos, pero las tablas normativas grandes seguían copiadas a mano:
  §4.2 (elementos y props), §4.3 (semántica), §4.4 (eventos), E.1
  (códigos enum del wire — la misma clase de dato cuyos códigos de
  `transition` salieron invertidos en v5.8), D.4 (vocabulario
  `StyleKey`), §15.1 (comandos del CLI) y el Apéndice C (registro de
  ADRs, que ya había publicado números con el orden roto).

## Decisión

### Columna `linux` en la matriz

`CapabilityEntry` exige los tres niveles: una entrada nueva sin columna
Linux no compila. La auditoría contra `targets/linux` da `linux: "no"`
para `url`, `draw`, `actions`, `shell`, `activeTab`, `sticky` y el
evento `action`; `approx` para `autocomplete`, `enterkey`, `maxlength`,
`label`, `href`, `as`, `animate`, `animate-exit`, `stateStyle`,
`renderPolicy` y `layoutParams` (cada una con su ficha, resuelta por el
gate). `isPortableProp`/`isPortableEvent` pasan de comparar dos campos
duros a iterar `CAPABILITY_PLATFORMS`: un backend nuevo entra a la
matriz (y a la portabilidad estricta, y a las tablas) con una sola
constante.

La definición de «divergente» existía reimplementada en tres sitios
(gate, gen-doc-data, test) cada uno con dos plataformas a mano. Ahora
es `isDivergentCapability` en `schema.ts`, importada por los tres.

Consecuencia del `no` real: `draw`, `url`, `actions`, `shell`,
`activeTab`, `sticky` y el evento `action` dejan de ser portables —
`strictProps`/`strictEvents` los rechazan y el `tck/host` certifica esa
verdad, no la de antes.

### Tablas normativas generadas

El patrón de las tablas v5.9 (wire-ops, modules…) se extiende a todas
las normativas. Fuente de cada bloque `docgen` (check-doc-sync genera,
`--check` verifica byte a byte):

| Bloque | Fuente |
| --- | --- |
| §4.2 elementos | `ELEMENT_CATALOG` (src/ir/catalog.ts — `Record<IRNodeType,…>`: un tipo nuevo sin fila no compila) |
| §4.2 props | `PROPS_CAPABILITY` completo (matriz) + `props-exact` (los exact, inline) |
| §4.3 semántica | `SEMANTIC_PROPS` con columna `linux` añadida |
| §4.4 eventos | `EVENTS_CAPABILITY` + `EVENT_DEFAULT_CLASS` (la clase va en la tabla) |
| E.1 enums | `TransitionCode`, `EVENT_CLASS_CODE`, `ENTRY_TAG` — las constantes que el encoder escribe (antes literales mágicos en `writeEntries`/`enum8` y en el bloque de código del doc) |
| D.4 StyleKey | `STYLE_KEY_GROUPS` en `catalog.ts`; `test-catalog` verifica que la unión de grupos = `STRICT_FLEXBOX_KEYS` sin duplicados |
| §15.1 CLI | `cli/commands.mjs`; `test-catalog` verifica `sub` ⇔ dispatch real de `elur.mjs` y que cada script citado existe (la fila `gen-*` la lista gen-doc-data del directorio — cazó un `gen-reconciler` fantasma del texto a mano) |
| Ap. C ADRs | H1 de cada `docs/adr/NNNN-*.md` (título vivo, no copia) |

Reglas conservadas: `docgen:skip` para citas históricas, bloques
cerrados antes de que el guard deje de vigilar el resto del documento
(el bug de apertura-fantasma se corrigió con esto).

### Build reproducible sobre fuente interna

La fuente del documento (`v5-src/`, part1..5 + `md2docx.py`) es interna
y vive fuera del repositorio por decisión — el gate corre igual sobre
ella vía `--doc-dir ../v5-src` (default) y `check:doc-sync` sigue
gateando `docs/*.md` en CI. `md2docx.py` lee la versión del H1 del
documento en vez de tenerla duplicada, y `bun run build:spec` es el
build reproducible (fuente → md → docx → pdf con el gate como
precondición). Además el `core` del CI corre
`gen-doc-data --check --run-tests` (re-mide la suite — un test nuevo
sin regenerar datos rompe la build) y `check-doc-sync --check`.

## Consecuencias

- Una columna `linux` no puede quedar mal: el compilador la exige en la
  entrada nueva y `check-divergences` la exige con ficha si es `≈`/`no`.
- El número de divergencias de capacidad baja de 20 a 14 por el cierre
  de los ocho eventos de Android y los dos que nadie despachaba
  (ADR-0179), y sube a 22 porque Linux introduce sus propias
  aproximaciones honestas: el presupuesto lo absorbió (23/23) sin
  tocarlo, con la definición por fin cubriendo todos los backends.
- Un número copiado a mano en el documento es hoy visible: o bien es
  `docgen` (generado) o `docgen:skip` (histórico declarado). El resto
  lo vigila el guard de alias ampliado (IR/ABI/HBC/EVENT en prosa).

## Alternativas descartadas

- **Generar las tablas sin tocar el código** (leer tipos TS con regex):
  frágil y la fuente no queda atada a la implementación — el catálogo
  como `Record<IRNodeType,…>` hace al compilador parte del gate.
- **Dejar Linux fuera de la matriz y escribir una tercera tabla manual**:
  reproducía exactamente el error que este ADR corrige (los `no` de
  Android ya quedaban fuera del presupuesto al vivir solo en prosa).
- **Divergencia por (prop × plataforma)** en vez de una ficha por
  entrada: tres veces el bookkeeping sin valor sobre la ficha por
  fila — la nota ya dice qué plataforma diverge y por qué.
