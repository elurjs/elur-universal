# ADR-0222 — A2UI v1.0: dialecto por superficie + RPC bidireccional

## Estado

Aceptada. Implementada en `src/sdui/a2ui.ts` con paridad verificada en
QuickJS-ng (lane `sdui-a2ui-v1`, 22 asserts) y tests unitarios
(`test-sdui-a2ui-v1`, 25 casos). Sin bump de `SDUI_VERSION`: es un
dialecto de **entrada** que materializa el mismo envelope IR.

## Contexto

A2UI 1.0 (nov-2026) estabiliza el protocolo con cambios incompatibles
con 0.9 en sintaxis (aunque los nombres de mensaje sobreviven):

- `DynamicValue`: `{path}`/`{call}` → `{"@path"}`/`{"@call"}` + nuevo
  `@index`. En 1.0 un `{path}` plano **es literal**, no directiva; `@@`
  escapa un `@` literal. Excepciones sin prefijo: ChildList template,
  `updateDataModel.path`, `FunctionCall.*`, `createSurface.*`,
  `action.*`, `ComponentDefinition.*`.
- Mixins del envelope de componente: `@catalogId`, `@metadata`,
  `@accessibility`, `@checks`.
- RPC bidireccional formal: `callRendererFunction` →
  `rendererFunctionResponse`/`error`, `callAgentFunction` →
  `agentFunctionResponse` (con `callId`, `INVALID_FUNCTION_CALL`).
- `createSurface` puede traer `components`+`dataModel` inline;
  `updateDataModel.value` requerido y `null` borra; `theme` eliminado;
  `userMessage` en `action.event`; catálogos mezclables por
  `@catalogId` con resolución estricta (componente → superficie →
  error); `surfaceId` único global.
- Catálogo básico 1.0: `TextField.placeholder` + `value` requerido,
  `Slider.steps`, `Video.posterUrl`, `Text.variant` reducido a
  caption/body, checks → `ValidationResult`.

Nuestro adaptador declaraba `v1.0` en `A2UI_VERSIONS` pero solo parseaba
la forma 0.9 — soporte nominal sin semántica.

## Decisión

1. **Dialecto por superficie, no por proceso.** `createSurface` fija
   `surface.spec ∈ {0.9,1.0}` desde `message.version` (formas `1.0`/
   `v1.0`) o la URL del catálogo (`v1_0`); sin pistas → 0.9. Superficies
   de ambas versiones coexisten en el mismo renderer — el spec exige
   solo que los catálogos mezclados *en una superficie* compartan
   versión (verificado por `@catalogId` por componente).
2. **Dispatch de claves por dialecto** en `dynToExpr`: 0.9 lee
   `path`/`call`; 1.0 lee `@path`/`@call`/`@index` y todo lo demás es
   literal con desescape `@@→@`. `@`-directivas desconocidas →
   diagnóstico `sdui.a2ui.directive` + literal, nunca ejecución. Los
   campos de binding two-way (`value:{path}`) aceptan ambas formas: el
   write-back no es directiva de lectura.
3. **Mixins por dialecto** con `mx()`: 1.0 lee `@checks` (DynamicBoolean
   o `ValidationResult` literal → coerción a `valid`),
   `@accessibility` (→ props `label`/`role`/`description` que ya viajan
   por update-semantics), `@catalogId` (resolución estricta: catálogo
   conocido/superficie o `sdui.a2ui.catalog` + fallback declarativo;
   catálogo de otra versión → error de mezcla). `@metadata` se ignora
   en silencio (es para extensiones ajenas, no comportamiento).
4. **RPC sin eval.** `callRendererFunction` solo invoca handlers
   registrados por el host en `createA2uiRenderer({rendererFunctions})`
   — el agente nombra funciones, nunca envía código. Respuestas por la
   cola `takeOutbound()`/`onOutbound`: `rendererFunctionResponse`,
   `callAgentFunction` (emitido por `renderer.callAgentFunction`) y
   `error{code, functionCallId}`. `agentFunctionResponse` resuelve el
   `callId` vía `onAgentResult`. Promise del handler → respuesta
   asíncrona; throw → `FUNCTION_ERROR`.
5. **Reglas de mensaje v1.0**: `createSurface` inline procesa
   components+dataModel; `updateDataModel` sin `value` →
   `sdui.a2ui.data` y se rechaza; `value:null` borra la entrada (0.9
   conserva el `null` literal — retrocompat); `theme` → warn e ignorado
   (renderer relajado, no strict-schema); `userMessage` resuelto a Expr
   en el emit `a2ui.action`.
6. **Catálogo básico v1.0**: `TextField.placeholder` prop dedicado
   (label queda semántico) + `value` ausente → warn;
   `Slider.steps` → warn de capability (el dialecto no tiene step —
   degradación honesta); `Text.variant` mantiene la tabla completa
   (superset inofensivo); Video/Audio siguen en fallback diagnosticado.
7. **Sin bump de contrato**: `SDUI_VERSION`/`IR_VERSION` intactos — la
   salida del adaptador son envelopes IR estándar. El cambio es de
   dialecto de entrada, no del wire.

## Alternativas descartadas

- **Modo global por proceso**: imposible — el mismo gateway sirve
  superficies de ambas versiones (spec permite coexistencia).
- **Autodetección por mensaje**: la spec fija la versión en
  `createSurface`; inferir por mensaje permitiría downgrade silencioso
  de un stream 1.0 (un `{path}` literal se leería como directiva).
- **`@index` materializado**: el dialecto `list{items,fields}` no
  expone índice de fila en scope; añadirlo exigiría contrato nuevo en
  los cuatro aplicadores. Se sirve diagnóstico de capability honesto.
- **RPC por intents**: los intents son fire-and-forget app→host; el RPC
  exige canal de vuelta con `callId` — por eso vive en la cola
  outbound del renderer, integrable con `sdui_actions`/gateway.

## Consecuencias

- Stream 0.9 existente: cero cambios observables (los 22 tests 0.9 y el
  lane `sdui-a2ui` pasan intactos).
- Diferidos con diagnóstico explícito (trackeados en PENDIENTES §3):
  `@index` (sin scope de índice de fila en `list{items,fields}`),
  `Slider.steps` (sin prop `step` en el dialecto ni los cuatro
  aplicadores), `ValidationResult.{code,severity}` sin propagar,
  `allowedParents`/`allowedChildren` sin enforcement (el básico no los
  declara), catálogos no-básicos sin registry externo, y el wiring de
  `takeOutbound`/`onOutbound` al canal `sdui_actions`/gateway para
  cerrar el ciclo RPC en producción.
- La seguridad no se mueve: validación antes de lowering, fail-closed
  con `sdui.a2ui.*`, sin eval remoto, catálogos desconocidos → fallback
  declarativo con diagnóstico.
