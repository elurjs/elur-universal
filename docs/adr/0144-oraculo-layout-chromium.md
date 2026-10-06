# ADR-0144 — Oráculo de layout certificado contra Chromium

Estado: implementado — 2026-10-07. Tooling; sin cambio de contrato.

## Contexto

`cli/layout-oracle.mjs` corre el corpus (`tests/layout/corpus/*.json`)
contra el Yoga vendored — pero los `expect` se escribieron "derivados de
semántica de browser" sin ejecutarla: el corpus no tenía certificación
real contra un navegador.

## Decisión

- `cli/layout-oracle-web.mjs` renderiza cada caso del corpus como flexbox
  CSS real en Chromium (Playwright), mide `getBoundingClientRect` por
  nodo y compara con `expect` a ±0.5px.
- Mapeo L1→CSS es casi identidad (camelCase); las excepciones se codifican
  explícitas: edges lógicos (`marginStart`→`margin-inline-start`…),
  `flex:N`→`grow=N shrink=1 basis=0` y el default
  `flex-direction:column` de Yoga (CSS default es `row` — sin ello el
  oráculo medía otra cosa).
- `tests/layout/corpus/web-divergences.json` — manifiesto de divergencias
  Yoga↔CSS conocidas con razón por caso. El runner clasifica:
  `ok` | `KNOWN` (documentada) | `CONVERGED` (entrada obsoleta del
  manifiesto) | `FAIL` (divergencia nueva → exit 1).
- Corre en el job `visual-parity-web` de CI (mismo Chromium de
  Playwright) — un caso que empiece a divergir rompe el build.

## Divergencias certificadas (Yoga ≠ CSS, documentadas en el manifiesto)

- `align-content:stretch`: CSS reparte el sobrante entre líneas; Yoga
  apila líneas por contenido.
- `aspectRatio`: Yoga es función determinista de tamaño; CSS
  `aspect-ratio` es preferred-ratio que cede ante stretch/min/max/flex.
- `flex-shrink` implícito: CSS encoge por defecto (web defaults);
  Yoga/L1 no — desborda (semántica intencional de Elur).
- Padding anidado con `flex:1`: 10px de acumulado distinto.

## Alternativas descartadas

- Regenerar los `expect` desde Chromium: corrompería el oráculo Yoga
  (`layout-oracle.mjs` compara contra los mismos `expect`) — las
  divergencias son semánticas, no errores del corpus.
- Ignorar los casos divergentes: perdería la señal de regresión — el
  manifiesto los documenta y el runner exige que sigan iguales.
