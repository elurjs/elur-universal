# ADR-0145 — Regla de admisión del vocabulario de opcodes

Estado: implementado — 2026-10-07. Sin cambio de ABI (la metadata es del
esquema, no del wire — los bytes emitidos no cambian).

## Contexto

Auditoría externa del documento de arquitectura (`PENDIENTES.md §9`):
`DL_ABI` 10 tiene 24 opcodes; 5 son específicos de la lista nativa
(18–22) más `reset-node` (23) nacida para su pool estructural. Cada op
nueva obliga a implementarla en el encoder TS (`format.ts`), los
emits C++ (`dlOps.inc`), el decoder Kotlin (`DlOpsDecode.kt` +
`WireOp`) y cada backend presente/futuro — y el backend web ya ignora
las ops 18–23 (la materialización `js` no las emite): los backends
implementan *fragmentos* del protocolo hoy, como hecho, sin decisión
documentada.

El riesgo: si cada componente carismático exige sus ops, el protocolo
crece sin control y la paridad se convierte en una tabla de huecos.
Nada impedía añadir la op 25 editando una sola tabla.

## Decisión

**Regla normativa:** ops parametrizables antes que ops por-componente.
Una op dedicada nueva exige ADR con una sección explícita — *por qué el
canal genérico no la cubre* — nombrando la alternativa rechazada:

| Canal genérico | Cubre |
| --- | --- |
| `update-props` (JSON) | configuración por nodo — precedentes `animate` (ADR-0023), `stateStyle` (ADR-0131), `layoutParams` (ADR-0122) |
| `platform-view` (ops 14–16) | vistas propias de módulos (ADR-0080) |
| `update-semantics` | vocabulario a11y (ADR-0108) |
| delegados `layout`/`layoutParams` | layout no-flex por subárbol (ADR-0122) |
| `update-style` | claves de estilo |

Una op nueva solo se justifica cuando el host debe actuar
**estructuralmente** (orden de hijos, pooling, view-holding, navegación)
o cuando el payload exige un encoding que `update-props` no puede
expresar de forma segura.

**Enforcement mecánico** — `WireOpDef` gana metadata de admisión:

- `adr` — el ADR que introdujo la op (formato `ADR-NNNN`; el registro
  formal con archivo empieza en 0013, los ≤12 resuelven a índice).
- `scope: "core" | "component"` — `component` = ligada a un tipo de
  nodo concreto; exige `justification` no vacía.
- `COMPONENT_OPS` — set cerrado de nombres component-scoped
  (`set-list-*`, `list-update`, `list-move`, `reset-node`). Añadir un
  nombre requiere editar el set en `gen-wire-codec.mjs` y en
  `test-wire-schema.test.ts` — rastro visible en el PR además del ADR.

Valida en dos lugares: `cli/gen-wire-codec.mjs` (falla el codegen →
falla `gen:all` → falla CI) y `tests/unit/test-wire-schema.test.ts`.

## Consecuencias

- Las ops 18–23 quedan *grandfathered* con `scope:"component"` y
  `justification` explícita — documentadas como lo que son, no fingidas
  genéricas.
- Las ops 1–17 y 24 quedan `scope:"core"` con su ADR de introducción.
- El backend web implementa un subconjunto del protocolo por diseño
  (las ops `component` de la lista nativa no se emiten bajo
  materialización `js`) — deja de ser un hecho implícito: `scope` lo
  declara.
- Coste de una op legítima: una línea en la tabla + ADR — el guard-rail
  no añade fricción a cambios justificados, solo a los injustificados.

## Verificación

- `test-wire-schema.test.ts` (vitest): unicidad de code/name, `adr`
  resoluble a archivo, `component` exige `justification` + pertenencia
  al set cerrado.
- `gen-wire-codec.mjs` valida antes de emitir — misma regla, falla el
  build de assets si el esquema no la pasa.
- Los artefactos generados (`dlOps.inc`, `DlOpsDecode.kt`) son
  byte-idénticos a los anteriores — metadata sin efecto en el wire.

## Alternativas descartadas

- **Solo documentar la regla en AGENTS.md**: sin enforcement mecánico
  la regla degrada con el tiempo — el pendiente pedía acción, no solo
  documentación.
- **Op genérica `call-view-method`/`structured-subtree`**: un canal
  "haz cualquier cosa" destruye el tipado del decoder y el property
  testing del wire (ADR-0069) — el escape ya existe y es más seguro:
  `platform-view` con vocabulario propio por módulo.
- **`scope` más fino (per-backend)**: el dato útil hoy es core vs
  componente; granularidad por backend duplica la tabla sin decisión
  nueva.
