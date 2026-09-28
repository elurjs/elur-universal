# ADR-0088 — `__src`: provenance estático del src del worklet

Estado: aceptado. Cambio de contrato del `WorkletSpec`: la fuente del
`src` ya no depende de `fn.toString()` en runtime — el toolchain la
extrae en build. Complementa ADR-0025 §capturas y ADR-0087 (canal UI).

## Contexto

`worklet()` serializaba la función con `Function.prototype.toString`
en runtime. Eso tiene dos fallos estructurales:

1. **Hermes no conserva la fuente.** Bajo Hermes (incluso cargando
   JS fuente, y siempre en HBC) `fn.toString()` devuelve
   `"function f(a0) { [bytecode] }"` — medido en paridad. El spec
   queda sin `src` evaluable: ningún worklet puede cruzar al contexto
   UI, ni siquiera el diagnóstico de capturas tiene texto que auditar.
2. **Build ≠ runtime.** El bundle minificado/ofuscado que corre en
   producción no garantiza que `toString()` reproduzca el cuerpo
   original del worklet.

Reanimated resuelve el mismo problema con un plugin Babel que infiere
closures — histórica fuente de bugs (variable capturada que en el
contexto remoto es `undefined`). Nosotros ya tenemos captura explícita
(`signals:{}`), validación en runtime (B3) y toolchain propio: la
extracción estática es un paso acotado, no un sistema nuevo.

## Decisión

**`gen-bundle` extrae el literal de `fn` y lo inyecta como
`opts.__src`** (`cli/gen-worklet-src.mjs` — paso Babel sobre el bundle
emitido, slice por offsets del AST = el texto fuente real):

```js
worklet(function (t) { s.value = t * 2; }, { signals: { s } })
// → emitido como:
worklet(function (t) { s.value = t * 2; },
        { signals: { s }, __src: "function (t) { s.value = t * 2; }" })
```

- `worklet()` usa `opts.__src ?? fn.toString()` — `__src` precede
  cuando existe; el fallback runtime sigue para dev/tests/V8.
- La validación de capturas corre **dos veces con el mismo scanner**
  (`validateWorkletSrc`): en build (diagnóstico en consola del
  toolchain, nombres del `signals:{}` leídos del AST) y en runtime
  (`worklet()`/`toWorkletSpec()` sobre el src final). Un `__src`
  inconsistente a mano se detecta igual que cualquier otra captura.
- Alcance: solo call-sites `worklet(<fn literal>[, <objeto>])`. Un
  primer argumento no-literal o `opts` no-objeto se salta con
  diagnóstico — cae a `fn.toString()` en runtime. Alias
  (`import {worklet as w}`) no se detectan: `worklet` es el nombre
  canónico del contrato.
- El `__src` es texto plano en el bundle — sobrevive ES5 y HBC
  (verificado: presente en `elurApp.es5.hbc`), así que el spec sigue
  siendo serializable cuando el motor principal ni siquiera conserva
  fuente.

## Alternativas descartadas

- **Manifest de worklets aparte** (`worklet-<hash>.js` por función):
  añade un canal de resolución y de lifecycle nuevo sin beneficio —
  el spec ya viaja inline y la deduplicación no paga su complejidad.
- **Extraer del `.ts` fuente** (plugin pre-bundler): el bundler puede
  reescribir identificadores internos del cuerpo — extraer del bundle
  *emitido* garantiza que `src` es exactamente lo que el contexto UI
  recibirá, sin divergencia post-transform.
- **Exigir `src` como string escrito a mano**: fricción de autoría y
  fuente de drift código↔src; el literal extraído es el mismo `fn`.

## Consecuencias

- **`worklet` es nombre canónico**: `import { worklet as w }` no se
  extrae (cae a toString). Documentado en el módulo.
- **Builds minificados**: los nombres locales de signals deben ser
  los identificadores del cuerpo — la minificación que renombre
  bindings rompería la correspondencia con `signals:{}`. El pipeline
  actual no minifica; si se introduce, este paso debe correr antes.
- **UI-worklets bajo Hermes**: `elurBridgeHermes` declara `uiWorklet` —
  el spec viaja por JSI con el `__src` del HBC y el contexto UI
  (QuickJS) lo evalúa igual que bajo el bridge QuickJS. Sin `__src` el
  spec llegaría con `[bytecode]` y el register fallaría: esta decisión
  es la que habilita la cap en el segundo motor.
- **`__src` es interno**: escrito por el toolchain, no API de autoría.
