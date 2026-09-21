# ADR-0041 — Diff keyed con treap implícito + rechazo estricto de `irVersion`

## Estado

Aceptado — 2026-09-20.

## Contexto

Dos hallazgos de la auditoría (§11, V06/V07):

- **V06**: el diff keyed simulaba el orden resultante con
  `array.splice` + reconstrucción completa del mapa `key→pos` tras cada
  movimiento. Las operaciones emitidas eran mínimas, pero el trabajo
  interno era cuadrático: reverse de 100/200/400 filas ejecutaba
  10.100/40.200/160.400 escrituras en mapas — el reconciler se vuelve
  el cuello de botella en listas grandes reorderadas.
- **V07**: `createReconciler` no validaba `irVersion`. Un IR generado
  con otra versión del toolchain (o corrompido en tránsito) se
  renderizaba silenciosamente con semántica incorrecta — la clase de
  bug que solo aparece en producción.

## Decisión

### 1. Secuencia implícita (treap) para el orden keyed

El orden corriente de filas keyed se mantiene en un **treap implícito**
(árbol binario indexado por tamaño de subárbol, prioridades
pseudoaleatorias deterministas vía hash de la key — sin `Math.random`,
reproducible entre motores). Operaciones:

- `rank(node)` — posición de una fila: O(log n) esperado.
- `insertAt(pos, node)` / `removeAt(pos)` — O(log n) esperado.
- Sin reconstrucción de mapas: el `key→nodo` se mantiene una sola vez.

El algoritmo de diff sobre la secuencia no cambia: mismas ops emitidas
(moves mínimos verificados: reverse n → n−1, rotate 1000 → 1 move).

ES5-seguro y DOM-free: closures + objetos planos, sin class fields,
sin APIs de host. Verificado en QuickJS-ng y Hermes (paridad 26/26).

### 2. Validación estricta en la frontera

`createReconciler` rechaza cualquier `IRDocument` cuyo `irVersion` no
coincida exactamente con el `IR_VERSION` del runtime
(`[elur] irVersion=X no soportada`). No hay compat retroactiva dentro
del proceso: los artefactos generados se regeneran con el toolchain
(`gen:all`), que es la vía soportada de migración. El rechazo ocurre en
la única frontera por la que entra todo IR (routed, no-routed, SSR,
paridad) — no en cada renderNode.

Los fixtures de tests/paridad se migraron a `IR_VERSION`/literal
corriente; el fixture JSON con versión vieja se conserva como test de
datos legados (parse, no render).

## Consecuencias

- Trabajo interno del diff: reverse 100/200/400/800 → 200/400/800/1600
  escrituras en mapas (**O(n)**, era O(n²)). Mismo número de ops.
- Medición: bun 1.x, x86-64, 2026-09-20 (probe de la auditoría
  instrumentando `Map.prototype.set`).
- `irVersion` inválido o ausente falla en el primer render, con
  mensaje que incluye ambas versiones — diagnóstico inmediato en vez
  de render corrupto silencioso.
- Sin cambio de wire format ni de IR: es validación del contrato
  existente, no un contrato nuevo.
