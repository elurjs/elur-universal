# ADR-0189: Worklets web en `Worker` dedicado + pinning de egreso

Fecha: 2026-10-15 · Estado: aceptado

## Contexto

Tras ADR-0188 quedaban dos límites declarados abiertos en el modelo de
seguridad SDUI/worklets:

1. **Cuota CPU de worklets en web.** `getWorkletRunner()` instalaba por
   defecto el `MainThreadRunner` en cuanto veía `requestAnimationFrame`:
   el `src` del wire corría en el hilo principal del navegador sin tope
   de CPU — la única frontera era grant+form-check. Un bucle infinito en
   un worklet congelaba la página entera.
2. **TOCTOU de DNS en el egreso.** `ElurHttpModule.checkEgress`
   resolvía el host y validaba todas las IPs de la respuesta… pero
   `openConnection()` volvía a resolver por su cuenta. Una respuesta DNS
   alternante (rebinding) podía validar `A1` y conectar a `A2`. ADR-0188
   lo declaró como residual porque `HttpURLConnection` no expone
   pinning de socket — sí lo expone vía URL literal + SNI/Host, que es
   lo que implementa este ADR.

En el aterrizaje aparecieron además **dos agujeros de inyección que la
revisión no había catalogado** (§Hallazgos): `import()` dinámico en el
realm principal y nombres de captura no-identificador llegando a la
lista de parámetros del `new Function`/`__uiwkCompile` en las tres
fronteras.

## Decisión

### §1. `WorkerRunner` web con cuota CPU dura

`src/backends/web/workerRunner.ts` — `WorkletRunner` para web que
ejecuta los worklets **elegibles** en un `Worker` dedicado:

- **Modelo** (espejo estructural del `UIThreadRunner` nativo): el `src`
  se re-evalúa dentro del Worker contra proxies `.value` por captura;
  el hilo principal computa el timing eased por frame y postea un
  `tick {id,p}`; los writes vuelven en un batch `{name: v}` que se
  aplica a las signals reales. Coste declarado: +1 frame de latencia
  respecto al MainThreadRunner.
- **Cuota = watchdog + `terminate()`.** En web no existe interrupt
  handler: la unidad de aislamiento es el Worker entero. Un batch de
  tick sin respuesta en `budgetMs` (default 48 — ~3 frames; una fn
  legítima corre en µs) declara el worker colgado → `terminate()` →
  `finished` rechaza `"worklet aborted (cpu quota)"` en todo lo
  pendiente. Mismo patrón *uncatchable* que el interrupt de QuickJS:
  no hay finally que corra. El kill **no es sticky**: el siguiente
  `animate()` re-crea el worker limpio (una animación nueva no hereda
  la culpa de la muerta) y las respuestas de generaciones anteriores
  se descartan por `epoch`.
- **Prelude con lockdown** (`WORKLET_WORKER_SRC`, exportado): espejo
  del prelude nativo — proxies por captura, compilación con
  `SHADOWED_GLOBALS` como parámetros vedados + wrapper `"use strict"`
  (`this` = undefined), `.call(undefined,…)` en la invocación, ctores
  `Function`/`Generator`/`Async`/`AsyncGenerator` envenenados vía
  `defineProperty`, globals con poder borrados del objeto global,
  intrínsecos congelados. `Function` se conserva en el
  global del worker: es la única vía de compilación en web (en el
  contexto UI nativo la compilación es `JS_Eval`). `onmessage` queda
  como entry point instalado **antes** del lockdown (con el global
  congelado la asignación fallaría).
- **Elegibilidad** (fail-closed, declarada): `isWorkletSrcLiteral(src)`
  + `!hasDynamicImport(src)` + `import()` ausente + todos los locales
  de `signals` identificadores válidos + `validateWorkletSrc` sin
  missing. Worklets con capturas por closure (`__mainCaptures`) **no
  cruzan** — su semántica requiere el closure vivo; caen al
  `MainThreadRunner` interno, igual que `spring`/`schedule`/`sequence`
  (código del framework, no del wire). Si el `src` no compila en el
  worker (`reg ok:false`) la animación migra al fallback con su
  `AnimationHandle` cancelable — nunca queda zombi.
- **Sin Worker disponible** (CSP `worker-src`, entorno sin Workers):
  un `console.warn` único por montaje y fallback al hilo principal —
  declarado, nunca silencioso ni reintento por worklet.
- **Instalación**: `installWorkerRunner()` en los dos composition
  roots web — `mountWebApp` (`app/web.ts`) y `hydrateUniversal`
  (`backends/web/hydrate.ts`). En SSR no hace nada (sin rAF). El
  default lazy `MainThreadRunner` de `getWorkletRunner()` deja de ser
  la ruta de los composition roots oficiales.

