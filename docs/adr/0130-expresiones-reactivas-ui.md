# ADR-0130 — `${() => expr}` en `ui```: expresiones reactivas y regiones dinámicas

Estado: implementado — 2026-10-06. Cambio en el tag `ui``` (no en el IR):
los documentos generados usan los bindings `signal`/`list` ya definidos.
Sin bump de ABI.

## Contexto

En `ui``` toda reactividad exigía escribir `computed(() => …)` a mano y
pasar el signal — Mareas estaba llena de `${computed(() => …)}`. Elur
core (`html```) ya aceptaba `${() => expr}` envolviendo en `computed`;
`ui``` no. Además no había forma de alternar subárboles (`cond ? ui`…` :
null`) sin recurrir a `display: computed(...)`, que oculta pero sigue
midiendo la caja.

## Decisión

Todo valor interpolado que sea **función** se envuelve en `computed`:

- **En texto** (`<text>${() => expr}</text>`): binding `kind:"signal"`
  al computed — equivalente a pasar el computed a mano.
- **En prop** (`selected=${() => bool}`): binding `kind:"signal"`.
- **En `style`** (`style=${() => ({…})}`): el objeto resultante se
  descompone en **un binding por clave** — cada propiedad queda ligada a
  su propia señal derivada, así los cambios granulares no re-emiten el
  estilo entero.
- **Como hijo** (`<col>${() => cond ? ui`…` : null}</col>`): la primera
  evaluación (sin tracking, `untrack`) clasifica el resultado. Si es un
  `UIResult`/`null`, la interpolación se convierte en **región
  dinámica**: un nodo `list` keyed cuya factoría re-evalúa la expresión
  y monta el subárbol resultante; `null` vacía la región. Es `when` sin
  directiva nueva y con el mismo contrato que `repeat`.

`row.campo` (ADR-0138) reutiliza la misma vía de clasificación.

## Alternativas descartadas

- Nueva directiva `when(cond, a, b)`: un mecanismo más para el mismo
  problema; `() => cond ? ui : null` es JS puro y compose con maps.
- `computed` implícito siempre en hijos: rompería los hijos estáticos
  que ya son valores (string/número/UIResult directo).

## Limitaciones

- La clasificación evalúa la función una vez en el padre — una región cuya
  rama es cara paga una primera evaluación que luego el `list` rehace;
  aceptable (la factoría de `repeat` ya trabaja así).
- `() => expr` que devuelve *string/número* como hijo sigue siendo texto
  reactivo — solo los `UIResult`/`null`/`undefined` crean región.

## Verificación (2026-10-06)

- `tests/unit/test-ui-dynamic.test.ts` (texto/prop/style/regiones) y
  `tests/parity/dx-authoring.js` (35 asserts en QuickJS-ng y Hermes).
- Mareas sin un solo `computed` en `ui``` ni `display` condicional.
