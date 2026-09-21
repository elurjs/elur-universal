# ADR-0037 — IR serializable: `renderItem` por id, factories en runtime (IR v7, F12)

## Estado

Aceptado — 2026-09-20.

## Contexto

F12: el mandato de v4.1 declara el IR serializable («IR sin funciones»),
pero `list.renderItem` contenía una **closure** (`ListItemFactory`) en el
caso usual de `repeat()`. `JSON.stringify(document)` la borraba a
`undefined` — un round-trip producía un IR que el reconciler ya no podía
renderizar. ADR-0014 introdujo la factory por item sin reconciliarlo con
ese mandato; la consecuencia práctica: ningún documento con `repeat()`
podía viajar por wire ni persistirse (bloqueo latente para SDUI).

## Decisión

Separación blueprint/runtime (auditoría §6.1): **el IR describe
estructura y referencias; el runtime posee los closures.**

### 1. `list.renderItem: IRNode | string` (IR_VERSION 7)

- `IRNode` = template estático (sin cambios — ya era serializable).
- `string` = id de factory (`"f<N>"`) que `repeat()` genera. El tipo
  `ListItemFactory` sale del IR — ya no es un miembro del union.

### 2. `UIResult.factories: Record<string, ListItemFactory>`

`repeat()` guarda la closure en `node.__repeat.factory` (metadata de
transporte interna, igual que `items`/`keyFn` antes de interpolar); al
interpolar el nodo en `ui\`\`` se registra en `factories[id]` y el meta
se borra. Los `UIResult` anidados (layouts, fragmentos) mergean sus
`factories` igual que `signals`/`handlers`/`keyFns`.

### 3. `ReconcilerOptions.factories`

El reconciler resuelve `renderItem` string por `ctx.factories[id]`; id
sin factory registrada → `console.error` + la lista no renderiza (fallo
explícito, no silencioso). Todos los puntos de entrada que ya pasaban
`keyFns` pasan ahora `factories`: `renderIR` (web), `createScreenHost`,
`renderUniversalBody`/`renderUIResultFragment` (SSR), entries de
targets web/Android.

## Alternativas descartadas

- **Union `IRNode | ListItemFactory | string`**: mantener la función en
  el tipo dejaría el incumplimiento vivo — el propósito del ADR es que
  el IR *de autoría* sea serializable, no admitir la forma que lo rompe.
- **Serializar la función** (`fn.toString()` + eval): inseguro,
  depende de semántica de closures que no sobrevive a un boundary, y
  prohibido en engines sin `eval`.
- **Registry global mutable fuera del UIResult**: rompe el aislamiento
  por pantalla/entry — dos `repeat()` con el mismo código en entries
  distintas compartirían estado implícito.

## Consecuencias

- Todo `IRDocument` producido por `ui\`\`` (con o sin `repeat()`) es
  `JSON.stringify`-seguro: round-trip conserva la referencia.
- El contrato queda honesto: «IR serializable» ya no es una promesa con
  excepción silenciosa. SDUI futuro puede mandar blueprints + resolver
  factories registradas en cliente.
- Breaking interno: IR hand-authored con `renderItem: fn` debe migrar a
  `renderItem: "id"` + `factories` en el reconciler (dos tests migrados).

## Verificación

- `test-repeat.test.ts`: `renderItem` string + factory en
  `result.factories` + round-trip JSON conserva la referencia.
- `tests/parity/ui-array.js`: el contrato corre en QuickJS-ng y Hermes
  (repeat → id → factories → round-trip).
- E2E feedstress (usa `repeat()` con factory real): verde.
