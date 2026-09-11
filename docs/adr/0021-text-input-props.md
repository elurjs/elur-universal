# ADR-0021: text-input completo — keyboard/autofill/selección + evento `select`

## Contexto

`text-input` era mínimo: `placeholder` + `value` + evento `input`
(IME-safe, ADR-0007). El MVP exige tipos de teclado, autofill y
selección programática (plan §1.3). Cada plataforma expone esto con
vocabulario distinto (HTML `type`/`inputmode`/`enterkeyhint`/
`autocomplete`; Android `InputType`/`imeOptions`/`autofillHints`).

## Decisión

**Props neutrales de intención; cada backend mapea al nativo.**

- `keyboard`: `default|email|number|decimal|phone|url|password`.
  Web → `type` + `inputmode` (`decimal` → `type=text`+`inputmode=
  decimal`: `type=number` rechaza separadores locales). Android →
  `InputType` flags.
- `autocomplete`: token libre (spec web). Android mapea los tokens
  comunes a `AUTOFILL_HINT_*` (el resto pasa literal); `off`/`none` →
  `IMPORTANT_FOR_AUTOFILL_NO`.
- `enterkey`: `done|go|next|search|send` → `enterkeyhint` /
  `imeOptions` (IME_ACTION_*).
- `maxlength`: número → `maxLength` / `InputFilter.LengthFilter`.
- `selection`: `{start,end}` **write-only** — fija caret/rango
  programático (`setSelectionRange`/`setSelection`). No se lee de
  vuelta: el estado de selección lo reporta el evento `select`.
- **Evento nuevo `select`** (vocabulario congelado → este ADR):
  clase `discrete`. Payload: en web el handler recibe el DOM event
  (lee `e.target.selectionStart/End`, convención `input`); en Android
  `"start,end"` vía `callHandlerWithString`. Requiere subclase
  `ElurEditText` (`onSelectionChanged` es protected en EditText).

IR_VERSION 2 → 3.

## Alternativas descartadas

- **`selection` bidireccional (leer+escribir)**: lectura de selección
  como prop exigiría sync host→JS continuo — el evento `select` es el
  canal correcto (reporta cambios sin polling).
- **Nodo separado `textarea`/multiline**: fuera de scope; `text-input`
  sigue single-line (multiline = decisión propia con su ADR si llega).
- **Emitir `select` también en input**: duplicaría notificaciones —
  `input` ya cubre cambios de valor; `select` solo cambios de selección
  (caret move sin teclear).

## Verificación

- `tests/unit/test-text-input-props.test.ts` (jsdom): keyboard→
  type+inputmode (email/decimal/password), attrs autocomplete/
  enterkey/maxlength, selection→setSelectionRange, evento select →
  handler; SSR serializa los mismos attrs (html-applicator).
- Android: `compileDebugKotlin` OK — `ElurEditText`, InputType/
  imeOptions/autofillHints/LengthFilter/setSelection en `updateProps`,
  `select` → `onSelect` → bridge.