### §2. `import()` dinámico vedado en toda frontera de compilación

El sombreado de parámetros no alcanza `import()` — es **sintaxis**, no
un nombre. Un worklet con `import("url")` en el realm principal
descargaba y ejecutaba un módulo con los globals **reales** (sin
sombras), y en el worker abría un canal de carga/egreso que ni la
cuota ni el lockdown cubren. `hasDynamicImport(src)`
(`animations/workletForm.ts`, regex conservadora — falso rechazo
posible dentro de un string, fail-closed como todo el escáner) se
aplica en las **tres** fronteras: `evalWorkletFn` (realm principal,
`materializeWorklets` además diagnostica `sdui.worklet.src`),
`__uiwkCompileFn` implícito vía el form-check (el contexto nativo
rechaza lo no-literal; `import(` dentro del cuerpo sí pasaba → ahora
el check explícito vive en TS y en el prelude del worker; el prelude
nativo lo recibe vía el spec ya validado + su propio form-check),
y `compile` del prelude del Worker (re-check local, defensa en
profundidad). Residual declarado: en navegadores `import()` sigue
siendo la única construcción sintáctica con efecto externo; CSP
`script-src`/`worker-src` es la recomendación para cierre de egreso
total.

### §3. Nombre de captura = identificador, en las tres fronteras

Los locales de `capture`/`signals` viajan **como parámetros** del
factory (`new Function(...SHADOW, ...names, body)` en el realm
principal; idéntico wrapper en el contexto UI nativo y en el Worker):
un local no-identificador — `{"a);evil(//": "sig"}` — inyectaba
sintaxis arbitraria en la lista de parámetros. `isIdentName`
(`workletForm.ts`) se aplica en `materializeWorklets` (diagnóstico
`sdui.worklet.signal`), en la elegibilidad del `WorkerRunner`
(`declared.every(isIdentName)`) y en `compile` del prelude
(`IDENT.test` → `null` → fallback). En el contexto nativo,
`__uiwkCompileFn` ganó el mismo check (`__uiwkIdent`). Era un agujero
preexistente en las tres fronteras — el wire podía escribirlo sin
pasar por el scanner de captures.

### §4. `workletForm.ts` — la frontera formalizada como módulo

`isWorkletSrcLiteral`, `SHADOWED_GLOBALS`, `hasDynamicImport` y
`isIdentName` viven en `src/animations/workletForm.ts` — son el
contrato de **cualquier** frontera que re-evalúe `src` fuera del
closure vivo (realm principal, contexto UI nativo, Worker web), no un
detalle de SDUI. `sdui/worklets.ts` los consume y re-exporta por
compatibilidad. `SHADOWED_GLOBALS` ganó `__elurInterruptRecovery` (un
worklet podía invocarlo para expulsar animaciones ajenas) y, tras la
auditoría de superficie del Worker, las vías de egreso/comms
alternativas de `fetch` — `navigator.sendBeacon`, `WebTransport`,
`BroadcastChannel`/`MessageChannel`, almacenamiento (`indexedDB`,
`localStorage`, `sessionStorage`, `caches`), `WebAssembly` (vía de
construcción de código fuera de los ctores envenenados) y la
superficie DOM del realm principal (`document`/`location`/`history`,
`Image`/`Audio` — `new Image().src` fetcheada sin `fetch`, `open()`,
observers y `addEventListener` — vigilancia ambiental,
`requestAnimationFrame`/`requestIdleCallback` — scheduling fuera del
driver). El SHADOW del prelude nativo quedó espejo (los nombres no
existen en ese realm, pero el vedado es por contrato, no por
casualidad).

### §5. Pinning de DNS por salto en el egreso Android

`ElurHttpModule.kt`: `checkEgress` → **`pinHop`** — una sola
resolución `InetAddress.getAllByName` por salto; se valida **todas**
las IPs de la respuesta (sin `allow`) y la conexión se fija a la
primera IP de **esa** respuesta (`URL("proto://<ip>/<path>")`). El
socket ya no consulta DNS: la ventana TOCTOU chequeo→connect queda
cerrada. Para preservar la semántica del hostname original:

- `Host: authority` se fuerza tras los headers del llamador (vhost
  HTTP correcto);
- HTTPS instala una `SSLSocketFactory` que re-inyecta
  `SNIHostName(host)` en el `sslParameters` del socket que crea el
  stack (Conscrypt no emitiría SNI contra una IP literal — los vhosts
  TLS servirían el certificado equivocado);
- `HostnameVerifier` delega al default verificando el **hostname
  original** contra el `session` real (el cert CN/SAN sigue siendo el
  del host, no el de la IP).
