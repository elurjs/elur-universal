# ADR-0117 — Semántica v2: state estructurado, hint y foco

Estado: implementado — 2026-10-02.

## Contexto

ADR-0108 dejó diferido el vocabulario de estado a11y
(`checked`/`selected`/`disabled`), `hint` y la gestión de foco.
`checked` además existía como prop común (Switch.isChecked /
input.checked por el path genérico) sin valor a11y — TalkBack lo veía
solo si el widget nativo lo exponía.

## Decisión

`SEMANTICS_VERSION = 2`. Seis claves nuevas en `SEMANTIC_PROPS`, todas
escalares por el mismo wire (op 24, sin cambio de ABI):

| Clave | Web | Android |
| --- | --- | --- |
| `checked` | input → `.checked`; resto → `aria-checked` | `CompoundButton.isChecked` + `nodeInfo.checkable/checked` |
| `selected` | `aria-selected` | `View.isSelected` |
| `disabled` | `aria-disabled` + attr `disabled` en forms | `View.isEnabled = !v` |
| `hint` | input/textarea → `aria-placeholder`; resto → `aria-description` | `nodeInfo.hintText` |
| `focused` | `focus()`/`blur()` | `requestFocus()`/`clearFocus()` |
| `focusable` | `tabindex=0/-1` | `View.isFocusable` |

Decisiones no triviales:

- **`checked` mueve de prop a semántica** — una sola clave materializa
  estado del widget Y anuncio a11y. `applyPropsOnView` conserva la rama
  `checked` porque las filas de native-list (ADR-0054) no pasan por la
  separación semántica del reconciler.
- **Delegate acumulativo** (`a11yMeta` por view): role/hint/checkable
  solo existen en `AccessibilityNodeInfo` — con un delegate por clave,
  cada `setAccessibilityDelegate` pisaba al anterior. Purga en
  delete-node.
- **`focused` es tolerante al orden de ops**: en web la intención queda
  pendiente (`__elurFocus`) y `insert-child` la materializa tras conectar
  (update-semantics puede preceder al attach; `focus()` sobre detached
  es no-op). En Android `view.post` difiere el requestFocus al attach.
- **`focused` no tiene representación SSR** — es acción runtime, no
  estado serializable.
- **disabled=true bloquea interacción** (`isEnabled=false`): la
  semántica a11y correcta — un nodo deshabilitado no toma foco.

## Verificación

- 7 tests jsdom nuevos en `test-a11y.test.ts` (14/14): checked en
  input/no-input, disabled, selected, hint por tipo, focusable+focused,
  routing por update-semantics, serialización SSR.
- TCK T4 ampliado on-device (emulator-5554): `TCK-END passed=28
  failed=0` + trazas `[trace] a11y checked=true / selected / disabled /
  hint=activa el envío / focusable` materializadas sobre un `switch`
  real.
