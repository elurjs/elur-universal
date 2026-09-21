# ADR-0048 — Sesión embebida con estados (EmbeddedHost)

## Estado

Aceptado — 2026-09-21.

## Contexto

La auditoría (§11, V13) pidió una sesión nativa formal:
`init/ready/active/suspended/closing/closed`, cierre confirmado en su
hilo y tokens en todo trabajo async. El lado Kotlin ya tenía generación
+ `quit(onClosed)` en JsThread, pero el **lado JS** no tenía ninguna
noción de sesión:

- `createEmbeddedHost` no exponía `close()`: los globals `__elur_*`
  quedaban registrados y el worklet runner instalado tras la muerte del
  runtime — una segunda sesión sobre el mismo `globalThis` heredaba
  handlers y frame callbacks del muerto.
- `emit`/`dispatchEvent` tras el destroy seguían tocando el bridge y
  re-encendían el scheduling — trabajo tardío invisible.
- App en background seguía consumiendo frames (Choreographer por cada
  op emitida).

## Decisión

### 1. Máquina de estados en `EmbeddedHost`

```ts
type SessionState = "init" | "active" | "suspended" | "closing" | "closed";
```

- `init → active` al final de la construcción (globals + runner ya
  registrados).
- `suspend()`/`resume()` — `suspended` pausa el frame source: `emit`
  sigue acumulando pero no programa `requestFrame` ni microtask; el
  overflow (`MAX_PENDING`) sigue flusheando (nunca se pierde una op) y
  `resume()` vacía lo acumulado en un flush.
- `close()` — idempotente: `closing` → drop de `pending`/`frameCbs`,
  `setWorkletRunner(undefined)`, `delete` de los tres globals →
  `closed`. `emit`/`dispatchEvent` posteriores son no-op contados en
  `metrics.droppedAfterClose`.

### 2. Handlers reservados de ciclo de vida

`dispatchEvent` intercepta `__elur_suspend` / `__elur_resume` /
`__elur_close` — el host nativo los invoca desde el ciclo de vida de la
Activity (`onPause`/`onResume`/`onDestroy`), por el mismo carril que un
evento de app: nada de APIs paralelas.

### 3. Cableado Android

`MainActivity.onPause/onResume` postean suspend/resume; `onDestroy`
postea `__elur_close` **antes** de `bridge.destroy()` — FIFO en el
JsThread: la sesión JS se cierra formalmente mientras el runtime aún
está sano, y `nativeDestroy` corre después.

## Piezas V13 complementarias (mismo hallazgo)

- `onNewIntent` recrea la Activity también cuando cambia el `engine`
  (`am start -e engine hermes` sobre sesión quickjs ya no se traga el
  extra).
- `getYogaCount()` eliminado: devolvía `views.size` — una mentira
  (el registro real es `g_nodes` del hilo JS; leerlo desde main sería
  data race). La métrica honesta sería un post generation-guarded —
  se añade cuando haya consumidor.
- `adjustResize` en el manifest: el IME encoge el contenedor → el
  layout listener reporta el viewport reducido → Yoga recoloca el
  contenido sobre el teclado. Sin el flag el sistema hace pan y el
  árbol nunca se entera.
- `deleteNode` purga `measuredIds` además de listeners/watchers/maps.

## Consecuencias

- Una sesión cerrada es observable (`state()`/`droppedAfterClose`) —
  el trabajo tardío deja rastro en métricas, no corrupción silenciosa.
- El background deja de quemar frames sin perder estado.
- La matriz de dispositivo (rotación/fontScale/IME/process death)
  sigue pendiente de validación real — el contrato existe y es
  comprobable; la evidencia llega con la app vertical (R7.5).

## Referencias

- Auditoría §11, hallazgo V13.
- `src/backends/android/index.ts` — SessionState, close/suspend/resume,
  `__elur_suspend|resume|close`.
- `targets/android/.../MainActivity.kt` — onPause/onResume/onDestroy,
  onNewIntent por engine.
- `targets/android/.../JsThread.kt` — generation tokens + quit
  confirmado (mitad nativa del contrato).
- `targets/android/app/src/main/AndroidManifest.xml` — adjustResize.
- `tests/unit/test-embedded-host.test.ts` — describe V13 (4 tests).
