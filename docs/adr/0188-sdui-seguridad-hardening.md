# ADR-0188: SDUI — endurecimiento del modelo de seguridad (seis frentes)

Fecha: 2026-10-15 · Estado: aceptado

## Contexto

ADR-0185 cerró los cuatro huecos de la auditoría SDUI con evidencia
negativa+positiva on-device. La revisión posterior
(`docs/propuestas/sdui-seguridad-hardening.md`) encontró seis frentes
donde el modelo seguía dependiendo de disciplina del consumidor o de
aproximaciones sondeables. Este ADR los cierra todos. Dos hallazgos del
propio aterrizaje cambiaron el diseño previsto — quedan registrados en
§Hallazgos.

## Decisión

### §1. Lockdown de intrínsecos en el contexto UI nativo

El escape clásico seguía abierto: quitar el *binding* `Function` del
scope no quita el *intrínseco* — `([]).constructor.constructor` es
`%Function%`. Y en el contexto UI el `src` evaluaba con el global real
alcanzable (`eval`, `Function`, los natives `__uiwkSet`/`__uiwkActive`).

En `elurUiWorklet.cpp` (contexto dedicado — el lockdown no contamina el
realm de la app):

- Prelude envuelto en IIFE (sus `__uiwk*` pasan de globales a locales);
  la compilación de worklets vive en el nativo `__uiwkCompile`
  (`JS_Eval` — nada de `eval` JS alcanzable) y las capturas se ligan por
  argumento, no por texto.
- El wrapper compilado lleva `"use strict"` — `this` dentro del `src` es
  `undefined`, no el global.
- Intrínsecos congelados + `Function.prototype.constructor` y los
  `.constructor` de `GeneratorFunction`/`AsyncFunction`/
  `AsyncGeneratorFunction` envenenados vía `Object.defineProperty`
  (en QuickJS son read-only pero **configurables** — asignación simple
  lanza en strict, defineProperty funciona).
- Globales del host retirados del objeto global del contexto UI
  (`eval`, `Function`, `globalThis`, `Promise`, `require`, `process`,
  `ElurBridge`, `Proxy`, `Reflect`, timers, `__uiwk*`…).
- `call_prelude` deja de buscar entry points en el objeto global — los
  toma del valor de retorno del prelude (`g_fns` nativo). Un worklet no
  puede sabotear el registro de otro.
- Form-check **espejo** en el propio prelude (`__uiwkIsLiteralSrc`) —
  defensa en profundidad: el contexto UI no confía en que el hilo JS ya
  chequeó la forma.
- Los call sites invocan `fn.call(void 0, …)` — un member-call
  `st.fn(…)` entregaba el objeto interno `st` como `this` (probado: el
  src leía `this.caps`/`this.iter`). Mismo fix en `runner.ts`
  (`wk.fn.call(void 0, …)`).

El path JS main-thread **no** recibe lockdown de intrínsecos (mutaría
los prototipos del realm compartido con la app). Su frontera queda:
grant `worklets` (§3) + forma literal (§2) + firma + strict wrapper con
globales ensombrecidos incluidos `ElurBridge` y los hooks de cuota.

Verificación: `tests/parity/sdui-uiwk-lockdown.js` — 54 probes sobre el
prelude real evaluado en QuickJS-ng: escapes por constructor
(normal/generator/async/async-generator), `eval` directo e indirecto,
mutación de intrínsecos congelados, sabotaje del registro interno, y
casos legítimos (read/write/bind de signals) que deben seguir
funcionando.

### §2. Oráculo doble del form-checker

`isWorkletSrcLiteral` es un scanner manual — fuente clásica de bypass.
El scanner se queda (es la frontera DOM-free en el motor); lo que se
añade es verificación:

- `tests/unit/test-sdui-worklet-form.test.ts` — oráculo B con
  `@babel/parser` (dev dep): propiedad `accept ⇒` el AST es una única
  `ExpressionStatement` de `Function|ArrowFunctionExpression`, **o ni
  siquiera parsea** (el eval downstream lanza SyntaxError → rechazo
  neto; la divergencia peligrosa es solo "parsea y no es literal").
