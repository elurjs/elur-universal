# ADR-0201 — Paridad nativa de props de texto/input (fase 1)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

ADR-0196 declaró `no` en Android/Linux para 15 props web-only. La
primera tanda de mayor uso es la de texto/input:

`maxLines`, `textOverflow`, `selectable`, `multiline`, `rows`,
`readOnly`, `autoCapitalize`, `spellcheck`.

## Decisión

### Web

Ya materializadas desde el backend DOM; se corrigen dos detalles:
- `multiline` convierte a `<textarea>` **antes** del resto del batch,
  para que `rows`/`readOnly`/`autoCapitalize`/`spellcheck` caigan en el
  textarea y no en el `<input>` retirado.
- Tests nuevos en `tests/unit/test-text-props.test.ts`.

### Android (`ElurRenderer.applyPropsOnView`)

- `maxLines` → `TextView.maxLines`; `textOverflow` → `ellipsize`
  (`END`/`MIDDLE`/`START`/ninguno); `selectable` → `setTextIsSelectable`
  (TextView, no EditText).
- `multiline` → `setSingleLine(false)` + `TYPE_TEXT_FLAG_MULTI_LINE` +
  gravedad top/start + no scroll horizontal.
- `rows` → `EditText.setMinLines`.
- `readOnly` → `KeyListener` original guardado por nodo y restaurado;
  cursor oculto. No usa `disabled` (conserva selección/copia).
- `autoCapitalize`/`spellcheck` → flags de `InputType`
  (`CAP_SENTENCES/WORDS/CHARACTERS`, `NO_SUGGESTIONS`).
- Limpieza del mapa de KeyListeners en destroy/delete.

### Linux (`Applicator::applyProp`)

- `maxLines` → `gtk_label_set_lines`; `textOverflow` →
  `gtk_label_set_ellipsize` (Pango); `selectable` →
  `gtk_label_set_selectable`; `readOnly` → `gtk_editable_set_editable`.
- `autoCapitalize`/`spellcheck` → `GtkInputHints`
  (`UPPERCASE_*`, `SPELLCHECK`) preservando el resto de hints.
- `multiline`/`rows` siguen en `no` en Linux: `text-input` usa
  `GtkEntry` (1 línea); migrar a `GtkTextView` es una fase posterior.

## Niveles de la matriz

- `maxLines` pasa a `web:"exact", android:"approx", linux:"exact"`:
  en Linux se verificó con el host GTK real (probe con texto de 5
  líneas y `maxLines` 1/2 → alturas 15/30; sin límite → 75). Android
  sigue `approx` hasta la verificación on-device.
- `textOverflow`/`selectable`/`readOnly`/`autoCapitalize`/`spellcheck`
  pasan a `android:"approx", linux:"approx"` con nota de verificación
  pendiente (misma ficha ADR-0201). No se declaran `exact` sin la
  evidencia que exige ADR-0196.
- `multiline`/`rows`: `android:"approx", linux:"no"`.
- El budget de divergencias sigue en 42 (las entradas ya eran
  divergentes; solo cambia el nivel y la ficha).

## Verificación

- Web: `tests/unit/test-text-props.test.ts` (3 casos).
- Android: `assembleDebug` compila; la verificación funcional queda en
  el carril on-device (pendiente de hardware).
- Linux: build C++ y probe real con `elur-linux --trace`: texto de 5
  líneas (75 px), `maxLines:1` (15 px), `maxLines:2` (30 px);
  `textOverflow:"ellipsis"` recorta. La verificación de
  selectable/readOnly/autoCapitalize/spellcheck queda en el TCK de
  plataforma (pendiente).
- `bun run typecheck` y la suite unitaria.

## Consecuencias

- Se reduce la deuda de 15 a 7 props sin implementación nativa
  (`variant`, `horizontal`, `scrollLeft`, `paging`, `inverted`,
  `columns`, `fallbackSrc`).
- La matriz no sobredeclara: `approx` + nota + ficha es el estado real
  hasta la evidencia on-device.
