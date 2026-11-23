# ADR-0073 — Corpus de semántica cross-engine y frontera del lowering ES5

Estado: aceptado — 2026-09-25 · hallazgo U19 (auditoría v4.1 §12.6)

## Contexto

La auditoría midió que Hermes sin `-Xes6-block-scoping` devuelve `3,3,3`
para `for (let i...) fns.push(() => i)` donde QuickJS devuelve `0,1,2`, y
que la TDZ no se aplica. El pipeline evita la divergencia bajando todo a
ES5 — decisión tomada sin un corpus que delimite qué construcciones la
exigen y qué semántica pierde en el camino.

## Decisión

`tests/semantics/corpus.js` + `cli/run-semantics.mjs` (`bun test:semantics`,
gate en `tests/unit/test-semantics.test.ts`): un corpus determinista de
45 probes ejecutado en 4 lanes con el par Hermes declarado (ADR-0072):

| Lane | Artefacto | Rol |
| --- | --- | --- |
| qjs-source | source JS | referencia de semántica nativa |
| hermes-source | HBC del source | divergencias nativas del runtime |
| qjs-es5 | ES5 bajado | artefacto de producción |
| hermes-es5 | HBC del ES5 | artefacto de producción |

**Contrato de producción (gate):** `qjs-es5 ≡ hermes-es5` probe a probe.
Ambos motores ejecutan el mismo artefacto ES5 — esa igualdad es el
invariante que certifica la paridad semántica del producto.

**Tablas informativas (no gate):**

- `hermes-source` vs `qjs-source` — divergencias del runtime nativo. Hoy
  justifican el lowering obligatorio: `let-loop-closure` 0,1,2→3,3,3,
  `let-tdz` y `const-tdz` no lanzan.
- lanes ES5 vs `qjs-source` — semántica que el lowering elimina
  *uniformemente en ambos motores*. Hoy: TDZ (let/const leídos antes de
  declarar devuelven `undefined`, no `ReferenceError`) y `BigInt`.
  Restricción del código embebido, no divergencia cross-engine —
  documentada en AGENTS.md.

## Medición (2026-09-25, par clone `hermesc@e759604b51f0`/`hermes@024718d876c9`)

Sobre el propio corpus: `source=6541B → es5=23683B` (+262 %),
`hbc-src=13827B → hbc-es5=28573B` (+107 %). El coste de lowering de
bundles reales sigue el patrón ya medido en ADR-0068 (+125 %/+43 %/+51 %
en fuente sobre signals/reconciler/app). Todo cambio de configuración del
lowering debe re-correr `test:semantics` y registrar `SEM-SIZE`.

## Alternativas descartadas

- **Source directo a Hermes con `-Xes6-block-scoping`**: el flag no se
  conserva como configuración del artefacto — depende de cada invocación
  de `hermesc` — y no cubre las construcciones que sí difieren más allá
  del scoping. Además el artefacto ya se compila desde ES5 para soportar
  sintaxis que ningún flag habilita.
- **Lanes distintas por motor** (source en qjs, ES5 en hermes): dos
  artefactos distintos = el camino más testeado (source TS) deja de ser
  el que corre en producción. Se mantiene un solo artefacto ES5 en ambos.

## Pendiente honesto

- El corpus cubre 45 construcciones elegidas, no Test262 completo — su
  cobertura crece con cada divergencia encontrada, pero no es exhaustivo.
- El lowering elimina TDZ — código embebido que dependa de que una TDZ
  lance se comportará distinto en producción que en un test sobre source.
  Mitigado por la documentación en AGENTS.md y por correr la suite de
  parity sobre el artefacto ES5, no sobre source.