- Fuzz `fast-check`: ~40k casos (átomos sesgados a la estructura del
  checker + mutaciones sobre semillas válidas). Invariante: nunca lanza
  y accept ⇒ literal puro según babel.
- Corpus congelado espejo en `tests/parity/sdui-security.js` — qjs no
  tiene el parser, la paridad prueba el veredicto.

### §3. Grant `worklets` + AST aritmético

`SignerGrants.worklets?: string[] | "*"` — nombres de worklet
permitidos, chequeo estático en `validateEnvelope` con el patrón de
`modules` (`sdui.grant.worklet`). Con `grants` presente, la clase es
**default-deny** (ausente = `[]` — un emisor-agente firma solo datos).
Sin `grants` el comportamiento previo se conserva (clientes viejos no
se rompen).

En la dirección "hacer innecesario el `src`": el expression-AST
(`src/sdui/expr.ts`) gana `min`, `max`, `abs`, `clamp`, `lerp` e
`interpolate` — estrictas (solo finitos; inválido → `null`), totales,
dentro de `EXPR_MAX_DEPTH=24`/`EXPR_MAX_NODES=256`. Un scroll-fx típico
viaja como datos por el canal ya verificado. Migración declarada en
`SDUI.md`.

### §4. Cuota CPU Linux + límites de runtime

`elur_host.cpp` (ambos perfiles S y D — la cuota corre donde corre el
runtime, hilo `js`):

- `ElurBridge.workletArm(polls?)`/`workletDisarm()` (cap `workletQuota`
  en `hostAbi.ts`): presupuesto de polls del interrupt handler
  (default `ELUR_WK_POLLS_PER_FN = 200`).
- `JS_SetMemoryLimit(64MB)` + `JS_SetMaxStackSize(2MB)` en el runtime
  principal **y** en el `g_pctx` parse-only del perfil D — una frame
  patológica no agota la heap del host.
- `runner.ts` arma antes de `wk.fn.call` y desarma en `finally`.

Hallazgo §Hallazgos-1: la excepción del interrupt es **uncatchable**
(`JS_SetUncatchableError`) — ni catch ni finally corren; el disarm lo
hace el propio handler al disparar y la eyección de la animación la hace
`__elurInterruptRecovery` (instalado por el runner cuando hay cuota; el
host lo invoca tras todo aborto uncatchable). Sin ella la animación
quedaría viva para siempre.

Verificación: `quotaLane` del TCK — worklet con `for(;;)` armado →
`InternalError: interrupted`, animación rechazada, hermana resuelve, host
responsive. 42/42 en perfil S y en perfil D (el carril corre bajo dos
hilos reales). Android no declara la cap → skip honesto.

### §5. `lastSeq` durable — `SeqStore`

`src/sdui/seqStore.ts` — DOM-free:

```ts
read(kid): Promise<number | null>
write(kid, seq): Promise<unknown>
```

- `fetchServed` hace `await` de la persistencia **antes** de aceptar el
  envelope — un fallo de escritura produce `sdui.env.seq.persist` y el
  documento no monta (aceptar sin persistir = piso que no sobrevive).
- Piso efectivo `max(policy.lastSeq, storedSeq)` — el peor de los dos
  gana; solo envelopes firmados mueven el piso durable.
- `kvSeqStore(kv, prefix)` sobre el contrato kv existente; valor
  corrupto → `null` (degrada, no bloquea). `wipeSeqStore(kv, prefix)`
  es la operación de reset de confianza intencional.
- Regla de restauración documentada: restaurar un backup del kv es un
  rollback del piso anti-replay — la ventana reaparece por construcción;
  wipe es el camino declarado (SDUI.md §lifecycle).
- Downgrade a `static` también rechaza si hay `seqs` activo.
- `examples/sdui-demo` persiste de verdad vía `@elurjs/kv` — el
  consumidor de referencia ya no enseña el patrón equivocado.

### §6. Egreso por salto

`ElurHttpModule.kt`:

