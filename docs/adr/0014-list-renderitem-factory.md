# ADR-0014 — `list.renderItem` admite factory por item

**Estado**: Resuelto (v4.1, IR_VERSION 2)

## Contexto

`list.renderItem` era un `IRNode` template estático: el reconciler lo
renderizaba por item haciendo merge de `itemSignals` (campos del item como
signals por nombre). Limitación: los `attach-event` del template referencian
handlers COMPARTIDOS por nombre — un `@press` de fila no podía saber qué item
pulsó sin extender el payload de eventos (contrato nativo).

## Decisión

`renderItem: IRNode | ListItemFactory` — la factory `(item) => UIResult` se
invoca por item en `renderListItem`:

- Cada fila produce su propio `ui`` → sus `signals` se mergean al scope del
  reconciler y sus `handlers` al registry compartido (nombres `hN`/`sN`
  globales — sin colisiones entre filas ni pantallas).
- El handler de la fila cierra sobre el item REAL:
  `@press=${() => router.push("/task/" + item.id)}`.
- Los campos del item interpolados son signals reales → updates por campo
  fluyen sin pasar por el diff.

`repeat({ items, key, render })` en `ui.ts` materializa el nodo `list` y
registra `items`/`keyFn` en el `UIResult` vía metadata `__repeat` al
interpolarse como hijo.

## Alternativas descartadas

- **Payload con nodeId** (`callHandlerWithString(h, viewId)` + mapa
  id→item): requería cambiar el contrato de eventos nativo y exponer ids
  internos a la app.
- **Proxy `item.field` con hint de nombre**: complicaba ui`` (bindings por
  nombre de campo) sin resolver los handlers por item.
- **Re-render por item sin diff**: perdía la virtualización/keyed diff.

## Compatibilidad

`IRNode` template sigue soportado (itemSignals merge). Bump `IR_VERSION` 1→2.
