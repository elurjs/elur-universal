# ADR-0076 — Contrato de módulos nativos, capa 1 (ABI v3)

Estado: aceptado — 2026-09-26 · implementa las decisiones D-A…D-E y
D-J de `docs/propuestas/modulos-nativos.md` (spec consolidada v4.1 §6.2
+ impl real); bump `NATIVE_ABI_VERSION` 2 → 3.

## Contexto

El ABI v2 (ADR-0043/0051/0055) dejaba el canal de módulos a medias:
errores POSIX locales (`ENOENT`/`EHOST`/`ECANCEL`/`ERESET`), `events`
como `string[]` sin clase, suscripciones solo-locales (el host emitía
a ciegas), sin epoch de sesión en el envelope, sin vocabulario de
plataformas ni declaración de threading, y — el hueco estructural —
la app no podía declarar qué módulos necesita: `MainActivity`
registraba `i18n`/`state` incondicionalmente y nada verificaba su
presencia. Eso bloqueaba la extracción de i18n a librería
(`docs/deuda/i18n-libreria-separada.md`).

## Decisión

### Canal de control `__elur_module_ctl` (spec §4.1/§11)

Módulo reservado atendido por el propio `ModuleRegistry` del host —
**handshake**, **subscribe** y **unsubscribe** viajan como commands
ordinarios por `ElurBridge.callCommand`, sin métodos nuevos del bridge
(cero glue por motor). El registry nunca despacha ctl a módulos de
usuario, ni siquiera si uno se registrara con el nombre reservado.

```text
JS → host:  callCommand(callId, "__elur_module_ctl", "handshake",  {})
            callCommand(callId, "__elur_module_ctl", "subscribe",
                '{"module","event","sessionId"}')
            callCommand(callId, "__elur_module_ctl", "unsubscribe", …)
host → JS:  __elur_module_result  — reply del ctl como todo comando
            __elur_module_event   — ahora con "sessionId" (epoch)
```

`handshake` **abre la sesión**: el host incrementa su epoch
(`sessionId++`), purga las suscripciones del epoch anterior y responde
`{sessionId, platform, primitives[], modules[]}` — descriptor de sesión
que funciona como catálogo de capacidad. Un subscribe/unsubscribe con
`sessionId` de otro epoch rechaza `session_reset`; `sessionId: 0` (JS
pre-handshake, encolado tras el gate) se acepta en la sesión vigente.

### Declaración y negociación — `services.modules`

```ts
services.modules = {
    required: NativeModuleDef[];   // ausente → mount aborta
    optional: NativeModuleDef[];   // ausente → sentinel
};
```

`mountEmbeddedApp` corre `ModuleRuntime.negotiate` dentro de `ready`,
antes del restore/push: `handshake` → valida cada def
(`defineNativeModule` fail-loud) → compara contra `hello.modules` y
`hello.platform` vs `def.platforms`.

- `required` ausente (sin ctl, no registrado o plataforma excluida) →
  `ready` rechaza `module_not_found` y la sesión se cierra — aborto
  transaccional, nada commitea.
- `optional` ausente → `handle.modules.<name>` =
  `{status:"unavailable", reason:"capability"}` — nunca `null`
  implícito; la app consulta capability antes de usarlo.
- Web (sin registry): misma semántica — required rechaza el mount,
  optional entrega sentinel.

### Errores canónicos (spec §10)

`ModuleErrorCode` — el vocabulario de v4.1 §6.2.5 más dos adiciones
documentadas (`module_not_found`, `session_reset`). Mapping:
`ENOENT`→`unknown_command`/`module_not_found`, `EHOST`→`internal`,
`ECANCEL`→`cancelled`, `ERESET`→`session_reset`. `moduleError(code,msg)`
sigue siendo factory (ES5-safe). Razones de `unavailable`:
`capability`/`permission`/`resource`/`handle_invalid`.

### Eventos: clase, suscripción real y epoch

- `events` pasa de `string[]` a `Record<string,{class}>` —
  `discrete`/`continuous` obligatorio (§6.3.3). Host objects y
  platform views declaran `events` con la misma forma.
- `handle.on(event)` emite `subscribe` por ctl (transición 0→1
  listeners — el segundo listener local no re-suscribe); el último
  `off()` emite `unsubscribe`. Baja idempotente.