- `setInstanceFollowRedirects(false)` + bucle manual (≤5 saltos): cada
  `Location` se re-verifica contra la **misma** allowlist que el
  transporte JS bajó en el comando (`allow`), antes de seguirla — un 302
  del host concedido a otro host ya no evade.
- Default-deny de rangos reservados en **todos** los saltos incluido el
  primero salvo `allowPrivate` explícito (loopback, RFC-1918, link-local
  169.254/16 — metadata cloud, IPv6 `::1`/`fc00::/7`/`fe80::/10`, y el
  esquema no-http). Un envelope firmado no puede convertir el host en
  proxy hacia la red local.
- `finalUrl` en el output — el cliente ve a dónde terminó la cadena.
- Límite declarado (no implementado): DNS rebinding — la allowlist
  valida el *nombre*; la verificación post-resolución requeriría pinning
  de socket que `HttpURLConnection` no expone. Documentado en §J.6.

Tests JVM `ElurHttpModuleTest` — 11/11 con `ServerSocket` propio
(redirect real a segundo servidor, allowlist honrada por salto, rangos
denegados con/sin grant, cota de saltos, `finalUrl`).

## Hallazgos del aterrizaje

**§Hallazgos-1 — uncatchable.** El diseño previsto "arm → try/finally →
disarm → catch rechaza" es imposible en QuickJS-ng: `JS_ThrowInterrupted`
marca la excepción uncatchable y el unwinding (quickjs.c:20938) salta
**todo** el dispatch de manejadores — ni `catch` ni `finally` corren. El
presupuesto quedaba pegado en 0 (el disarm nunca ejecutaba) y cada poll
posterior volvía a disparar: la secuencia observada era "handler error"
+ runner congelado. El diseño real: auto-disarm en el handler al disparar
(el aborto del JS_Call ya está garantizado — la src no puede
interceptarlo), marcador `inFlight` en el runner (solo se borra en el
path normal) y `__elurInterruptRecovery` como entrada de recuperación
que el host invoca tras el aborto. Es además un agujero *más* cerrado
de lo previsto: el `src` tampoco puede atrapar el aborto con su propio
try/catch.

**§Hallazgos-2 — fuzzer real.** El oráculo doble cazó dos falsos-pase
que la revisión no vio: la rama arrow devolvía al ver `=>` sin
inspeccionar el resto (`x => x, evil()` se evaluaba como cola coma en el
materializador — `marker_probe` corrió) y `functionx(){}`/`asyncfunction(){}`
pasaban por falta de boundary tras el keyword. Más la cola operador tras
bloque (`x => {} + f()`) y keywords como nombre de parámetro arrow.

## Consecuencias

- La concesión declara ahora la clase "puede ejecutar JS" — un
  emisor-agente puede firmar datos sin tocar el motor.
- El `src` en el wire sigue existiendo pero pierde su monopolio: el AST
  aritmético cubre la mayoría de efectos (datos, no código).
- La cuota CPU existe en el runtime principal de Linux (ambos perfiles)
  con la recuperación como parte del contrato de la cap.
- `lastSeq` es estado de seguridad durable con regla de wipe declarada.
- El egreso se re-chequea por salto con rangos privados default-deny.

## Referencias

- `docs/propuestas/sdui-seguridad-hardening.md` — análisis de los seis
  frentes con evidencia de código.
- ADR-0182/0184/0185/0187 · `src/sdui/expr.ts` · `src/sdui/envelope.ts`
  · `src/sdui/worklets.ts` · `src/sdui/seqStore.ts` · `src/sdui/client.ts`
  · `src/sdui/httpModule.ts` · `src/animations/runner.ts`
  · `src/backends/native/hostAbi.ts` + `index.ts`
  · `targets/android/.../elurUiWorklet.cpp` + `ElurHttpModule.kt`
  · `targets/linux/src/elur_host.cpp`
  · `tests/parity/sdui-uiwk-lockdown.js` (54 probes) ·
    `tests/unit/test-sdui-worklet-form.test.ts` (oráculo doble + 40k fuzz)
    · `ElurHttpModuleTest` (11 JVM) · `quotaLane` del TCK (42/42 S y D).
