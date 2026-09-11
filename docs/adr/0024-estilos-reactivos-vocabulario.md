# ADR-0024 — Estilos reactivos por clave + vocabulario `StyleKey` expandido

## Estado

Aceptado (Phase 1 · IR_VERSION 3→4).

## Contexto

El prop `style` existía desde M0 pero con dos gaps reales:

1. **No era reactivo**: `node.style` se emitía una vez como objeto
   estático. Un `style=${{ color: signal }}` dejaba el `Signal` crudo
   dentro del objeto — el backend lo aplicaría como `[object Object]`.
   Estilos que dependen de estado (un row que se pone rojo al expirar)
   eran imposibles sin re-render estructural.
2. **Vocabulario desincronizado**: `StyleKey` declaraba claves que
   ningún backend consumía (`flexWrap`, `alignSelf`, `flexBasis`,
   `min*Width/Height`) y omitía claves ya implementadas (`opacity` en
   Android, `position`+edges en Yoga). Además Android esperaba colores
   como `Number` empaquetado — un `"#fff"` universal (válido en web)
   caía silenciosamente a negro.

## Decisión

### Bindings por clave (`StyleInput`)

`IRNode.style` pasa de `Style` a `StyleInput`: cada `StyleKey` admite
`number | string | Binding`. `ui`` convierte signals dentro del objeto
style en `{kind:"signal"}` por clave — mismo mecanismo que props. El
reconciler suscribe cada binding y emite `update-style` **parcial**
(`{[key]: value}`) en cada cambio; el mount emite el valor resuelto
junto a las claves estáticas.

```tsx
ui`<row style=${{ backgroundColor: isOverdue ? "#e34" : "#fff" }}>`
ui`<row style=${{ color: colorSignal, padding: 8 }}>`   // mixto
```

El wire (`update-style` → JSON en DL) **siempre lleva `Style`
resuelto** — los bindings son internos del reconciler, nunca viajan.
SSR serializa el valor inicial; la hidratación re-suscribe.

### Vocabulario

`StyleKey` crece con las claves que ambos backends pueden mapear:

- **Posición**: `position`, `top/right/bottom/left` (Yoga + CSS).
- **Visibilidad**: `display` (`none` → `YGDisplayNone` + `View.GONE`;
  `flex` default), `overflow` (`hidden` → `clipChildren`).
- **Texto**: `fontFamily`, `fontStyle`, `textTransform` (Kotlin lo
  aplica en `updateText` via mapa por id), `textAlign`, `textDecoration`,
  `lineHeight` (multiplicador ambos lados).
- **Visual**: `opacity` (ya en Android), `boxShadow` (web passthrough;
  Android ≈ `elevation` = max(blur, offsets) del string — aproximación
  documentada, sombras con color quedan fuera del vocabulario),
  `objectFit` (`cover`/`contain`/`fill` → `ScaleType`).
- `zIndex` añadido al vocabulario: web es directo; Android lo trata
  como no-op (el orden es el del árbol — `bringToFront` rompería el
  espejo con Yoga).

Yoga C++ ahora consume `flexWrap`, `alignSelf`, `flexBasis`,
`min/maxWidth/Height`, `display` — antes eran declaradas e ignoradas.

### Colores

`parseElurColor`: `Number` → packed int (legacy), `String` →
`Color.parseColor` (`#rgb`/`#rrggbb`/`#aarrggbb`/nombres CSS). Unifica
el literal universal — el mismo `"#e34"` funciona en los 3 paths.

### Unidades

`number` = unidad lógica (px web / dp Android — Yoga multiplica por
`g_density`); `string` = valor CSS en web y, en claves de color,
`parseColor` en Android. Unitless (`opacity`, `flexGrow`, `zIndex`,
`fontWeight`, `lineHeight`) = sin unidad en ambos.

## Alternativas descartadas

- **Signal en el objeto style completo** (`style=${styleSignal}`):
  re-emite el objeto entero — soportable pero el per-key cubre el caso
  real (una propiedad que cambia) con ops mínimas.
- **Clases/stylesheets** (`className`, themes): CSS no existe en
  Android; un sistema de tema es una capa de app sobre signals, no del
  IR. Posponer hasta que una app real lo pida.
- **Pseudo-estados** (`:hover`, `:pressed`): el hover no existe en
  touch; `pressed` requeriría estado nativo→JS por frame. Los estados
  interactivos se modelan hoy con signals + eventos (`@press`…).

## Consecuencias

- `IR_VERSION` 3→4 (valores binding en `StyleInput` + claves nuevas).
- Claves no implementadas por un backend = ignoradas (contrato
  best-effort visual — el layout nunca depende de una clave visual).
- `STRICT_FLEXBOX_KEYS` espeja el vocabulario completo.

## Verificación

`test-style-reactive.test.ts` (4 tests: binding en ui``, mount+update
en reconciler, merge parcial en web, nuevas claves → CSS) +
`tests/parity/style-reactive.js` (qjs + hermes).
