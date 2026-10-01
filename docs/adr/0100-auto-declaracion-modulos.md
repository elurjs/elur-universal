# ADR-0100 — Auto-declaración de módulos por import (`declareModule`)

Estado: aceptado (implementado) — 2026-09-30

## Contexto

ADR-0099 dio resolución ambient al handle negociado, pero la app seguía
obligada a declarar cada def en `services.modules` para que mount lo
negociara — el paso que en RN/Flutter/Capacitor no existe (el import
de la librería ya es la declaración). Web ya tenía la mitad del modelo:
`registerWebModule` auto-registra la impl por side-effect de import
(ADR-0082); faltaba el lado simétrico: el **def** se declara solo al
importar el paquete.

## Decisión

`declareModule(def)` — cola en `globalThis.__elur_module_defs`,
idempotente por `name`. El paquete la ejecuta a nivel de módulo.
`mergeDeclaredModules(services.modules)` — consumida por
`mountEmbeddedApp` y `mountWebApp` — fusiona:

- explícitos (`required`/`optional`) quedan como se declararon;
- auto-declarados entran como **optional**;
- nombre ya declarado no se duplica — `required` explícito gana.

Solo se negocian defs declarados **antes** del mount; un import lazy
post-mount queda sentinel `capability` (fail-loud, no negociación a
media sesión). `required` explícito sigue existiendo para
abort-at-mount.

## Consecuencias

- Consumo = `import { locate }` + usarlo — equivalente al autolinking de
  RN sin tooling externo.
- Obligación del paquete: `"sideEffects": true` en su `package.json`
  para que el bundler no elimine la declaración como módulo puro.
- Descartado — negociación lazy por facade (negociar en la primera
  llamada): async en medio de un path síncrono + epoch que se abre
  tarde; el mount temprano es más predecible.
- Descartado — seguir exigiendo `services.modules.optional` siempre:
  ceremonia sin ganancia para el caso mayoritario.
- Spec: `docs/propuestas/modelo-de-consumo.md` §4. Tests:
  `test-native-module.test.ts` describe "Auto-declaración".
