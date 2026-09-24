# ADR-0066 — Perfil de layout declarado, style-state por nodo, safe-area/IME universal y cache de medidas (U12)

**Estado**: aceptado · **Fecha**: 2025-09-23 · **Cierra**: U12

## Contexto

El mini-flex de filas nativas y el aplicador visual compartían defects
de semántica de layout:

1. **Shorthand + longhand sumaban** — `marginLeft:4` con `margin:8`
   producía 12px en vez de 4 (CSS: el longhand hace override).
2. **Eje cruzado siempre stretch** — los hijos eran `MATCH_PARENT` en el
   eje cruzado, así que `alignItems:center/end` quedaba como gravity
   no-op sobre una view que ya llenaba el eje.
3. **`space-between` silenciado** — el gravity no lo expresa y quedaba
   una aproximación vacía.
4. **Estilos reactivos de layout** — un bind de style sobre
   `width`/`margin`/`padding`/`flexGrow` iba al aplicador visual, que
   los ignoraba: geometría vieja permanente.
5. **Style parcial destruía estado** — `applyBackground` reconstruía el
   `GradientDrawable` solo con las keys del patch, perdiendo
   `borderRadius`/`borderColor`/`backgroundColor` aplicados antes.
6. **Safe-area solo en tabs** — el padding del status bar vivía dentro
   de `materializeShell(tabs)`; el feed (stack) quedaba edge-to-edge
   bajo la status bar. IME sin compensación.
7. **Medidas sin cache** — cada relayout de Yoga re-medía las hojas en
   el hilo UI aunque contenido y constraints fueran idénticos; el latch
   de 500ms era la única protección.

## Decisión

**Perfil declarado del mini-flex** (`NATIVE_ROW_LAYOUT_KEYS`): el host
expresa `width/height`, `flexGrow`→weight, `gap`,
`justifyContent`→gravity + spacers de peso para `space-between`,
`alignItems`/`alignSelf`→stretch (`MATCH_PARENT`) o gravity del eje
cruzado (`WRAP_CONTENT` + `lp.gravity`), y `margin*`/`padding*` con
override longhand. Lo demás de STRICT_FLEXBOX (`position`, edges,
`min/max`, `wrap`, `flexShrink`/`basis`, `zIndex`, `display`,
`overflow`) sigue inelegible — fallback declarado al path JS+Yoga, con
motivo. Además, las keys de dimensión (`NATIVE_ROW_DIM_KEYS`) rechazan
valores no numéricos: `"50%"`/`"auto"` serían ignorados en silencio por
`dim()` → inelegibles.

**Style-state por nodo** (`styleStates[transformKey]`): todo patch de
`update-style`/bind se fusiona antes de aplicar; los aplicadores que
reconstruyen estado (`applyBackground` → GradientDrawable) leen el
estado completo. Muere con el nodo en `removeView`.

**Safe-area/IME universal**: un único `setOnApplyWindowInsetsListener`
en `init` sobre `container` — `paddingTop = systemBars.top` para todo
shell; `paddingBottom = ime.bottom` con teclado, o `sys.bottom` cuando
ningún shell compensa (`shellBottomInset = 0`). El shell tabs registra
su barra (`shellBottomInset = bnv.height`) y no duplica el inset.

**Cache de medidas**: `measureCache[id]` mapea
`(w,wMode,h,hMode,contenido,fontScale) → packed`, acotado a 8 entradas
por nodo con evicción por inserción. El contenido incluye
texto+textSize+typeface — se auto-invalida al cambiar el contenido o la
configuración de fuente, sin latch artificial.

## Verificación

- vitest 31/31 en test-native-list (2 nuevos: `%` inelegible,
  margin/padding/alignSelf elegibles) · suite 444/444.
- parity 38/38 (qjs+hermes) — espejo ES5 de ambos checks.
- On-device: feed renderiza bajo status bar (padding visible en
  captura), filas intactas con margins correctos, LIVE/BURST nominales,
  cero crashes.

## Consecuencias

- El perfil de fila es contrato: toda key de layout nueva requiere
  implementación real en el mini-flex o rechazo explícito — nunca
  ignorado silencioso.
- `styleStates` es la única fuente de verdad visual por nodo; todo
  aplicador que reconstruya estado debe leerla.
- Controles visibles y alcanzables: inset universal garantiza que el
  contenido Yoga no quede bajo barras del sistema ni teclado.
