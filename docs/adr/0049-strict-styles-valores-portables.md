# ADR-0049 — strictStyles valida valores + semántica `as` portable

## Estado

Aceptado — 2026-09-21.

## Contexto

La auditoría (§11, V14) señaló que `strictStyles` "descarta claves con
warn, no valida valores/unidades/capabilities" — un estilo
`{width: "12em"}` pasaba el modo estricto (la clave es válida),
renderizaba en web y era ignorado silenciosamente por Yoga en Android:
divergencia invisible exactamente la clase de bug que el modo estricto
existe para prevenir. En el mismo hallazgo: "un TextView no se vuelve
heading por tener `as="h1"` en el IR" — la semántica portable solo
existía en web (swap de tag real).

## Decisión

### 1. `validateStyleValue(key, value)` — tabla del contrato portátil

En `src/ir/schema.ts` (DOM-free), acotada a lo que AMBOS lados
interpretan de verdad (Yoga `yogaSetStyle` + `applyStyle` Kotlin):

- **Dimensiones** — `number` | `"<n>%"`; `auto` solo donde Yoga lo
  acepta (width/height/flexBasis/margin\*). `min*/max*` y `padding*`
  admiten `%` pero no `auto`.
- **Solo número** — gap/rowGap/columnGap, flexGrow/Shrink, zIndex,
  fontSize, lineHeight, letterSpacing, borderRadius/Width, opacity,
  translateX/Y, scaleX/Y, rotate. Un string `"8px"` ya no entra: en
  Yoga sería ignorado (isNum=false, sin `%`).
- **Enums acotados al conjunto mapeado por Yoga** — flexDirection
  {row,column} (los `*-reverse` renderizan en web pero Yoga no los
  aplica → fuera), flexWrap, justifyContent, alignItems/Self (+baseline
  en Self), position, display, overflow, fontStyle, textAlign,
  textTransform, textDecoration, borderStyle, objectFit
  {cover,contain,fill}.
- **fontWeight** — number | "normal" | "bold" (Kotlin: bold o ≥600).
- **Strings libres** — fontFamily, boxShadow, color/\*Color.

Misma política que las claves: warn por entrada + `delete` — la op
sigue viajando con el resto portable.

### 2. `as` → heading accesible en Android

Web hace swap de tag real (`<div>`→`<h1>`). Android no tiene tags —
el equivalente es `ViewCompat.setAccessibilityHeading(view, true)` para
`as ∈ {h1..h6}`: TalkBack anuncia "heading" y permite navegación por
encabezados. El prop en Android solo cambia semántica a11y — el View
sigue siendo TextView (layout idéntico).

## Alternativas descartadas

- **Validar contra CSS completo** (aceptar "12em", "row-reverse"):
  reproduciría la divergencia web↔Android que el modo estricto debe
  prevenir.
- **Elevar enums a Yoga** (soportar reverse en el C++): agranda el
  vocabulario nativo por simetría, no por necesidad — si una app lo
  pide, se añade en Yoga + Kotlin + tabla a la vez.
- **Heading por estilo (`fontWeight`)**: un texto grande no es un
  encabezado — la semántica va en `as`, que ya existía en el contrato.

## Consecuencias

- `strictStyles: true` ahora garantiza portabilidad real clave+valor —
  lo que pasa el filtro renderiza igual (o falla visible) en ambos.
- TalkBack puede navegar por encabezados; `as` deja de ser prop
  ignorado en nativo.
- La matriz exacto/aproximado/no-soportado sigue pendiente de la
  verificación en dispositivo (R4.7) — la tabla documenta la intención.

## Referencias

- Auditoría §11, hallazgo V14.
- `src/ir/schema.ts` — `validateStyleValue` + tablas.
- `src/reconciler/reconciler.ts` — `emitStyle` aplica ambos filtros.
- `targets/android/.../ElurRenderer.kt` — `as` → accessibilityHeading.
- `tests/unit/test-ir.test.ts` — valor no portable eliminado.