- Host: `emitEvent` gatea por suscriptor vivo — sin JS suscrito, el
  evento no consume el carril; `ElurEventSource` recibe el emisor
  inyectado en `register()` + `onEventSubscription(event, active)`
  para encender/apagar el producer nativo.
- `coalesceKey` en `emitEvent` encamina el envelope por
  `callHandlerWithStringCoalesced` (latest-wins) — el carril de
  continuos ya probado en la ruta de UI.
- Cada evento lleva `sessionId` del epoch emisor; el runtime descarta
  eventos de otra sesión. Sin handshake previo no hay filtro (compat
  con hosts que no negocian).
- Marcador CESM en eventos de módulo: `dispatchEvent` resuelve
  `{$cesm,keys}` vía `resolveSharedMarker` — solo en eventos
  `continuous` y solo de regiones declaradas en `def.sharedMemory`;
  violación → fail-loud (spec §11.3).

### Manifiesto (ABI v3)

- `platforms?: string[]` — subconjunto del vocabulario canónico
  `PLATFORM_NAMES` (`android|ios|windows|macos|linux|web`); nombre
  fuera de la lista = error del def. Ausente = todas.
- `CommandSpec` gana `threading?: "main"|"worker"|"any"`
  (default `main`, spec §12) y `timeoutMs?: number` (presupuesto; el
  host rechaza con `timeout` al excederlo).
- `hostObjects` gana `props`/`events`; `platformViews` gana
  `events`/`fallbackWeb`.
- `defineNativeModule` valida además: JSON-serializabilidad del def
  (sin funciones ni ciclos), clase de evento, vocabulario de
  plataformas, threading y timeoutMs.

### Registro host y bug de reply

`MainActivity` sigue registrando módulos explícitamente, pero ya no es
mudo: el handshake publica la lista y `services.modules.required` la
verifica. Fix incluido: `ElurStateModule.save()` no respondía — cada
nav-commit dejaba un `pending` colgado en JS (§4.2.2 exige reply
único por callId); ahora responde `ok({})`.

## Alternativas descartadas

- **`ElurBridge.subscribeEvent(name)` como método propio:** costaría
  una entrada JNI por motor (QuickJS/Hermes/…) para expresar lo que
  `callCommand` ya transporta — el ctl reservado da la misma semántica
  sin glue nuevo.
- **Epoch generado en JS (uuid/contador local):** la autoridad de la
  sesión es el host — él purga suscripciones y descarta eventos
  ajenos; un epoch client-side no ordena nada en el host.
- **`services.modules` en `AppDefinition`:** la arquitectura pone las
  necesidades de servicio en `HostServices` (`services.i18n`,
  `services.state`) y la entrega en `MountHandle` — modules sigue el
  mismo patrón.
- **Auto-scan de módulos desde el bundle:** el registro explícito del
  host es deliberado (spec §8.5) — la negociación lo hace verificable
  sin renunciar a ello.
- **`required` tolerante cuando `platforms` excluye el host:** un
  required autoexcluido que no aborta degradaría en silencio —
  fail-loud gana; quien quiere degradación declara `optional`.

## Consecuencias

- El wire de eventos gana `sessionId` — hosts viejos que no lo emiten
  conviven (sin handshake no hay filtro); bundles viejos con ABI 2
  fallan en `defineNativeModule` (fail-loud, no drift silencioso).
- Los módulos productores existentes (`i18n`, `state`) no declaran
  eventos y no cambian de comportamiento; sus códigos de error pasan
  al vocabulario canónico.
- Los producers de eventos continuous deben declarar clase y regiones
  CESM en el def — el marcador de un evento `discrete` o de región no
  declarada lanza, no degrada.
- `ModuleRegistryTest.kt` (JVM) cubre ctl/epoch/gate/errores;
  `test-native-module.test.ts` + `tests/parity/native-module.js`
  cubren el lado JS en Node, QuickJS y Hermes.
- Queda fuera (capas posteriores del doc): `elur.plugin.json` +
  tooling de sync, codegen de facades/mocks, platform views como
  primitiva declarativa completa, TCK de módulos — y la extracción de
  i18n que esta capa desbloquea.
