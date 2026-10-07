# ADR-0149 — Gestión de foco: memoria por entry, restore y foco de accesibilidad

Estado: implementado — 2026-10-07. Sin cambio de Display List ABI ni de
`SEMANTICS_VERSION` — `focused`/`focusable` ya viajaban por
`update-semantics` (ADR-0117); lo nuevo es **gestión** (memoria +
restore), no vocabulario. `focus` en `NavStackSnapshot` es aditivo
(mismo precedente que `scroll`, ADR-0148): readers antiguos lo ignoran.

## Contexto

`PENDIENTES.md` (deuda §22.3): *a11y — vocabulario completo de focus
management*. Existían las piezas sueltas: `focused`/`focusable` en la
semántica (SEMANTICS v2) y eventos `focus`/`blur` exact/exact, pero
ninguna gestión:

- Pop-back (push A → push B → pop B): la vista de A se conserva por
  detach/attach (ADR-0075) pero **pierde el foco** — TalkBack teclado
  quedan en la raíz en vez del elemento donde el usuario estaba.
- Muerte de proceso: el remount restaura la pila y el scroll
  (ADR-0148) pero no el foco.
- En Android, `focused:true` solo llamaba `requestFocus()` — mueve el
  foco de entrada, **no** el foco de accesibilidad: TalkBack no
  anunciaba el elemento enfocado programáticamente.

## Decisión

### Datos

`NavStackSnapshot.stack[i]` gana `focus?: string` — id de autoría del
último nodo enfocado de la pantalla.

`RouteEntry.focusSlot?: { nodeId?: string }` es **el mismo objeto**
como caja viva y mapa de restore (precedente idéntico a
`scrollPositions`): el reconciler la recibe por `focusState` — la lee
al crear nodos (restore) y la escribe en cada `focus` real del usuario.
`snapshotNavStack` la serializa en `focus` solo si `nodeId` existe;
`restoreNavStack` la resiembra en el top tras push.

### Tracker de foco (reconciler)

Nodos con `id` de autoría que pueden recibir foco — tipos interactivos
(`button`, `text-input`, `switch`, `slider`), `focusable`/`focused`
declarado, o handlers `focus`/`blur` de la app — llevan un handler
interno `__elur_foc:<id>` por el evento `focus`. El host retiene un
solo handler por (id, "focus") — slot `first` del par focus/blur de
Android — así que el tracker **posee** el attach y reenvía el envelope
al handler de la app (`blur` sigue viajando por su propio attach — los
slots son independientes). Cada `focus` real escribe
`focusState.nodeId` (clave que sobrevive al remount) y `focusedNum`
(id numérico, solo sesión).

El predicado deliberadamente excluye nodos sin `id` (no son
direccionables tras remount — la clave sería imposible) y no
enfocables (no disparan `focus` — el attach sería costo muerto).

### Restore

- **Remount** (post-muerte o re-render de la entry): al crear el nodo
  cuyo `id` coincide con `focusState.nodeId` se emite
  `update-semantics {focused: true}` y la clave se consume —
  recreaciones posteriores no re-enfocan hasta el próximo `focus` real.
- **Pop-back**: `attach(inst)` del ScreenHost llama
  `reconciler.restoreFocus()`, que re-emite `focused:true` sobre
  `focusedNum` (no-op si nunca hubo foco). La vista conservada pierde
  el foco al desmontarse — el re-enfoque restaura el contexto de
  TalkBack/teclado donde el usuario lo dejó.

### Foco de accesibilidad (Android)

El caso `focused` de `applySemanticsOnView` envía además
`TYPE_VIEW_ACCESSIBILITY_FOCUSED` tras `requestFocus()` — el foco de
entrada no mueve el foco de TalkBack; el evento sí. Web ya era
correcto: `el.focus()` mueve ambos (los lectores siguen el foco DOM).

## Alternativas descartadas

- **Key por id numérico**: no sobrevive al remount (los ids se
  reasignan) — el id de autoría es la única clave estable.
- **Track todos los nodos**: listener spam sin valor — los no
  enfocables nunca disparan `focus`.
- **Bump de SEMANTICS_VERSION**: el vocabulario no cambia — la gestión
  usa las claves existentes.
- **Focus order explícito** (`focusNext`/tabIndex numérico): ambas
  plataformas ya ordenan por orden de layout/DOM; un vocabulario propio
  sería divergencia sin consumidor — queda diferido.
- **Focus trap en modales**: sin `sheet`/modal nativo aún — diferido
  junto a ese workstream.

## Consecuencias

- Back/forward del navegador (web-history) no toca `focus` — el
  navegador ya restaura el foco con el documento.
- Una pantalla sin foco previo remonta igual que antes (no-op limpio).
- `focused:false` declarado limpia el foco — comportamiento intacto.
