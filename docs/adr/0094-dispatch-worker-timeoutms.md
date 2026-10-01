# ADR-0094 — Dispatch `worker`/`any` y `timeoutMs` en ModuleRegistry

Estado: aceptado — 2026-09-30

## Contexto

`CommandSpec.threading` (`"main" | "worker" | "any"`, §12) y
`CommandSpec.timeoutMs` existían en el DSL y viajaban al codegen, pero
el registry Android despachaba todo en el hilo del caller (main) y sin
presupuesto: un comando pesado (I/O, decodificación, red síncrona)
bloqueaba la UI y no tenía cancelación por timeout. P4 del plan de
módulos quedaba abierto.

## Decisión

`ModuleRegistry` implementa el routing declarado:

- `dispatch()` consulta `module.threading(command)` por comando:
  - `"worker"` → `workerExecutor` (cached pool daemon
    `elur-module-worker`, inyectable en tests).
  - `"main"`/`"any"` → el hilo del caller (main — dispatch llega desde
    `ElurBridge.callCommand` en main). `"any"` es explícitamente "donde
    cayó", no una promesa de off-main.
- `timeoutMs(command) > 0` arma un timeout vía `timeoutScheduler`
  (postDelayed del main handler; null en tests = scheduler manual). Al
  expirar: responde `timeout`, pide `onCancel` cooperativo y la reply
  tardía del módulo se descarta.
- **Reply-once en el host** (`replyFor`): la entrada `inFlight` se
  consume al responder — segunda reply del módulo, o tardía tras
  cancel/timeout, no gasta el bridge (antes viajaba a JS y el runtime
  la ignoraba).
- Los mapas `inFlight`/`subscriptions`/`modules` son concurrentes — las
  replies pueden llegar desde el pool worker.

La cancelación JS-side (`invoke().cancel()`) sigue rechazando
`cancelled` localmente sin esperar al host; `cancelCommand` llega al
registry, que notifica `onCancel` y descarta la reply eventual.

## Consecuencias

- `ElurModule` gana `threading(command)` y `timeoutMs(command)` con
  defaults compatibles (`"main"`, `0`) — módulos existentes no cambian.
- `workerExecutor` se apaga en `clear()`; la app no filtra hilos.
- Rechazo del executor → `unavailable` (cola muerta no se traga el
  comando).
- Tests: routing worker/main, timeout+cancel, reply tardía descartada,
  doble reply descartada — 30+ casos JVM.
- Descartado: un executor por módulo — el pool compartido basta; un
  módulo que necesite orden puede serializar internamente.
- Descartado: despachar `"any"` al worker — `"any"` significa
  "indiferente al hilo", no "off-main"; la elección es del caller.
