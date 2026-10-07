# ADR-0152 — Vocabulario semántico v3: estados de formulario, rango y acciones a11y

Estado: implementado — 2026-10-07. Bump `SEMANTICS_VERSION` 2→3 (cambio de
vocabulario = ADR + bump, regla del contrato). Sin cambio de wire
(`update-semantics` ya codifica entradas escalares tipadas) ni de
`DL_ABI_VERSION`. `EVENT_CONTRACT_VERSION` 2→3 (nueva clave `action` en
`EventDataMap` y en el vocabulario universal de eventos).

## Contexto

La revisión externa del documento v5.4 señaló que el vocabulario
semántico (v2, ADR-0117) no cubre formularios reales: falta `value`/
`range` para widgets de valor, `expanded` para disclosures,
`invalid`/`required` para validación y un canal de acciones a11y
personalizadas (el equivalente a `accessibilityActions` de TalkBack).

## Decisión

Nuevas claves en `SEMANTIC_PROPS` (src/ir/semantics.ts es la fuente
normativa; los valores siguen siendo escalares — `null` retira):

| Clave | Web | Android |
| --- | --- | --- |
| `expanded` | `aria-expanded` | `nodeInfo.addAction(ACTION_EXPAND|COLLAPSE)` — no hay flag de expanded en nodeInfo < API 36; la acción disponible ES el mecanismo nativo (TalkBack anuncia "double-tap to expand/collapse") |
| `invalid` | `aria-invalid` (tokens `grammar`/`spelling` pasan directos) | `nodeInfo.isContentInvalid` — TalkBack anuncia "invalid" |
| `required` | `aria-required` + atributo `required` en input/textarea/select | `stateDescription` con texto localizado (`elur_a11y_required`) — **aproximación**: Android no tiene flag de requerido |
| `valueMin`/`valueMax`/`valueNow` | `aria-valuemin`/`-valuemax`/`-valuenow` | `RangeInfoCompat.obtain(FLOAT, min, max, now)` — solo cuando las tres partes están presentes (no hay rango parcial válido) |
| `valueText` | `aria-valuetext` | `stateDescription` compuesta — **aproximación**: no hay campo de texto-de-valor nativo |
| `actions` | `no` — DOM no tiene API de acciones invocables por lector de pantalla | `addAction(AccessibilityActionCompat)` + `performAccessibilityAction` despacha el evento |
| `checked:"mixed"` | `indeterminate` en input / `aria-checked="mixed"` | `checkable+unchecked` + `stateDescription` "partially checked" (nodeInfo sin tristate) |

### Evento `action`

Nueva entrada en el vocabulario universal de eventos (`discrete`,
payload `{action: string}`). El handler se enlaza con `attach-event`
como cualquier otro evento (`@action` en `ui```). En Android la
invocación viene de `performAccessibilityAction` del delegate a11y:

- Acciones de sistema derivadas de `expanded` (`ACTION_EXPAND` →
  `"expand"`, `ACTION_COLLAPSE` → `"collapse"`).
- Acciones custom declaradas en `actions` (CSV `id|Etiqueta`; sin `|`
  la etiqueta es el id). Ids internos desde `A11Y_ACTION_BASE`.

Prioridad de despacho: handler `@action` si existe, si no el handler
`press` del nodo (activación canónica — mismo criterio que React
Native, donde expand/collapse invocan `onClick`).

En web `attach-event "action"` escucha el CustomEvent `elur:action`
(`detail.action` = id) — canal programático real, pero sin disparo por
lector de pantalla: la clave `actions` se declara `web:"no"` y se
refleja en `data-elur-actions` para diagnóstico.

### `stateDescription` compuesta

`required`, `checked:"mixed"` y `valueText` comparten el único campo
de estado libre de Android; `composeStateDescription` las concatena en
orden fijo (`valueText`, parcial, requerido) con strings localizables
(`elur_a11y_*` en res/values + values-es).

## Presupuesto de divergencias

`required` y `valueText` suman 2 aproximaciones → el tope
`aproximacion` sube 21→23 en `tests/divergences/manifest.json`
(mismo PR + este ADR, según la regla del manifiesto). `actions` es
`normativa` (limitación de plataforma, sin tope). `checked:"mixed"` en
Android queda documentado en la nota de la fila `checked` (sigue
`exact` para bool).

## Alternativas descartadas

- **`value`/`range` como objeto compuesto** (`{min,max,now}`): el wire
  de `update-semantics` solo admite escalares; claves planas
  `valueMin/Max/Now` siguen el vocabulario ARIA
  (`aria-valuemin/max/now`) sin tocar el codec.
- **`setError()` para `invalid`**: `isContentInvalid` ya anuncia el
  estado; el texto del error es contenido propio de la app (un `text`
  visible con `live`), no viaja en la clave — aria-errormessage exigiría
  un IDREF a otro nodo, que el vocabulario escalar no puede expresar.
- **Acciones como props con callback** (`onXxx` por acción): rompe el
  modelo de un handler por evento; un solo evento `action` con el id en
  el payload cubre N acciones y reutiliza `attach-event` sin cambio de
  ABI.
- **`actions` en web como `aria-keyshortcuts`**: son conceptos
  distintos (atajos de teclado vs acciones invocables del SR); declarar
  `web:"no"` es más honesto que un mapeo forzado.

## Límites

- `required`/`valueText`/`checked:"mixed"` en Android dependen de que
  TalkBack lea `stateDescription`/extras — lectores antiguos pueden
  no anunciarlas (aproximación documentada).
- Etiquetas de `actions` no pueden contener comas ni `|` (formato CSV
  `id|Label`) — limitación del canal escalar.
- `expanded` en Android anuncia estado por la acción inversa
  disponible, no por un flag textual — un lector que ignore acciones
  no oye "expanded".
- El evento `action` en web solo se dispara programáticamente
  (`elur:action`); ningún lector de pantalla DOM lo invoca.

## Verificación

- Unit (vitest+jsdom): `test-a11y.test.ts` +6 casos — emisión por
  `update-semantics`, atributos aria (expanded/required/invalid/
  value*/mixed), SSR serializa los mismos atributos, `elur:action`
  despacha el handler con el id.
- Paridad (qjs + Hermes): `tests/parity/semantics.js` — 15 asserts:
  routing de las 9 claves, retirada por `null`, encode wire, versión
  de contrato de eventos.
- Kotlin: `compileDebugKotlin` verde — `setContentInvalid`,
  `RangeInfoCompat`, `AccessibilityActionCompat` verificados contra
  androidx.core 1.16 real (javap del AAR cacheado).
- `check-divergences` OK con budget 23.
