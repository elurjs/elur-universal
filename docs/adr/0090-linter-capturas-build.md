# ADR-0090 — Linter estático de capturas de worklet (Capa 7)

Estado: aceptado. Cambio de contrato del `worklet()`: la restricción
"solo toca signals declarados" pasa de convención + warn en runtime a
**rechazo en build**. Materializa la Capa 7 de ADR-0025 y cierra el
hueco que dejó ADR-0088 (src extraído pero sin auditoría real).

## Contexto

El contexto UI remoto solo contiene `__uiwk*` + los proxies de las
signals declaradas en `signals:{}` (`uiBindings.ts`). Un identificador
libre cualquiera — `f++`, `now()`, `console.log` — evalúa `undefined`
en remoto: el worklet falla silencioso, sin diagnóstico. Ese es
exactamente el bug histórico del plugin Babel de Reanimated que la
captura explícita debía evitar — pero evitarlo exige verificarla.

El checker previo (`validateWorkletSrc`) solo escaneaba `X.value` por
regex y emitía warn: no veía `f++` ni `now()` (las capturas reales del
pump de feedstress) y sí flaggeaba `it.likes.value` (`likes` es
propiedad de un local, no identificador libre). Warn sin dientes +
regex con falsos positivos = la restricción era declarativa.

## Decisión

**`gen-worklet-src.mjs` analiza el scope real del literal con Babel**
(mismo paso que extrae `__src`): todo identificador referenciado sin
binding dentro del `fn` que no sea

- nombre declarado en `signals:{…}` (clave local),
- nombre en `__mainCaptures:[…]` (ver abajo), o
- intrínseco seguro de `SAFE_GLOBALS`: globales ES5 puros
  (`Math`, `JSON`, `Object`, `Array`, wrappers, `Date`, `RegExp`,
  errores, colecciones, `Promise`, `Proxy`/`Reflect`, typed arrays,
  `parseInt`/`parseFloat`, `NaN`/`Infinity`/`undefined`/`globalThis`)
  — nada que toque plataforma (`console`, `setTimeout`, DOM sí son
  violación),

es una **violación**: diagnóstico `[elur-lint]` con `archivo:línea` y
`gen-bundle` aborta el build con exit 1 antes de escribir el output.

Reglas de scope:

- Parámetros, `var`/`let`/`const`/`function` locales y bindings de
  funciones anidadas son legales — `p.scope.getBinding()` resuelto
  dentro del `fnPath` no es captura.
- Propiedades de member (`it.likes.value` → `likes` no es
  identificador referenciado) y labels de objeto no cuentan — el AST
  lo da gratis (`isReferencedIdentifier`).
- `this` fuera de una función anidada propia es captura: en remoto el
  worklet se evalúa como expresión y se invoca `fn(t)` — `this` no es
  el del módulo ni `undefined` confiable.
- Solo call-sites literales: `worklet(<fnLit>[, <objLit>])`. No-literal
  sigue cayendo a `fn.toString()` con warn (ADR-0088) — sin AST no hay
  análisis honesto.

**`__mainCaptures: string[]`** — escape explícito para worklets que
nunca cruzan al contexto UI y capturan closure del módulo a propósito
(p. ej. `pump` de feedstress con `f`/`fT0`/`now`, o `worklet-2s` de
stress: MainThreadRunner intencional, heartbeat del JsThread). Marcar
la captura es declarar que el worklet es main-only: el UI runner ya
cae a main si no hay binds compositor, así que la semántica runtime no
cambia — solo la auditoría sí: la lista es contrato verificable, no
heurística. Un nombre en `__mainCaptures` que no se use no rompe nada.

Runtime (`captureCheck.ts`) conserva el warn como segunda línea
(dev/tests, paths sin toolchain) y el regex ahora ignora `x.name.value`
cuando `name` va precedido de `.` — el falso positivo desaparece ahí
también. El AST build-time es el que manda: si el build pasa, el
runtime nunca advertirá.

## Alternativas descartadas

- **Warn perpetuo en build**: medido — los warns se ignoran (el repo
  ya acumulaba capturas implícitas en feedstress/stress sin que nadie
  las notara). La restricción solo existe si rompe el build.
- **`--strict-worklets` opt-in**: el default laxo nunca se activa; el
  escape correcto no es una flag global sino la anotación por
  call-site (`__mainCaptures`) que documenta *qué* se captura.
- **Inferir capturas e inyectarlas** (Reanimated): reintroduce la
  fuente de bugs que la captura explícita eliminó, y en main-only no
  hay nada que inyectar — el closure ya vive en el mismo contexto.
- **Linter sobre el `.ts` fuente**: mismo argumento que ADR-0088 — el
  bundle emitido es la verdad que viaja al contexto UI.

## Consecuencias

- Cualquier `worklet(fnLit, …)` con identificador libre no declarado
  rompe `gen-bundle`. Verificado: `leaked`/`console` → exit 1 sin
  output; feedstress/stress compilan limpios con `__mainCaptures`.
- Worklets main-only quedan auditados por nombre, no invisibles.
- `WorkletOpts` gana `__mainCaptures` — campo `__*` interno, no va en
  `WorkletSpec` ni por wire.
- Minificación futura: igual que `__src`, este análisis corre sobre el
  bundle *antes* de cualquier rename de bindings.
