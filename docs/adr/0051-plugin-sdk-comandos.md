# ADR-0051 — Plugin SDK: defineNativeModule + ModuleRuntime + ModuleRegistry

## Estado

Aceptado — 2026-09-21.

## Contexto

`src/native/manifest.ts` (ADR-0043, §6.2) declaraba el manifiesto del
plugin y `defineNativeModule` como `declare` — firma sin
implementación. La auditoría (V17) lo marcó como brecha del modelo
público: sin runtime de comandos, un plugin no podía existir más que
en papel.

## Decisión

**Contrato wire** (nombres reservados por el host embebido):

```text
JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
             ElurBridge.cancelCommand(callId)          [cooperativo]
host → JS:   __elur_module_result '{"callId":N,"ok":bool,"data":…|error}'
             __elur_module_event  '{"module":"x","event":"y","data":…}'
```

**Lado JS** (`src/native/module.ts`, DOM-free):
- `defineNativeModule(def)` — valida el manifiesto contra
  `NATIVE_ABI_VERSION` (fail-loud: abiVersion distinto, sin
  capabilities o sin primitivas → throw).
- `createModuleRuntime(bridge)` — registro + `invoke()` que devuelve
  `Promise & {cancel()}`; errores tipados: `ENOENT` (comando no
  declarado, no toca el wire), `EHOST` (error del host), `ECANCEL`
  (cancelado), `ERESET` (sesión cerrada).
- Respuestas tardías tras cancel/reset se descartan por callId.

**Lado host** (`ModuleRegistry.kt` + `ElurRenderer.callCommand`):
- `callCommand` cruza JNI desde el hilo JS y despacha en main — los
  comandos pueden tocar Views/permisos; la respuesta es asíncrona por
  `JsBridge.callHandlerWithString("__elur_module_result", …)`.
- `cancelCommand` notifica `onCancel` al módulo en vuelo
  (cooperativo — el host puede no poder abortar).
- `emitEvent` implementa la capacidad transversal de eventos (§6.2.2).

**Host embebido** (`src/backends/android/index.ts`): enruta los dos
handlers reservados a `host.modules`; `close()` hace `modules.reset()`
— ninguna promesa de módulo queda colgada tras el cierre.

## Alternativas descartadas

- **Síncrono (return del valor en el propio JNI call):** bloquearía el
  hilo JS en operaciones largas (cámara, red) — inaceptable.
- **Filtrar respuestas tardías en Kotlin:** duplicaría el control de
  callIds que JS ya hace; basta `onCancel` cooperativo.
- **`extends Error` para errores tipados:** inseguro en ES5
  (message/prototype se pierden) — se usa factory `moduleError`.

## Consecuencias

- Los plugins se testean completos sin dispositivo: TestHost =
  `CommandBridge` en memoria (unit) + paridad QuickJS/Hermes.
- `PlatformViews` y host objects quedan declarados en el manifiesto
  pero sin runtime propio — los Platform Views ya tienen su carril
  (attach/detach existentes); host objects quedan para trabajo futuro.
- Permisos: el manifiesto los declara; la petición real al SO es
  responsabilidad del módulo host-side (fuera del contrato JS).
