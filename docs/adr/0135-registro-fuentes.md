# ADR-0135 — Registro de fuentes: `elur.app.json` → assets Android + `@font-face` web

Estado: implementado — 2026-10-06. Aditivo a `elur.app.json` (clave
`fonts`) y al manifiesto de host artifacts; sin cambio de wire.

## Contexto

Mareas declaraba las fuentes dos veces y de formas distintas:
`fonts.ts` (stack CSS para web) y `fonts.android.ts` (familia del
sistema), porque Android solo aceptaba familias instaladas (`sans-serif`,
`serif`, `monospace`…) y la web solo ficheros con `@font-face`. Ninguna
de las dos sabía de la otra — un peso/estilo nuevo tocaba los dos
ficheros y el `Typeface.create(name, style)` de Android ni siquiera
miraba el peso numérico: `fontWeight`/`fontStyle`/`fontFamily` se
pisaban entre sí según el orden de llegada de las props.

## Decisión

- **`elur.app.json` declara `fonts`**: array de ficheros con
  `{ family, file, weight?, style? }` (además de los aportes
  `fonts[]` de cada `elur.plugin.json`). Una fuente de verdad.
- **`elur gen-host-integration` (build Android)** copia cada fichero a
  `assets/fonts/` y emite `fonts.json` con el manifiesto resuelto
  (`family → [{file, weight, style}]`), igual que el resto de
  artifacts de host.
- **Android** (`ElurFontRegistry`): parsea el stack CSS de
  `fontFamily` (`"Inter", sans-serif`) — primera familia con
  fichero registrado gana; las genéricas (`sans-serif`, `serif`,
  `monospace`, `cursive`, `fantasy`, `system-ui`) mapean a las del SO.
  La tripleta (familia, peso, cursiva) se guarda por vista
  (`ids.xml` → `R.id.elur_font_spec`) y se resuelve junta —
  `TypefaceCompat.create(ctx, base, weight, italic)` — de modo que
  el orden de las props es irrelevante y el peso numérico sí llega.
  Medida y pintado comparten la resolución (el measurer usa
  `view.typeface`).
- **Web**: `kit-ssr` sirve `/_elur/fonts/<file>` con el MIME por
  extensión (`.woff2`→`font/woff2`, `.ttf`, `.otf`, `.woff`) y emite el
  bloque `@font-face` generado del manifiesto en el `<head>` — tanto en
  streaming como en respuesta completa. `fontFamily` viaja como stack
  CSS literal — el navegador hace el fallback que en Android hace el
  registry.

## Alternativas descartadas

- `Typeface.create(name, style)` directo: no acepta peso numérico y
  pisa estilo al cambiar familia; `TypefaceCompat.create(ctx, tf,
  weight, italic)` cubre API 24+ (minSdk del target).
- Un `@font-face` por stack en el CSS base: las familias son por app —
  el manifiesto las genera, no la hoja fija.
- Carpeta pública del consumidor (`public/fonts`): mezcla assets de app
  con los del framework; `/_elur/fonts/` es un espacio propio y
  versionable por contrato.

## Limitaciones

- Sin `font-display` configurable aún (se emite `swap` fijo).
- El registry Android carga el `Typeface` por uso con caché en memoria;
  no hay límite de caché — una app con decenas de familias debería
  medirlo.
- Fuentes variables (`.ttf` variable): el peso se pasa a
  `TypefaceCompat`, que solo aprovecha ejes en API 28+.

## Verificación (2026-10-06)

- `tests/unit/test-fonts.test.ts` (3): manifiesto `fonts[]` agrupado,
  `@font-face` emitido, `/_elur/fonts/` servido con MIME.
- Compila `targets/android` (`assembleDebug`) con minSdk 24.
