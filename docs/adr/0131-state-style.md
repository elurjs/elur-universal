# ADR-0131 — `stateStyle`: estados visuales declarativos (pressed/hovered/focused/selected/disabled)

Estado: implementado — 2026-10-06. Prop portable nueva en el contrato
(`PROPS_CAPABILITY`, aditiva). Web y SSR comparten serializador; Android
usa listas de estado nativas — ningún estado viaja por el bridge en
runtime.

## Contexto

Resaltar el puerto seleccionado, oscurecer al pulsar, deshabilitar un
control — Mareas lo hacía con `computed` por clave de estilo
(`backgroundColor: computed(() => sel ? a : b)`), que re-emite estilo al
nodo por el wire en cada interacción y solo sirve para estado *de datos*
(no hay forma de declarar `:pressed` nativo).

## Decisión

`stateStyle` es una prop de **estilo declarativo por estado**:

```ts
stateStyle={{ pressed: { opacity: 0.85 }, selected: { backgroundColor: "#0A2A3B" } }}
```

- **Contrato** (`src/ir/schema.ts`): `StateStyleName =
  "pressed"|"hovered"|"focused"|"selected"|"disabled"`. Solo claves
  **visuales** (colores, opacidad, bordes, tipografía, transforms); en
  `strictStyles` las de layout (`width`, `flex*`, `padding`…) se
  descartan con warn nombrando la clave — un estado nunca re-layout.
- **Web** (`base-css.ts`): hoja gestionada única — un `CSSStyleSheet`/
  `<style>` donde cada `(nodo, estado)` genera una regla
  `[data-elur-id][data-elur-<state>] { … }` con el mismo serializador que
  SSR; `update-props` la mantiene, `delete-node`/`unmount` la limpia.
  El backend marca los atributos de estado (`data-elur-pressed`, …)
  como ya hacía para a11y.
- **SSR** (`html-applicator.ts`): colecciona los specs y emite las reglas
  con el **mismo serializador** — el HTML servido ya lleva los estados;
  la hidratación no los regenera.
- **Android** (`ElurRenderer` + `ElurBoxDrawable` nuevo): el spec se
  materializa en `StateListDrawable` (fondo por estado),
  `ColorStateList` (tinta de texto) y `StateListAnimator` (elevación);
  `ElurBoxDrawable` reemplaza el fondo por uno que dibuja color +
  **bordes por lado** + radio — la misma primitiva sirve a `stateStyle`
  y a los `border*Width` por lado.

## Alternativas descartadas

- Estados via signal (re-emisión por el wire): es lo que se venía
  haciendo — tráfico por cada press, exactamente lo que se evita.
- Solo `pressed`: insuficiente — `selected` y `disabled` son los que
  Mareas más necesitaba; `hovered`/`focused` vienen gratis del mismo
  mecanismo.

## Verificación (2026-10-06)

- `tests/unit/test-state-style.test.ts` (9): schema, strict, hoja web,
  paridad serializador SSR↔web, limpieza en unmount.
- `tests/parity/dx-authoring.js`: validación strict DOM-free.
- Kotlin compila (`assembleDebug`); `ElurBoxDrawable` cubre también los
  `border*Width` por lado pendientes.
