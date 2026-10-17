# ADR-0191 — Reporte de errores en producción (canal estructurado)

Fecha: 2026-10-16 · Estado: aceptado

## Contexto

El diagnóstico de campo era logcat/stderr solamente: strings de
`console.error`/`LOGE` que un operador solo ve si está mirando el
dispositivo. Los eventos de producción que el propio runtime ya
detectaba — overflow del carril saliente (`overflowFailed` → sesión
`closing`), close con contadores sucios, rechazos de promise sin
handler, fallo de init del engine — no llegaban a ningún registro
exportable. Y dos clases de fallo no eran observables en absoluto:

- **JS detenido**: un bucle del firmante o un deadlock en el hilo JS
  no produce ANR del hilo main (la app se ve viva; Android no reporta
  nada).
- **Crash/ANR del proceso**: el proceso muere sin llegar a ningún
  dump — el canal in-process nunca lo vería.

## Decisión

### Canal `ElurBridge.reportError(kind, json)`

Método opcional del bridge (cap `reportError` en `versions().caps`).
El backend nativo lo invoca en las transiciones anómalas que ya
detecta — vocabulario cerrado, payloads JSON con contadores/ids
solamente (nunca payloads de app → sin PII):

- `session-overflow` — `emit` supera `HARD_PENDING` → `closing`.
- `session-close` — `close()` con `overflowFailed`/`droppedAfterClose`/
  `hostProtocolErrors` ≠ 0 (un close limpio no reporta).
- `unhandled-rejection` — promise rechazada sin handler (QuickJS:
  `JS_SetHostPromiseRejectionTracker`; Hermes:
  `HermesInternal.enablePromiseRejectionTracker` — el setTimeout
  interno del tracker resuelve tardío, cuando el backend ya instaló
  timers).
- `engine-init` — eval/init falló (`onEngineFailed`).
- `js-stall` — watchdog del hilo JS (Android).
- `prev-exit` — causa de muerte del proceso previo (Android API 30+).

`reportErr` en el backend es best-effort (bridge sin el método o que
lanza → silencio — el reporting nunca rompe la sesión). El bridge
declara la cap como función — hosts legacy sin ella no crashen.

### Sink: `ElurMetrics` (Android)

Ring acotado `errors` (32 entradas — un burst de rechazos no desplaza
el resto del estado) + `errorsTotal`. Cada entrada: timestamp, `kind`,
`detail`. Exporta en `dump()`/`dumpLogLines()` — sale por logcat en la
frontera de lifecycle (`onPause`), junto al resto del snapshot de
métricas. Además cada `recordError` publica una línea
`[metrics-host] error kind=…` al instante — el canal es visible sin
esperar al dump.

### Watchdog `js-stall` (JsThread)

Un latido (`handler.post` cada 2 s — sin `trackEnqueue`, la
instrumentación no cuenta en queueDepth) actualiza `lastBeat` al
ejecutarse; un watchdog en `HandlerThread` propio la vigila. Silencio
> 6 s con cola activa → `recordError("js-stall")` **una vez por
episodio**; el siguiente latido exitoso rearma.

### `prev-exit` (ApplicationExitInfo)

`getHistoricalProcessExitReasons` en `onCreate` **después** de
`init()` (síncrono — `beginSession` ya limpió el ring): los últimos 4
exits se reportan con `reason` (crash/crash-native/anr/signaled/
lowmem-kill/other) + timestamp + importance + pss/rss. Es la única vía
para crashes nativos y ANRs — ningún handler in-process puede
reportar la propia muerte.

### Fases de cold start (`[boot]`)

Atribución de las fases del arranque en logcat
(`adb logcat -s ElurBridge | grep '\[boot\]'`) — el ~960 ms medido en
charoite no se podía descomponer sin stamps. t0 es
`Process.getStartElapsedRealtime()` (arranque del proceso reportado
por AMS — cubre dex/AOT, Application y ContentProviders, no solo
`onCreate`). Stamps: `onCreate` → `views` (setContentView + viewport
inicial) → `assets` (lectura del bundle signals+app) → `manifest`
(verificación sha256/dlAbi) → `init-posted` (encolado al JsThread) →
`engine-ready` (eval completo, callback del bridge) → `first-frame`
(primer traversal — la ventana visible, típicamente shell vacío) →
`first-content` (primer traversal tras `applyOps` con ops — TTFD de la
app real). La brecha `first-frame → first-content` es el costo
engine→píxel; `onCreate → init-posted` es todo el costo host antes del
motor. Para traza más fina (scheduling, I/O, binder) la receta queda en
PENDIENTES §8 (Perfetto + Baseline Profile — `ProfileVerifier` ya
reporta el estado de compilación en dev).

### Linux

Mismo `reportError(kind, json)` del bridge; el sink es `stderr`
etiquetado `[elur-error] kind json` (journal/terminal lo capturan — el
host GTK no tiene `ElurMetrics`; no se fabrica uno). Además el runtime
instala `JS_SetHostPromiseRejectionTracker` — antes del cambio Linux
no tenía tracker y un rechazo sin handler era silencioso ahí.

## Alternativas descartadas

- **Integrar un SDK de telemetría** (Crashlytics/Sentry): fuera del
  alcance del framework — el host es un consumidor; el canal
  estructurado es el contrato que un consumidor engancha a SU backend
  (un `onReport`/lector del dump → cualquier sink). El framework no
  debe exigir ni asumir un proveedor.
- **Uncaught exception handler de Kotlin/Java**: `REASON_CRASH` de
  ApplicationExitInfo ya lo cubre — reportar además in-process
  duplicaría.
- **ANR explícito por BroadcastReceiver**: el sistema ya clasifica
  ANRs en los exit reasons; el único ANR no cubierto era el del hilo
  JS — eso es `js-stall`, no un ANR del SO.

## Consecuencias

Sin cambio de contrato: `reportError` es método **opcional** del
bridge (`NativeBridge.reportError?`) — `NATIVE_ABI_VERSION` no sube.
`HostCapabilities` gana `reportError` en `versions().caps` — campo
adicional, no de ruptura. Los kind del vocabulario quedan documentados
en `ElurMetrics.ErrorRec` y en `NativeBridge`.

Verificación: backend + bridges compilan (qjs/hermes, ambos ABIs);
typecheck limpio; tests del backend nativo verdes. La evidencia
on-device (stall real, prev-exit tras kill) queda como carril manual —
la simulación fiable de un stall requiere un bundle defectuoso a
propósito (documentado en PENDIENTES).
