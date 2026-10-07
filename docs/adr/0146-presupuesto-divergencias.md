# ADR-0146 — Presupuesto de divergencias semánticas web↔nativo

Estado: implementado — 2026-10-07.

## Contexto

Auditoría externa (`PENDIENTES.md §9`): el framework promete "una
semántica, muchos hosts" pero web y Android divergen deliberadamente en
~20 puntos repartidos en tres sitios desconectados y sin conteo global:

1. `tests/layout/corpus/web-divergences.json` — 7 divergencias
   geométricas Yoga↔CSS toleradas por el oráculo Chromium (ADR-0144).
2. `PROPS_CAPABILITY`/`EVENTS_CAPABILITY` — niveles `approx`/`no` por
   backend en `src/ir/schema.ts`.
3. ADRs sueltos — divergencias estructurales sin representación en las
   dos anteriores (`display:contents` bbox, shaping de canvas).

La pregunta sin respuesta: ¿cuántas son, por qué cada una, y qué impide
que crezcan sin control? Modelo: el patrón `--max-warnings` de ESLint —
el conteo actual se congela como presupuesto; cada divergencia nueva
exige ficha clasificada; superar el tope rompe CI.

## Decisión

**Tres clases** de divergencia:

- `normativa` — decisión deliberada de diseño (sin tope de conteo).
- `aproximacion` — el host se acerca con degradado documentado
  (congelada: el presupuesto es el conteo actual, solo puede bajar).
- `bug-aceptado` — comportamiento erróneo aceptado con motivo
  (presupuesto 0: ninguna sin justificación fuerte).

**Fichas en las tres fuentes** (sin duplicar datos):

- `web-divergences.json`: cada entrada pasa de string a ficha
  `{class, adr, note}`.
- `CapabilityEntry` gana `divergence: {class, adr}` — obligatorio cuando
  los niveles difieren o alguno no es `exact`; prohibido en el resto
  (`no`/`no` es vocabulario declarado sin implementar, no divergencia).
- `tests/divergences/manifest.json`: sección `structural` para
  divergencias sin caso de corpus ni prop + el objeto `budget`.

`adr` resuelve a `docs/adr/NNNN-*.md` (los ≤12 son entradas de índice,
registro formal desde 0013) o `doc:<referencia>` para vocabulario
pre-registro del documento maestro.

**`cli/check-divergences.mjs`** — deriva el conteo de las tres fuentes
y falla (exit 1) ante: ficha sin `class`/`adr`/`note` válidos; entrada
geométrica apuntando a caso de corpus inexistente (stale); conteo por
clase sobre presupuesto. `--report` imprime el desglose para la revisión
periódica (corre en `android-parity.yml` nightly, sin gate).

El oráculo Chromium (`layout-oracle-web.mjs`) sigue igual — solo lee la
ficha en vez del string; un fail no listado rompe el runner como antes y
un `CONVERGED` obliga a retirar la entrada (el checker la marca stale).

## Consecuencias

- Estado inicial contado: **24 divergencias** — 3 normativas
  (flex-shrink≠CSS en L1, renderPolicy única superficie en web, hover
  sin puntero), 21 aproximaciones, 0 bugs aceptados.
- Subir el presupuesto exige editar `manifest.json` en el PR → rastro
  visible en el diff; la regla vive en este ADR.
- Una divergencia geométrica nueva rompe el oráculo hasta que recibe
  ficha; si la clase supera el budget, el checker rompe CI hasta que el
  PR traiga el ADR que la justifica.

## Verificación

- `cli/check-divergences.mjs` — paso en job `core` de `ci.yml`.
- `tests/unit/test-divergences.test.ts` — mismas reglas en vitest.
- `--report` en `android-parity.yml` — revisión periódica visible.

## Alternativas descartadas

- **Budget único global**: mezclaría decisiones deliberadas con
  limitaciones — las normativas no deberían consumir el techo de las
  aproximaciones.
- **Ponderación por severidad**: scoring subjetivo sin mecánica clara;
  la clasificación ya separa lo deliberado de lo deudado.
- **Fichas en un solo JSON**: duplicaría `note`/niveles que ya viven en
  `schema.ts` — la fuente de verdad de capability es la matriz.
