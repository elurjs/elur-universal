# ADR-0200 — Overlays, back interceptors y foco/inert

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

Una app real necesita modal, bottom sheet y toast que:
- se pinten por encima de la pantalla y sobrevivan a `router.push/pop`;
- intercepten el back del sistema/Escape antes del router;
- oculten el fondo al lector de pantalla (`inert`/`accessible:false`);
- devuelvan el foco al disparador al cerrar;
- no bloqueen la UI cuando son toasts.

No existía una capa de overlays; un `<column position="absolute">` dentro
de la pantalla queda recortado por `overflow`, muere en el detach y deja
el back al router.

## Decisión

### Hosts persistentes en el shell

`ScreenHost` crea dos nodos hermanos de las pantallas, siempre encima:

- `overlay-host` — full-screen, `zIndex:1000`, `display:none` hasta el
  primer modal/bottom sheet. Contiene backdrop + contenido.
- `toast-host` — anclado abajo (`left/right:16`, `bottom:24`),
  `zIndex:1001`, `display:none` sin toasts. No es full-screen: no
  bloquea el resto de la UI.

Los hosts son parte del shell persistente (idMap compartido), no de una
entry; por eso sobreviven a navegación/detach.

### `src/overlays` (DOM-free)

- `createModal(render, opts)` y `createBottomSheet(render, opts)`
  devuelven `{ isOpen, open(), close() }`; `render` recibe `close`.
- `createToast(message, opts)` monta en `toast-host`, `live:"polite"` y
  se autodestruye (`duration` default 3000 ms; 0 = manual).
- Cada overlay monta un reconciler propio con `idPrefix` único y mergea
  sus handlers en el registry del ScreenHost; al cerrar los retira.
- `setOverlayHost`/`clearOverlayHost` conectan el módulo con el
  ScreenHost vigente; sin host, abrir lanza error explícito.

### Back y foco

- `ScreenHost.handleBack()` recorre una pila LIFO de interceptores; el
  primero que devuelve `true` consume el back. `__elur_back` (Android/
  Linux) y `Escape` (web) lo consultan antes de `router.back()`.
- Un modal no dismissible consume el back pero no cierra.
- Al abrir el primer modal: `update-semantics {accessible:false}` sobre
  la pantalla top (inert). Al cerrar el último: `{accessible:null}` y
  `restoreFocus()` del reconciler de la pantalla.
- `pushBackInterceptor(fn)` queda público para guards de la app.

### Límites declarados

- Bottom sheet sin drag nativo en esta fase; el contrato de
  apertura/cierre/back es el mismo que el modal.
- El foco trap se apoya en `accessible:false` del fondo; el orden de
  tabulación dentro del modal lo resuelve el host (web/Android/Linux).
- No hay portal a ventana nativa: el overlay vive en el shell del host.

## Alternativas descartadas

- **Nodo overlay dentro de la pantalla** — recorte, detach y back al
  router; ya descrito.
- **Opcode nuevo `create-modal`** — viola ADR-0145; el overlay se
  compone con nodos existentes.
- **Un framework de overlays por host** — duplicaría semántica; el
  contrato es DOM-free y los backends solo aplican ops.

## Consecuencias

- `src/index.ts` exporta `createModal`, `createBottomSheet`,
  `createToast`, `setOverlayHost`, `overlayHostAvailable`.
- `ScreenHost` expone `handleBack`/`pushBackInterceptor`.
- El shell gana dos nodos fijos (overlay/toast) en todos los targets;
  sin overlays quedan `display:none`.

## Verificación

- `tests/unit/test-overlays.test.ts` — modal (inert/back/restore),
  no-dismissible, bottom sheet y toast (host propio, auto-dismiss).
- `bun run typecheck`; paridad/TCK sin cambios de wire.
