# ADR-0185: SDUI — modelo de seguridad del envelope (keyring, anti-replay, grants, cuotas)

Fecha: 2026-10-15 · Estado: aceptado

## Contexto

Auditoría del modelo de seguridad SDUI tras cerrar ADR-0182/0184. La
firma ed25519 (ADR-0182) prueba **quién emitió** el envelope, no qué
puede hacer — cuatro huecos concretos:

1. **Worklets sin cuota.** `doc.worklets[].src` es la única computación
   que viaja; evaluada en el motor sin techo de tamaño, sin globals
   restringidos y sin presupuesto de CPU — un `while(1)` firmado
   congela el hilo UI.
2. **Política de firma en el servidor.** `--require-sig` vivía en el
   gateway: la decisión de confiar no puede estar en el lado que
   emite. Sin keyring cliente, un envelope con firma *stripped* pasaba
   si el flag no se exigía.
3. **Sin anti-replay.** `etag`/`ttl` son caché, no seguridad: una
   firma válida de un envelope viejo se reenvía (rollback). Faltaban
   `kid` (rotación/revocación), caducidad firmada y contador monótono.
   Y el digest FNV-1a del manifiesto es para negociar, no frontera de
   seguridad.
4. **Autoridad ambiente en intents.** `module`, `send`, `nav` y el
   egreso `http.request` se ejecutaban sin concesión por firmante — el
   envelope declaraba módulos, no permisos.

## Decisión

Toda la política vive en el **cliente** (composition root), nunca en
el wire: `SduiPolicy` en `client.ts` es el punto único.

### 1. Cuota de worklets (fail-closed, tres capas)

- **Tamaño**: `SDUI_WORKLET_MAX_SRC` = 8192 bytes; exceder →
  `sdui.worklet.size` en validación y en materialización.
- **Globals ensombrecidos**: el `src` evalúa en un `Function` cuyos
  parámetros son los nombres de globals ambiente (`fetch`, `require`,
  `globalThis`, `eval`, timers, `process`, `console`…) ligados a
  `undefined`. El worklet solo lee args y signals capturadas.
  *Límite declarado*: no es sandbox — la cadena de prototipos del
  motor sigue expuesta; la contención dura es la capa nativa.
- **Forma literal (`isWorkletSrcLiteral`)**: el `src` se evalúa como
  expresión (`return (src)`) tanto en el materializador del hilo JS
  como en el `eval` del contexto UI — una IIFE `(function(){while(1){}})()`
  ejecutaría su cuerpo *al materializar*, sin presupuesto (medido
  on-device: spin al 100% en `elur-js`). El wire solo admite
  `function…{…}` (async opcional) o `params => body`: params sin
  `()`/`{}`/`;` anidados, cuerpo contado por llaves y nada tras el
  cierre — cualquier `;`, `,` o `()` fuera del literal →
  `sdui.worklet.form`, rechazado **antes** de `new Function`.
  Conservador a propósito: un `}`/`{` dentro de un string falsifica el
  conteo hacia rechazo, nunca hacia pase.
- **CPU/memoria (runtime UI nativo)**: `elurUiWorklet.cpp` instala
  `JS_SetInterruptHandler` + `JS_SetMemoryLimit` (8 MiB) +
  `JS_SetMaxStackSize` (256 KiB) en el runtime QuickJS del contexto UI.
  **La unidad del presupuesto es el poll del intérprete**, no la
  instrucción: quickjs-ng llama al handler cada
  `JS_INTERRUPT_COUNTER_INIT` (10000) saltos hacia atrás — la primera
  medición contó llamadas al handler como si fueran ops y el tope real
  quedó en 4×10⁹ instrucciones (medido on-device: el bucle no se
  interrumpía, ANR a los 5 s). Presupuestos: `UIWK_POLLS_PER_CALL`
  (5000 ≈ 50M saltos) por llamada JNI — cubre el `eval` de registro —
  y `UIWK_POLLS_PER_FN` (200 ≈ 2M saltos ≈ ~20–50 ms) rearmado por
  `__uiwkBudgetReset()` antes de cada invocación de worklet de usuario
  (scroll, drag, row, timing). Cuota por worklet, no por frame: la
  interrupción lanza `InternalError` capturable → el prelude lo retira
  como `cancelled` sin envenenar el frame ni a los demás worklets.

### 2. Firma con keyring cliente

- `SduiSig.kid` — identificador de clave incluido en el envelope
  firmado.
- `policy.trustedSigners`: `Record<kid, pubkey>` (rotación por kid;
  revocar = borrar la entrada) o lista de pubkeys pineadas. El chequeo
  (`checkTrustedSigner`) corre **tras** verificar la firma; kid que
  resuelve a otra clave = pin roto → `sdui.sig.untrusted`.
