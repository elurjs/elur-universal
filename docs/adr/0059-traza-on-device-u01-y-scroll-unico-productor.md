# ADR-0059 — Traza on-device U01 y productor único de scroll por nodo

## Estado

Aceptado — 2026-09-23.

## Contexto

U01 pedía la traza on-device del path de lista nativa: un mismo tap
debía recorrer `touch → click → handler → modelo → commit → adapter`,
con `adapter.itemCount` siguiendo al modelo y la última key alcanzable.

La primera corrida instrumentada (log por `splice`/`setItems` en
`ElurListView` + `console.log` en los handlers de feedstress) mostró una
divergencia: el handler corrió (`items=1100 → 1600`) pero el adapter no
recibió **ninguna** op, y el único rastro era `handler error: null`.

Dos bugs distintos estaban detrás.

### Bug 1 — heap de QuickJS capado a 8 MiB

`elurBridge.cpp` fijaba `JS_SetMemoryLimit(g_rt, 8 * 1024 * 1024)` desde
el tracer-bullet inicial (M0.6). Con ~1.5k items × fields signal (un
`watch` por campo), `dedupeKeys`/`map` dentro del effect de `items`
lanzaba `InternalError: out of memory` a mitad de la propagación:

- El diff abortaba → `curKeys` quedaba por detrás del adapter →
  divergencia modelo↔adapter permanente (primer tap: 499/500 splices;
  segundo: 0/500).
- Bajo presión extrema QuickJS no puede ni alocar el objeto Error → la
  excepción reportada era literalmente `null` — el `handler error: null`
  era OOM, no un `throw null` del código.
- La misma presión era la raíz del `handler error: null` + lista en
  blanco bajo scroll sostenido en el path JS (rematerialización
  continua + feeds): el "vis stale" reproducido en emulador y físico.

### Bug 2 — scroll reportado por listener del árbol (doble productor)

`ElurScrollView` cableaba su reporte a
`viewTreeObserver.addOnScrollChangedListener` — que dispara por el
scroll de **cualquier** vista del árbol. Con una lista nativa dentro,
cada `onScrolled` del RecyclerView provocaba un `reportScroll()` del
scroll-view padre con `scrollY=0` propio → escribía `y=0` sobre el feed
real (`__elur_vscroll:<id>`) → `vis` congelado en `0-23` mientras la
vista viajaba — el "dos productores" de U08 medido en vivo.

## Decisión

1. **`JS_SetMemoryLimit` → 64 MiB.** El techo existe para detectar fugas
   desbocadas; 8 MiB era un valor PoC insuficiente para apps reales.
   Hermes no declara cap equivalente (su GC maneja presión).
2. **Un solo productor de scroll por nodo (U08).** El reporte del
   scroll-view se mueve a `ElurScrollView.onScrollChanged` (override de
   View — solo scroll propio), y `reportScroll` se suprime por completo
   cuando el hijo aloja una lista nativa (`NATIVE_LIST_CHILD`): su
   scroll propio es 0 estructural y reportarlo contamina el feed. La
   `ElurListView` queda como único productor vía `onScrollReport`.
3. **Diagnóstico de excepciones más rico**: `log_js_exception` vuelca
   `.stack` cuando la excepción es objeto — un OOM/quiebre en el bridge
   queda localizable sin instrumentación extra.
4. **Drenaje de excepciones armadas en `flushOps`/`jsonStringify`**:
   una lectura JS fallida dentro del encoder (p.ej. `JS_ToCString` bajo
   OOM, `JSON.stringify` sobre un valor no serializable) dejaba la
   excepción pendiente y contaminaba el siguiente `JS_Call` con un error
   ajeno — ahora se consume y reporta donde ocurre.

## Verificación on-device (emulator-5554, quickjs-ng, ir=9 dlAbi=7)

- `+500` ×2: `[feed] +500 tap items=600 → 1100` y `→ 1600`; adapter
  `itemCount` llegó a 1600 — 1000 splices aplicados, cero errores.
- Scroll sostenido al fondo: `vis 577-600` — última key alcanzable, filas
  renderizadas.
- `LIVE` off: `upd` congelado; `LIVE` on: `upd` crece y los likes de
  filas visibles cambian en pantalla.
- `BURST`: `upd 1107 → 1407` — exactamente +300, `items` sin cambiar
  (muta los primeros 300 items, no añade filas).

## Consecuencias

- La divergencia modelo↔adapter por aborto a mitad de effect queda
  mitigada (heap suficiente) pero no eliminada estructuralmente: un
  throw dentro del effect de `items` sigue dejando `curKeys` atrás del
  adapter. La resincronización transaccional del diff pertenece a
  U05/U09 (snapshot vs patch + admisión de commit).
- El contrato "un productor de scroll por nodo" se cumple para el caso
  lista-nativa-dentro-de-scroll-view; el envelope con generación/nodo
  completo sigue abierto en U08.
- `ElurScrollView.onOwnScroll` es la superficie correcta para cualquier
  futuro reporte — prohibido `viewTreeObserver` para scroll.
