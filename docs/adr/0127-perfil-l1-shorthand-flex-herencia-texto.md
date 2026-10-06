# ADR-0127 — Perfil L1 en ambos motores, shorthand `flex` y herencia de estilos de texto

Estado: implementado — 2026-10-06. `IR_VERSION` 9 → **10** (enmienda la
semántica de resolución de estilos del IR; ADR-0107 queda enmendado en su
aplicación: L1 es el perfil de *ambos* backends, no solo de Yoga).

## Contexto

Mareas destapó tres divergencias que hacían que el mismo árbol `ui```
pintara distinto en web y Android:

1. **Defaults de flexbox distintos.** ADR-0107 declaró L1 normativo
   (`flexShrink` explícito, default **0** — el de Yoga), pero el backend
   web no lo aplicaba: CSS da `flex-shrink: 1` por defecto. En Android un
   `scroll-view` sin `flexShrink` declarado no se encogía y el scroll no
   funcionaba; en web sí — por accidente del navegador.
2. **`flex` certificado pero ausente.** ADR-0107 lista `flex` en el
   vocabulario L1, pero `StyleKey` no lo incluía y los backends no lo
   expandían.
3. **Sin herencia tipográfica.** CSS hereda `color`, `fontFamily`,
   `fontSize`, `fontWeight`, `fontStyle`, `lineHeight`, `letterSpacing`,
   `textAlign`, `textDecoration`; Android (Views) no hereda nada. La app
   tenía que repetir `...type.body()` en cada `<text>` — en web además
   la herencia UA interfería (texto dentro de `<a>` heredaba el color del
   enlace).

## Decisión

El **reconciler resuelve** — los backends siguen siendo aplicadores
puros:

- **`resolveStyle`** (reconciler) aplica, en este orden:
  1. Defaults de rol (`ADR-0128`).
  2. Estilo del autor.
  3. **`flex` → longhands**: `flex: N` expande a `flexGrow:N;
     flexShrink:1; flexBasis:0`; los longhands explícitos ganan.
  4. **Herencia tipográfica**: cada nodo de texto recibe las claves
     heredables del contexto de sus ancestros `as`-resuelto, salvo que
     las declare propias. Los no-texto no las reciben (Android mediría
     fuentes en vistas sin texto).
- **`ELUR_BASE_CSS`** (`src/backends/web/base-css.ts`) aplica L1 en el
  DOM: `* { min-width:0; min-height:0; box-sizing:border-box }`,
  `border: 0 solid`, reset de `hN`/`a`/`button`/`input` (UA no dicta
  tipografía ni márgenes — `as` es semántica, no estilo), placeholder
  visible en ambos esquemas, `color-scheme` por root, foco visible
  respetando reduced-motion. La inyectan SSR (`<style>` en `<head>`),
  hidratación y montaje SPA — una sola fuente.
- **`border*` en web**: `borderWidth`/`borderColor` sin `borderStyle`
  implican `solid` (en Android el borde pinta solo por tener ancho).

`IR_VERSION` sube a 10 porque el *significado* de un documento IR cambia:
un `text` sin `color` ahora puede llevarla heredada — los fixtures con
`irVersion:9` hardcodeado se regeneraron.

## Alternativas descartadas

- Herencia por backend (que Android resolviera en Kotlin): duplica la
  tabla de claves heredables y la medida off-UI (ADR-0116) necesita la
  tipografía *final* en JS para `PrecomputedText`; resolver en el
  reconciler mantiene una sola fuente.
- `inherit` explícito por prop: más verboso y no es lo que un
  desarrollador espera — la herencia es la norma en ambos mundos.

## Verificación (2026-10-06)

- `tests/unit/test-l1-layout.test.ts` (flex→longhands, defaults,
  herencia) y `tests/parity/dx-authoring.js` (mismo corpus bajo
  QuickJS-ng y Hermes, 35 asserts).
- Mareas: eliminados los `flexShrink:1, minHeight:0` repetidos y el CSS
  global que toca `[data-elur-type]`.