- Rechazo por defecto: `trustedSigners` declarado + envelope sin firma
  → `sdui.sig.absent` (stripping). Envelope firmado sin `VerifyFn`
  inyectado → `sdui.sig.unavailable`. `mode:"static"` bajo política de
  firma → rechazado (el IR plano no viaja firmado: downgrade cerrado).

### 3. Anti-replay firmado

- `envelope.seq` — contador monótono por documento (entero ≥ 0).
  `policy.lastSeq` definido ⇒ el doc DEBE traer `seq`; `seq <=
  lastSeq` → `sdui.env.rollback`. El consumidor persiste el último
  aceptado.
- `envelope.notAfter` — caducidad epoch-ms firmada; `now > notAfter` →
  `sdui.env.expired`. Reloj inyectable (`nowMs`) para determinismo.
- Ambos campos quedan **cubiertos por la firma** (viven en el
  envelope, no en `sig`): no se pueden cortar sin invalidarla.
- `manifestDigest` (FNV-1a) queda documentado como **negociación**,
  nunca autenticación — no es frontera de seguridad.

### 4. Mínimo privilegio por firmante (grants)

- `policy.grants: Record<kid|key, SignerGrants>`; firmante sin entrada
  bajo política activa → `sdui.grant.scope` (fail-closed).
- `SignerGrants` por clase de intent, cada una opcional:
  - `modules`: `"mod.cmd"` exacto o `"mod.*"` → `sdui.grant.module`.
  - `emit`: nombres exactos → `sdui.grant.emit`.
  - `send`: máquinas exactas → `sdui.grant.send`.
  - `nav`: prefijos de path/URL → `sdui.grant.nav`.
  - `hosts`: egreso de `module:http.request` — `host[:port]` exacto
    (case-insensitive) → `sdui.grant.hosts`. Credenciales `u@h` y URLs
    sin autoridad no cuelan.
- Egreso también a nivel transporte: `httpTransport(entry,
  {allowHosts})` rechaza antes de invocar el módulo
  (`sdui.http.host`/`sdui.http.url`) — defensa en profundidad: grant
  estático en validación + filtro dinámico en transporte.

## Qué NO cubre (límite honesto)

- Confianza del firmante: el keyring decide *quién* puede emitir; un
  firmante legítimo pero malicioso solo lo cortan los grants/cuotas.
- Sandbox real del worklet: los globals están ensombrecidos, pero el
  código sigue en el motor del proceso; la cuota CPU/memoria la pone
  el runtime nativo, no el JS.
- **Runner JS main-thread (web/desktop)**: el cuerpo de un worklet
  corre sin presupuesto de CPU fuera del contexto UI nativo — un
  `while(1)` dentro de una función literal legítima bloquea el runner
  cooperativo igual que cualquier JS de la app. La protección ahí es
  la firma + el form-check (nada se ejecuta al materializar); la cuota
  dura solo existe donde el host instala interrupt handler.
- `mode:"static"` no es verificable — bajo política se rechaza; sin
  política el cliente acepta explícitamente el downgrade.
- Revocación distribuida: el keyring es local; no hay CRL/OCSP — la
  rotación es borrar la entrada y republicar.

## Consecuencias

- `sdui sign` gana `--kid`; el envelope gana `seq`/`notAfter`
  opcionales (compat hacia atrás: ausentes = sin anti-replay exigido,
  la política decide).
- `VerifyFn` + `requireSig` siguen como alias planos de `policy`.
- Un intent fuera de concesión es diagnóstico en validación — el
  documento no monta, no "falla en ejecución".

## Verificación

- Unit: `test-sdui-security.test.ts` — 44 tests (keyring, stripping,
  downgrade, expired, rollback, las 5 clases de grant, cuota de src,
  forma literal vs IIFE/secuencia/invocación, globals ensombrecidos
  invocando la fn, allowlist con `u@h`, `host:port` literal,
  mayúsculas DNS).
- Paridad: `sdui-security.js` — 24 asserts en QuickJS y Hermes (par
  clone hermesc+hermes, ADR-0072).
- On-device API 35 (emulador, quickjs-ng):
  - Positivo: envelope `home@9` con `kid:"demo"`, `seq:9`, `notAfter` —
    política completa (keyring+grants+allowHosts), `worklet write #1`
    en el contexto UI, etag 304.
  - Worklet con `while(true)` literal (firmado, válido): dos
    `InternalError: interrupted` en `__uiwkTick`, el worklet muere
    removido y la app sigue al ~3% CPU con la UI respondiendo — antes
    del fix de unidad el mismo envelope producía ANR a los 5 s.
  - Worklet IIFE `(function(){while(1){}})()` (firmado): rechazado en
    validación con `sdui.worklet.form` sin evaluar una instrucción —
    antes del form-check el mismo envelope spineaba el hilo `elur-js`
    al materializar.
