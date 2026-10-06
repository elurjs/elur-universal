# ADR-0134 — Servicios de plataforma ambient: `whenModule`, hidratación con negociación, timers, `clock()` y `persisted()`

Estado: implementado — 2026-10-06. Aditivo al contrato del bridge
embebido (`setTimer`/`clearTimer`/`__elur_timer`, `openUrl`) — el host
que no los declare simplemente no expone timers (fallback documentado).
`hydrateUniversal` gana `modules` + `onReady`.

## Contexto

Mareas arrancaba distinto en cada plataforma: `services.web.ts` esperaba
con `setTimeout` a que la hidratación registrara los módulos antes de
tocar kv/location, y `connectStore()` se llamaba dos veces. El contrato
embebido declaraba `setTimeout` *opcional* — en Android no había timers,
así que `clock()` ni siquiera era posible y el reloj se refrescaba dentro
del render del marco.

## Decisión

- **`declareModule(def)` + `whenModule(name)`** (`src/native/module.ts`):
  un paquete declara su módulo por el solo hecho de importarse; el mount
  vigente (o el próximo) lo negocia y `whenModule` resuelve con el
  handle. `resolveModule` devuelve sentinel si aún no hay — la app no
  coordina mounts.
- **`hydrateUniversal` negocia módulos** igual que `mountApp`
  (`negotiateWebModules` compartido) y dispara `onReady` cuando kv,
  location… ya responden — adiós `setTimeout` de arranque.
- **Timers embebidos**: `ElurBridge.setTimer(id, ms)`/`clearTimer(id)`
  en JNI (QuickJS y Hermes) + `JsThread` arma `Handler`/`Looper`; el
  disparo entra como `__elur_timer` por `__elurCallHandlerWithString`.
  El host instala `setTimeout`/`setInterval`/`clearTimeout`/
  `clearInterval` sobre ello: **pausados en `suspended`** (re-armados en
  `resume`, diferidos los que vencieron) y **todos cancelados en
  `close`**. En web delegan a los nativos.
- **`clock(intervalMs)`** (`src/app/clock.ts`): signal readonly con la
  hora actual; **perezoso** — instala el `setInterval` solo mientras
  tiene suscriptores (`_subs` del core) y lo suelta al quedar sin ellos.
  En host sin timers devuelve la hora inicial y no tickea.
- **`persisted(signal, key, accept?)`** (`@elurjs/kv`): espera el kv
  ambient, restaura el JSON guardado si `accept` lo admite y escribe en
  cada cambio del signal — el `effect` que Mareas escribía a mano.

## Alternativas descartadas

- `clock()` con suscripción explícita de los backends: el signal ya sabe
  cuántos suscriptores tiene — observarlo (con `_subs` del core) da
  start/stop gratis sin API nueva.
- Timers por `requestAnimationFrame`: no existe en el host embebido y
  no corre en `suspended`.

## Limitaciones

- `clock()` se apoya en `_subs` — detalle interno de `@elurjs/core/
  signals` (hoy un `Set`); si el core publica un hook de suscripción,
  conviene migrarlo.
- Timer mínimo = un frame del `Handler`; sin garantías de precisión
  (igual que `setTimeout` web).

## Verificación (2026-10-06)

- `tests/unit/test-embedded-timers.test.ts` (5 — armado, disparo, pausa
  en suspended, cancel en close), `test-ambient-modules.test.ts` (5),
  `test-theme-clock.test.ts` (clock), paridad `dx-authoring.js` (clock,
  whenModule, theme en QuickJS/Hermes).
