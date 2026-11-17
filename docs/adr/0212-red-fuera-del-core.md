# ADR-0212 — Red/offline fuera del core (corrección de límites)

Fecha: 2026-11-14 · Estado: aceptado

## Contexto

En un primer corte se añadió `isOnline`/`connectionType` +
`setNetwork` a `src/runtime/environment.ts`, con el canal
`__elur_network` y cableado en web/Android/Linux.

La revisión de arquitectura lo rechazó:

- **Duplica el dominio de `@elurjs/query`**, que ya tiene detección de
  conectividad (`offline.isOnline`, `replayOnReconnect`) para su cola
  de comandos.
- Mezcla **estado de data-layer** (red/offline) con el entorno de UI
  (`viewport`, `windowInsets`, `reducedMotion`) que consume el
  reconciliador.
- Expone un setter público (`setNetwork`) que parece un patrón de
  estado tipo React, aunque internamente sea una reducción de signal.
  El core solo debe tener setters de entorno que los hosts necesitan
  para medir/pintar.

## Decisión

1. **No hay estado de red en el core.** Se elimina
   `ConnectionType`/`isOnline`/`connectionType`/`setNetwork`, el canal
   `__elur_network`, el permiso Android y el wiring de los tres hosts.
2. **La red/offline pertenece a un paquete**, no a `environment`:
   - `@elurjs/query` para caché/retry/cola offline y su detección de
     conectividad;
   - o un futuro `@elurjs/network` (`isOnline`/`connectionType`) si se
     necesita un estado de red general y compartido.
3. **Regla de capa:** `src/runtime/environment.ts` solo aloja estado
   de sistema que afecta a layout/render (viewport, insets, reduced
   motion, appState). Estado de datos, red, caché o dominio vive en
   paquetes.
4. `loadData` nativo (ADR-0209) **no es query**: es el transporte de
   datos de página, espejo de `defaultWebLoadData`. No añade caché,
   dedupe ni retry; eso sigue siendo de `@elurjs/query`.

## Alternativas descartadas

- **Mantener red en core** — el core prometía una API que no le
  corresponde y que query ya resuelve en su dominio.
- **Renombrar `setNetwork` a un evento interno** — seguía siendo
  estado de red en la capa equivocada.
- **Meter `@elurjs/query` en el bundle core para reutilizar su
  detección** — dependencia invertida; query es paquete separado.

## Consecuencias

- El core vuelve a tener solo entorno UI; no se añade deuda de red.
- Las apps que necesiten red usan query (offline) o un paquete de red
  separado.
- La prueba de red del host Linux y los tests de `setNetwork` se
  retiran con el código.
- No cambia la matriz de capacidades ni el wire (nunca fue prop/evento
  IR).

## Verificación

- `bun run typecheck`, suite unitaria, paridad 114/114, TCK Linux y
  gates doc tras el revert.
- `git`/diff conceptual: sin `__elur_network` en `hostAbi.ts`, sin
  permiso `ACCESS_NETWORK_STATE`, sin callbacks de red en
  `ElurRenderer`/`main.cpp`.
