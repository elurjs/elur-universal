# ADR-0065 — Runtime de sesión: suspend real, epochs estampados, ready/failed y teardown ordenado (U11)

**Estado**: aceptado · **Fecha**: 2025-09-23 · **Cierra**: U11

## Contexto

La sesión declarada no equivalía a un contrato de ejecución. Cuatro
brechas concretas:

1. **Suspend nominal**: `suspend()` ponía un enum a `"suspended"` pero
   el frame source seguía vivo — `__elur_frame` ejecutaba los callbacks
   de worklets y flushaba ops en background, y el runner seguía pidiendo
   vsyncs al Choreographer.
2. **Trabajo sin época**: `JsThread.generation`/`postStamped` existían,
   pero los bridges encolaban con `post()`/`postCoalesced()` pelados —
   un callback encolado antes de un restart podía entrar al runtime de
   la sesión siguiente.
3. **Readiness fingido**: `nativeInit` devolvía `void` — un eval
   fallido era un log y una pantalla en blanco muda; el host no podía
   distinguir ready de failed.
4. **Teardown ordenado ausente**: `nativeDestroy` hacía
   `JS_FreeContext` + `JS_FreeRuntime` directos. quickjs-ng aborta si
   `gc_obj_list` no está vacía — y había una fuga real:
   `installElurSharedMemory` pasaba `JS_GetGlobalObject(ctx)` inline a
   `JS_SetPropertyStr` (que toma `JSValueConst` y **no consume** la
   referencia), dejando el global object con refcount>0 para siempre.
   Además los class-ids de CESM viven por runtime pero el `Env` era
   estático entre sesiones — un reinit reutilizaba ids del runtime
   muerto (`registerClasses` hacía early-return sobre `ids.module != 0`).

## Decisión

**Suspend real en el host JS** (`src/backends/android/index.ts`):
`emit()` y el runner de worklets pasan por `scheduleFrame()`, que no se
invoca en `suspended`. Un `__elur_frame` que llega suspendido se consume
sin ejecutar cbs ni flush — `frameCbs` y `pending` quedan aparcados y el
frame source se detiene (nadie re-pide el vsync). `resume()` rearma el
frame — el trabajo aparcado sale por la frontera de frame normal, no por
un bypass.

**Epochs en todo el trabajo de sesión**: `init`/`destroy` van sin sello
(son la frontera estructural — `quit()` ya bump-ea `generation` y un
destroy estampado se auto-descartaría). Todo lo demás — handlers,
strings, acks — va por `postStamped` y comprueba `gen == generation`
antes de tocar JNI. Un callback de la sesión N no puede entrar al
runtime de la sesión N+1.

**Ready/failed real**: `nativeInit` (ambos engines, source y bytecode)
devuelve `jboolean` — `false` si el eval de signals o del bundle lanzó.
Kotlin lo propaga a main como `onReady(Boolean)`; el renderer muestra
un mensaje de fallo en vez de pantalla en blanco, y el log emite
`[elur] engine ready|FAILED (engine=… asset=…)`.

**Teardown ordenado** (`nativeDestroy`): `drain_jobs()` →
`JS_FreeContext` → `JS_RunGC` → `JS_FreeRuntime`. Los jobs pendientes se
ejecutan antes de soltar el contexto (retienen JSValues), el GC explícito
rompe los ciclos que el refcount no alcanza (handlers autorreferenciados,
closures de signals), y `gc_obj_list` llega vacía al `JS_FreeRuntime`.
La fuga del global en `installElurSharedMemory` se corrige liberando la
referencia tras `JS_SetPropertyStr`. `g_cesm_env` se resetea en destroy —
sus class-ids son por-runtime y no pueden cruzar la frontera de sesión.
`drain_jobs()` además reporta retornos `<0` (job lanzó) en vez de
tragar la excepción.

## TCK (Technology Compatibility Kit)

`tests/tck/entry.ts` es el corpus del contrato de sesión — 21 checks que
corren **en el host real** (`appAsset=elurTck.js` vía intent extra) y en
los CLIs (`bun cli/run-tck.mjs`), idénticos en QuickJS-ng y Hermes:

- Unicode end-to-end (emoji, CJK) en strings y envelopes.
- Errores: handler que lanza no mata la sesión.
- `suspend()` → cero actividad JS (frame source detenido, no
  diferido); `resume()` → exactamente un commit con el trabajo aparcado.
- Coalescencia, close, `droppedAfterClose`, cleanup de globals.
- Reinit: métricas frescas, handlers re-bound, sesión vieja muerta.
- Microtasks drenados por el host.

Resultado: `TCK-END passed=21 failed=0` en qjs-CLI, hermes-CLI,
on-device QuickJS y on-device Hermes.

## Verificación on-device

- Switch de engine QuickJS→Hermes y Hermes→QuickJS, 4 reinicios en el
  mismo pid, cero `SIGABRT` — la aserción `gc_obj_list` no reaparece.
- Suspend real: `input keyevent KEYCODE_APP_SWITCH` → home → **0
  actividad JS en 3 s**; resume → frames reanudados.
- vitest 442/442 · parity 38/38 (qjs+hermes) · TCK 21/21 ×4 lanes.

## Consecuencias

- El TCK es el estándar de conformidad de sesión: todo backend nuevo
  debe pasarlo en el host, no solo en CLI.
- `nativeInit` → `Boolean` es contrato JNI nuevo en ambos engines.
- Regla de recurso: toda `JS_GetXxx` que devuelve `JSValue` (no
  `JSValueConst`) debe liberarse — el assert de `JS_FreeRuntime` lo hace
  exigible, no opcional.
