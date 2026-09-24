# ADR-0057 — Pool estructural: firma de compatibilidad por keys aplicadas + op `reset-node` — DL ABI v7

## Estado

Aceptado — 2026-09-23.

## Contexto

ADR-0033 introdujo el pool estructural: una fila detachada conserva sus
views nativas y un item nuevo puede re-renderizarse sobre sus ids
(rebind) si «la estructura de tipos coincide». El audit (U03) encontró
que la comparación era solo de **tipos en orden DFS** — dos filas con la
misma forma pero keys aplicadas distintas se reciclaban igualmente:

- A: `<row style={bg:"red"} @press={…}>` — B: `<row>` — mismos tipos
  (`row>text`), keys distintas. Al rebind, B nunca emite `update-style`
  para `backgroundColor` ni `attach-event` para `press`: la view reciclada
  **conserva el fondo rojo y el listener de A**, y el press ejecuta la
  closure del item viejo (probe reproducido: botón de B disparaba la
  acción de A).
- El caso simétrico en template-mode: `style:{color:{kind:"signal",
  signal:"color"}}` se aplica solo si el item tiene campo `color` — un
  item sin él heredaba el color del anterior.
- Estado efímero del view (foco, selección de texto, `checked`, scroll
  interno, animación en curso) no estaba cubierto por ningún op: es
  estado del holder, no del IR.

## Decisión

**1. Compatibilidad de reciclaje = firma por nodo, no solo tipos.**
`RowStruct` pasa de `{ids, types}` a `{ids, sigs}`: por cada nodo en DFS
preorder se guarda `tipo | styleKeys aplicadas | propKeys aplicadas |
eventKeys | presencia de text`. «Aplicada» descuenta bindings
`{kind:"signal"}` cuyo signal no resuelve para ese item — la firma es de
lo que el render **emitió**, no de lo declarado en el template.
Reciclar exige `sigs` idénticos posición a posición; en caso contrario
la fila aparcada se destruye y el item se crea de cero (comportamiento
anterior al pool para ese par).

**2. Op nueva `reset-node` (opcode 23, DL ABI 7).** El reconciler la
emite por cada id del subárbol remapeado **antes** de re-emitir los
bindings del item nuevo. El backend la aplica como «volver el view a
estado neutro sin recrearlo»:

- primero retira **todos** los listeners (press/input/change/select/
  focus/blur/scroll) — así el reset no puede disparar un callback con la
  closure del item anterior;
- luego limpia estado efímero: foco, selección, texto de `EditText`,
  `checked` de Switch, scroll interno, animaciones en curso, y los
  registros internos del renderer (textTransforms, measuredIds,
  lastMeasures, scrollSettle, focusHandlers, inputWatchers).

En el backend web `reset-node` equivale a `removeEventListener` de los
eventos adjuntos + reset de propiedades DOM del nodo.

**3. Lo que no se resetea**: geometría gestionada por la ventana
(`top`/`height` de la fila las re-emite el diff vía `update-style`) y
cualquier key declarada en el item nuevo (se re-escribe después del
reset). `reset-node` no es «vaciar todo el view» — es borrar lo que el
reconciler no va a re-declarar.

## Consecuencias

- `DL_ABI_VERSION` 6 → 7: wire nuevo `u8 opcode=23 · i32 id`. Encoders
  C++ (QuickJS y JSI), decoder binario y JSON de Kotlin, y aplicador web
  actualizados. El aplicador SSR tolera ops desconocidas (default case).
- Filas heterogéneas ya no se reciclan — el pool solo compacta entre
  formas realmente compatibles. Coste: un destroy+create por par
  incompatible; antes el coste era **correctitud**.
- `reset-node` en el rebind es O(nodos de la fila) ops extra por fila
  reciclada — trivial frente al create+inflate que evita.
- El probe del audit queda como test de regresión en unit y parity.

## Alternativas descartadas

- **Excluir del pool las factories no compatibles**: imposible a priori —
  la compatibilidad se sabe solo comparando el render concreto.
- **`update-style` con semántica de borrado por keys ausentes**: rompe el
  contrato merge-por-clave (ADR-0034/0050) y obligaría al backend a
  recordar qué keys aplicó antes — estado duplicado del que ya tiene JS.
- **Reset implícito en `insert-child` de una raíz reciclada**: el backend
  no puede distinguir rebind de insert normal sin una marca — el op
  explícito es esa marca y además cubre nodos internos de la fila.

## Verificación — 2026-09-23

- vitest 417/417 — `test-virtual-list.test.ts`: probe A rojo/press → B
  (rechazo + destroy + create, cero `reset-node`), rebind compatible
  emite `reset-node` por nodo antes del attach, campo ausente en item →
  keys efectivas distintas → no recicla.
- parity 34/34 (qjs + hermes) — `virtual-list.js`: mismos tres escenarios
  ES5; `transport-encode.js`: opcode 23 en el frame (byte-level).
- `bun run typecheck` limpio; `./gradlew assembleDebug` SUCCESSFUL —
  `resetNode()` Kotlin retira listeners antes de limpiar efímeros.
- ABI consistency: TS = Kotlin = C++ `DL_ABI_VERSION = 7`.
