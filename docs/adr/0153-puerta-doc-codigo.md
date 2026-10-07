# ADR-0153 — Puerta doc↔código: bloques `docgen` + `doc-data.json`

Estado: implementado (2026-10-07)

## Contexto

La revisión externa del documento maestro diagnosticó el problema
sistémico detrás de los erratas que ella misma encontró (focus
restoration stale en §4.3/§8.4 tras ADR-0149, `EVENT_CONTRACT_VERSION 2`
vivo tras el bump a 3): **los números se copian a mano entre cuatro
fuentes de verdad** (v5-src → docx/pdf, ESTADO.md, IMPLEMENTACION-NATIVA,
PENDIENTES.md) y ninguna herramienta impide el drift.

## Decisión

Tres piezas:

1. **`docs/doc-data.json`** (generado por `cli/gen-doc-data.mjs`) — la
   fuente única de números del documento: versiones de contrato
   importadas del propio `src/`, conteos derivados del filesystem
   (ops wire, claves semánticas, capabilities, corpus, lanes de
   paridad, ADRs), divergencias por clase (misma lectura que
   `check-divergences.mjs`), matriz de API Android parseada de
   `build.gradle.kts`. Los números **medidos** (tests vitest) se
   refrescan solo con `--run-tests` — se conserva el último valor
   con su fecha.
2. **Bloques `docgen`** — `<!-- docgen:NOMBRE -->` … `<!-- /docgen:NOMBRE -->`
   en los .md vivos (v5-src + ESTADO + IMPLEMENTACION-NATIVA +
   PENDIENTES). `cli/check-doc-sync.mjs --write` los reinyecta desde
   doc-data.json; `--check` falla con drift. Estilo inline (celda de
   tabla) y multilínea soportados.
3. **Guard inline** — `<CONST> <n>` en prosa debe igualar el valor
   vigente (caza `SEMANTICS_VERSION 2` en una sección v5.4). Las
   referencias históricas legítimas se marcan `<!-- docgen:skip -->`
   al final de la línea — la supresión es explícita y visible.

Las fichas editoriales por contrato (etiqueta, ADR curado) viven en
`CONTRACT_META` dentro del propio checker: un contrato nuevo sin ficha
rompe el gate — obliga a documentarlo.

## Alternativas descartadas

- **Generar el documento entero desde código** — el documento es prosa
  argumentada; solo los números/tablas se pudren. Los bloques acotan la
  generación a lo que drifta.
- **Solo check, sin regeneración** — marcaría el drift pero seguiría
  costando editar a mano; `--write` hace la corrección trivial.
- **Un JSON por número en vez de bloques en sitio** — exigiría reescribir
  la estructura del documento; los marcadores conviven con el texto.
- **CI workflow** — excluido del scope actual; el gate corre local
  (`bun run check:doc-sync`) y está listo para enchufar.

## Consecuencias

- Regeneración ordenada: `gen-doc-data` → `check-doc-sync --write` →
  md2docx. El `--check` corre gratis en cualquier momento.
- Supresiones `docgen:skip` son inventariables — un grep lista todo lo
  que el gate no vigila.
- Los ADRs históricos quedan fuera del guard (son registros de época).
