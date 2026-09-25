# ADR-0067 — Sesión robusta: init idempotente, tokens de destroy, época con dueño y procedencia de build (U13)

**Estado**: aceptado · **Fecha**: 2025-09-24 · **Cierra**: U13

## Contexto

Un `am start` sobre la app viva creaba una **segunda task**: la
`MainActivity` vieja quedaba viva en background sin `onDestroy`, y dos
instancias compartían los globals del `.so` (`g_rt`, `g_ctx`,
`g_cesm_env`, árbol Yoga). El `nativeInit` de la nueva corría con el
runtime viejo vivo: `g_cesm_env` conservaba class-ids registrados en el
runtime anterior, `registerClasses` hacía early-return
(`ids.module != 0`), y `JS_NewObjectClass` recibía un id no registrado
→ SIGSEGV en `JS_SetPropertyStr` (reproducido).

Había además dos hazards simétricos y un fallo silencioso:

1. **Destroy tardío**: cuando la activity zombie moría, su
   `nativeDestroy` sin verificación tumbaría el runtime de la sesión
   nueva.
2. **Época sin dueño**: `JsThread.generation` es global a ambos bridges
   (dos `.so`, dos runtimes). Un `destroy` de QuickJS llamaba
   `JsThread.quit()` → `generation++` → invalidaba el trabajo estampado
   en vuelo de la sesión **Hermes** recién iniciada.
3. **Estado host estampado**: `setViewport`/`cesmSetEnabled` se postean
   antes de `init`; como `postStamped` capturaba la generación vieja y
   `beginSession()` la avanzaba en `init()`, ambos se descartaban —
   `g_vpW/g_vpH=0`, `density=1` → primer layout 0×0. Las apps
   continuas (`elurApp`) se autocuraban con el reporte tardío del
   container; una app event-driven quedaba en blanco permanente.
4. **Rejections mudas**: `void main()` de `elurStress.js` rechazaba sin
   handler (`mountSection` no pasaba `factories` → `list.renderItem
   'f0' sin factory registrada`) — sin tracker de promises el fallo era
   invisible: sesión viva, un solo frame, pantalla en blanco.

## Decisión

**`singleTask`** en el manifest: un segundo `am start` entrega a
`onNewIntent` de la instancia viva — asset/engine distinto →
`finish()+startActivity` (restart ordenado); igual → deep link o no-op.
La coexistencia de activities queda eliminada desde la raíz.

**Init idempotente (ambos `.so`)**: `nativeInit`/`init_runtime`
detectan globals vivos (`g_ctx || g_rt || g_renderer`) y corren
`teardown_runtime` antes de crear el runtime nuevo — cubre cualquier
orden residual de lifecycle que `singleTask` no alcance (proceso
compartido, restauración).

**Tokens de sesión**: `init` devuelve un token monotónico
(`sessionSeq`). `destroy(session)` corre en el JsThread y solo destruye
si `session == liveSession`; `session > liveSession` (destroy que llega
antes que su propio init) entra a `cancelledSessions` para no levantar
un runtime huérfano. `__elur_close` viaja dentro del guard — nunca
llega al runtime de otra sesión.

**Época con dueño**: `JsThread.beginSession()` devuelve la generación
nueva y el bridge la guarda como `sessionGen` (JsThread-confined) al
correr el runnable de init. `destroy` solo llama `quit()` cuando
`sessionGen == generation` — es decir, la sesión que muere aún posee la
época. Un destroy tardío de otro bridge (o de una sesión ya reemplazada)
no toca `generation`: su trabajo ya quedó invalidado por el
`beginSession` de la sesión nueva.

**Estado host sin sello**: `setViewport` y `cesmSetEnabled` van por
`JsThread.post` pelado — son globals de proceso (viewport de Yoga, flag
CESM), no estado del runtime, y deben llegar antes del primer layout.
El resto del trabajo de sesión sigue estampado (`postStamped` /
`postCoalesced`).

**Lifecycle gated**: `MainActivity.sessionAlive()` (token + `sessionSeq`
del bridge, aproximado en main; el guard autoritativo es el JsThread)
bloquea `__elur_suspend`/`__elur_resume`/`__elur_back`/deeplink/config
de una activity zombie. El callback de back se desregistra en
`onDestroy`.

**Rejections visibles**: `JS_SetHostPromiseRejectionTracker` loguea la
razón y el stack de toda promise rechazada sin handler
(`is_handled=false`; el re-disparo con handler tardío se ignora). Sin
él, cualquier `void promise` era un pozo sin fondo.

**Procedencia de build**: `gen-manifest.mjs` emite por build un
`build.fingerprint` (sha256 del conjunto de assets) y `git` sha.
`ElurManifest.verify` (Kotlin puro, testeable en JVM) comprueba sha256
de los assets cargados y `dlAbi` contra el decoder antes de iniciar la
sesión; el `engine ready` reporta `fp=<fingerprint>` para correlacionar
sesión↔build. En release el manifiesto es obligatorio y los `.hbc`
faltantes fallan explícito (sin fallback silencioso a source); en debug
solo advierte, para no romper el dev loop de `appAsset` custom.
Toda la superficie dev — extras `engine`/`appAsset`/toggles, prefs
persistidos y lectura de `/data/local/tmp` — existe solo bajo
`BuildConfig.DEBUG`: release fija engine/asset/perfil.

**Fix del suite**: `tests/device/stress.ts` pasaba `keyFns` pero no
`factories` a `createReconciler` — el `repeat` con `render:` exige la
factory registrada; el throw dentro de `main()` moría sin rastro hasta
que el tracker lo expuso.

## Verificación

- `elurStress.js` corre la suite completa on-device (START → DONE,
  todos los escenarios logueados).
- Feed nativo (`elurApp.js`) renderiza con lista RecyclerView, fps y
  updates vivos tras cold start y tras switches.
- 8+ transiciones QuickJS↔Hermes y restarts mismo-engine en el mismo
  pid — cero SIGSEGV/SIGABRT, destroys tardíos ordenados
  (`engine ready` del nuevo antes del `destroy` del viejo, sin efecto).
- Segundo `am start` reusa la task (`onNewIntent`), una sola
  `MainActivity` en dumpsys.
- `typecheck`, 444 unit, 38 parity, tests JVM del verificador de
  manifiesto — todo verde.

## Consecuencias

- La frontera de sesión es dual: token (qué sesión destruye) + época con
  dueño (cuándo se invalida trabajo). Ninguna sola cubre el caso de dos
  `.so` compartiendo un `JsThread`.
- Todo `post` a JNI decide su clase: frontera estructural (`init`,
  `destroy`, estado host proceso-global) sin sello; trabajo de sesión
  estampado; eventos continuos coalesced.
- Un asset de app nuevo debe entrar al manifiesto vía `gen-manifest.mjs`
  — en release un asset fuera del manifiesto no inicia.
