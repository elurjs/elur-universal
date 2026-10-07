# ADR-0148 — Restauración de scroll tras remount (muerte de proceso)

Estado: implementado — 2026-10-07. Sin cambio de Display List ABI
(viaja por `update-props`) ni de `STATE_SNAPSHOT_VERSION` — el campo
`scroll` por entry es aditivo: un snapshot antiguo carece de él (los
scrolleables montan a 0) y un reader antiguo ignora el campo. Mismo
precedente que `spans` (ADR-0147): aditivo no bumpa versión.

## Contexto

`PENDIENTES.md` (deuda): *scroll restoration en listas virtualizadas
tras restore*. El snapshot de NavState (ADR-0075) restaura el back-stack
y el estado declarado por la app tras un force-stop, pero las pantallas
remontan con scroll a 0 — el contrato de "sobrevivir a la muerte de
proceso" queda a medias.

Navegación interna ya estaba cubierta por otras vías: pop = detach
(la vista conserva su scroll), y web-history restaura scroll por
`history.state` en back/forward. La brecha es exclusivamente el
remount post-muerte — el snapshot viaja JSON-opaco por el módulo
`state`, así que la posición debe vivir **dentro** del snapshot.

## Decisión

### Datos

`NavStackSnapshot.stack[i]` gana `scroll?: Record<string, number>` —
id de autoría del scrolleable → `y` en unidades lógicas.

`RouteEntry.scrollPositions` es **el mismo objeto** como mapa vivo y
como mapa de restore: `restoreNavStack` lo siembra con lo guardado,
la pantalla consume sus claves al montar y el tracker sigue
escribiendo la posición real durante su vida.

### Captura (JS-side, sin tráfico extra por diseño)

Solo los scrolleables **con `id` de autoría** (`<scroll-view id="feed">`,
`<list id="inbox">`) se trackean — el nombre es la única clave que
sobrevive a un remount (los ids numéricos se regeneran; precedente
`data-elur-name` de web-history). Un scroller anónimo no restaura.

El reconciler instala un handler interno `__elur_sct:<id>` por
scrolleable nombrado — un solo attach `scroll` por nodo (el host
retiene un handler por par id+evento), que compone tres consumidores:

1. `positions[nodeId] = y` (sink vivo del entry),
2. los feeds `{y,vh}` de listas virtuales descendientes (el auto-wire
   de `__elur_vscroll` se registra en el bucket en vez de duplicar el
   attach),
3. el `events.scroll` de la app, al que se reenvía el mismo envelope
   (el loop genérico de attach salta `scroll` en nodos trackeados).

En listas host-materializadas (ADR-0054) el nodo lista ES el scroller;
en el path JS el scroller real es el `scroll-view` ancestro — la clave
de restore es el `id` del scroller real en cada caso.

### Restore

Al montar el scroller con clave presente, el reconciler emite
`update-props {scrollTop: y}` (prop aditiva en `PROPS_CAPABILITY`):

- **web**: `el.scrollTop = y` con reintentos por rAF (la op puede llegar
  antes del primer layout — `scrollHeight=0` clampea; hasta 10 frames o
  hasta que pegue — contenido genuinamente más corto queda en su tope).
- **android**: `ScrollView.scrollTo` post-layout / `ElurListView`
  resuelve `LinearLayoutManager.scrollToPositionWithOffset(pos, offset)`
  por `rowHeight` (scroll pendiente si aún no midió). Fuera de rango →
  clamp al dataset actual.
- **SSR**: la prop no se serializa (no existe markup equivalente).

Solo `y` — el `scroll-view` del IR es vertical; `x` queda fuera del
contrato.

## Alternativas descartadas

- **Host-side capture/restore** (el renderer guarda y reaplica scroll
  por su cuenta): rompe "backend = aplicador puro" (la decisión la
  toma el reconciler) y exigiría plomar nombres de autoría al host —
  el host no los conoce hoy.
- **Consulta de posiciones al host en `save`**: requiere comando nuevo
  del módulo `state` (ABI) + correlación id↔nombre en JS — más
  superficie de contrato para el mismo resultado.
- **Restaurar también en pop interno**: innecesario — pop es detach y
  la vista conserva su scroll por sí misma.

## Límites declarados

- Scrollers sin `id` de autoría no restauran (no hay clave estable).
- `scrollTop` también es emitible por la app (set puntual); no es un
  binding reactivo — el último write gana.
- Stacks detached de tabs no se serializan (alcance v1 del snapshot,
  ADR-0075) — su scroll tampoco.