- `SNIHostName` rechaza literales IP → en hosts-IP no hay SNI que
  preservar (skip).
- Bajo `allow` la resolución también se pinea (consistencia uniforme;
  el chequeo de rangos sigue exento porque la declaración explícita
  puede ser privada a propósito). `finalUrl` reporta la URL con el
  hostname, nunca la IP pineada.

Coste declarado: se pierde el fallback multi-IP del stack (antes el
conector probaba la siguiente IP si la primera moría); una IP pineada
caída da `err "network"`. Determinismo de seguridad > resiliencia de
ruta en la frontera firmada.

## Hallazgos del aterrizaje

1. **`import()` era un canal implícito** — ninguna de las tres
   fronteras lo cubría; el sombreado de globals es por nombre y
   `import` es keyword. Se cierra por escáner dedicado en todas.
2. **Los locales de captura eran superficie de inyección** — iban al
   param-list del wrapper compilado en las tres fronteras sin validar
   que fueran identificadores. `{"a);evil(//": "sig"}` compilaba
   sintaxis arbitraria. Cerrado en las tres.
3. **`onmessage` debe instalarse antes del lockdown** — con
   `Object.freeze(globalThis)` primero, la asignación del entry point
   lanzaba en strict y el worker nacía muerto. Orden del prelude:
   helpers → poison ctores → `onmessage` → delete globals → freeze.
4. **El kill del worker no es sticky a propósito** — la primera
   versión dejaba `spawnFailed` tras un watchdog y degradaba para
   siempre; una animación nueva no hereda la culpa de la muerta.
   `epoch` descarta las respuestas de generaciones anteriores.
5. **La superficie de egreso era más amplia que `fetch`** — auditar el
   Worker mostró vías que el sombreado no cubría:
   `navigator.sendBeacon`, `WebTransport`, `BroadcastChannel`,
   `indexedDB`/`localStorage`/`sessionStorage`/`caches`, `WebAssembly`
   (construcción de código ajena a los ctores envenenados) y en el
   realm principal la superficie DOM completa (`document`/`location`,
   `new Image().src` — petición sin `fetch`, `open()`, observers,
   `addEventListener`). Todos entraron a `SHADOWED_GLOBALS`; el vedado
   por nombre los cubre en las tres fronteras aunque el `delete` del
   global falle sobre propiedades no configurables.
6. **El write final se perdía en la frontera** — el `tick` posteaba el
   `cancel` de las animaciones terminadas ANTES del batch que llevaba
   su último job (el worker borraba `fns[id]` y el frame p=1 nunca
   corría) y, corregido el orden, el write que volvía se descartaba
   porque la animación ya no estaba en `active`. Fix: batch primero +
   `pendingFinal` — las terminadas resuelven igual pero su último
   write aterriza en la signal.

## Verificación

- `tests/unit/test-worker-runner.test.ts` — 11 tests: protocolo real
  (prelude evaluado en realm `node:vm` separado — los intrínsecos
  envenenados no contaminan vitest), writes aplicados a la signal,
  watchdog kill + rechazo, respawn post-kill, cancel des-registra,
  fallback en los cuatro caminos (no-literal, `import()`,
  `__mainCaptures`, Worker ausente con warn único), arm/disarm por
  tick en el runner principal, `__elurInterruptRecovery` instalado
  solo con cuota y expulsión de la animación in-flight con hermana
  resuelta, ident-injection rechazada.
- `ElurHttpModuleTest` JVM 11/11 con el pinning (ServerSocket real —
  `127.0.0.1` se pinea a sí mismo, Host header correcto).
- `tests/parity/sdui-uiwk-lockdown.js` 78/78 en qjs sobre el prelude
  nativo actualizado (ident + sombras `__elur*`).
- Paridad completa 108/108 en ambos motores; typecheck limpio.

## Consecuencias

- La cuota de worklets en web **deja de ser la pregunta abierta** — el
  límite declarado en §J.6.5 queda cerrado en lo que la plataforma
  permite: aislamiento de hilo, no de realm (un src que abusa de
  memoria tira el worker; el `budgetMs` cubre CPU). La frontera de
  egreso del worker queda por CSP `script-src`/`worker-src` —
  recomendación normativa, no enforcement del framework.
- El modelo queda coherente en los tres targets: nativo (contexto UI
  dedicado + interrupt + lockdown), Linux (realm principal + cuota por
  interrupt), web (Worker dedicado + watchdog + lockdown del prelude).
- Límites residuales del modelo completo (declarados): sin sandbox
  real en el realm principal del consumidor; sin CRL/OCSP en la
  keyring; en web, `import()` se rechaza por escáner y la última milla
  de egreso del worker queda a CSP del host.
