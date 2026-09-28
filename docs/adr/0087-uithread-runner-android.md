# ADR-0087 — UIThreadRunner: segundo contexto QuickJS en el hilo de UI

Estado: aceptado (implementado en device — ver `docs/ESTADO.md`).
Implementa R6.2 del plan de remediación y cierra el hueco abierto de
ADR-0025 ("UIThreadRunner nativo pendiente"). No cambia el wire del
display list ni la ABI del bridge principal: añade un canal lateral
`ElurBridge.uiWorklet*` reportado como capability `uiWorklet`.

## Contexto

`WorkletRunner` (ADR-0025) corría solo sobre el hilo JS
(`MainThreadRunner`): cada tick re-evaluaba `wk.fn` en el contexto
principal y el write llegaba al View por el path normal
signal→effect→commit→apply. Eso tiene dos límites estructurales:

1. **Un busy-loop JS congela la animación.** Si el autor hace trabajo
   pesado síncrono en el hilo JS, ningún write llega — la UI se congela
   aunque el compositor podría seguir animando.
2. **Coste por frame.** Cada tick cruza señal→effect→reconciler→batch→
   apply para propiedades que Yoga ni siquiera ve (transform/opacity).

El vocabulario de estilos ya separa el subconjunto compositor
(`opacity`, `translateX/Y`, `scaleX/Y`, `rotate` — ADR-0024: no pasan
por Yoga). Sobre ese subconjunto, el write puede aplicarse al `View`
Android directamente sin tocar layout.

## Decisión

**Segundo `JSRuntime`/`JSContext` QuickJS-ng en el hilo de UI**
(`elurUiWorklet.cpp`). Todo su estado es thread-confined al hilo de UI:
los natives solo se invocan vía posts de `ElurUiWorklet.kt` — jamás cruza
al JsThread (el bridge principal lo tiene vedado, ADR-0026).

**Registry de bindings compositor** (`src/animations/uiBindings.ts`):
`signal → viewId → Set<propKey>`, poblado por el reconciler al montar un
binding `{kind:"signal"}` cuya clave está en `UI_STYLE_KEYS`. Cleanup por
`trackBinding` — cubre destroy del nodo y purga de fila reciclada. Vive
en `globalThis.__elurUiBinds`: reconciler y runner pueden venir de
bundles distintos (paridad) — un `Map` de módulo partiría el contrato.

**Contrato del spec** (`ElurBridge.uiWorkletStart(specJson)`):

```json
{ "id": "wk-N", "src": "(p)=>{ x.value = p*200; }",
  "capture": {"x": "s3"}, "timing": {…},
  "binds": {"s3": [[12, "translateX"]]}, "values": {"s3": 0} }
```

- `capture`: nombre local del worklet → nombre canónico de signal
  (`signalNameOf`). El worklet declara sus capturas; el runner no
  escanea closures.
- `binds`: del registry — solo props `UI_STYLE_KEYS`.
- `values`: snapshot main→UI en el momento del registro.

**Validación de captura** (`animations/captureCheck.ts`): el contrato
exige captura explícita — un identificador `X.value` en el `src` que no
está en `signals:{}` sería `undefined` en el contexto remoto (NaN
silencioso). El validador escanea el `src` por refs `X.value` sin AST,
excluye params y locales (`var/let/const/function`), y emite
diagnóstico por consola en dos puntos: `worklet()` (construcción) y
`toWorkletSpec()` (último punto antes del wire — cubre `Worklet`s
armados a mano). Es diagnóstico, no rechazo: la captura por closure era
legal en v1 y romperla es breaking. Limitación de motor: Hermes no
conserva la fuente de las funciones (`fn.toString()` → `[bytecode]`),
así que el escaneo runtime queda inerte allí — bajo Hermes la fuente
llega por `__src` estático (ADR-0088) y la validación ocurre en build.
La validación adicional de Capa 7 (linter) queda pendiente (ADR-0025).

**Hermes declara `uiWorklet`**: `elurBridgeHermes` expone los 4 métodos
JSI (`uiWorkletStart/Cancel/SyncSignal/Reset`) que reenvían al renderer
— el contexto UI es QuickJS siempre, sin importar el motor principal, y
los resultados vuelven por `__elur_uiwk` → `callHandlerWithString` →
JsThread stamped (canal ya compartido). Sin `__src` en el bundle el
spec llevaría `[bytecode]` y el register fallaría en el contexto UI —
la cap es honesta solo con bundles generados por `elur build`.

**Contexto UI**: el prelude evalúa `src` con proxies `Object.defineProperty(
value)` por nombre local → `__uiwkGet/__uiwkSet` C++ → mapa plano
nombre→valor compartido (igual que la Signal única en el contexto
principal). Cada `__uiwkSet` propaga a los `binds` por
`ElurUiWorklet.applyProp` JNI directo al `View` — sin tocar Yoga ni el
hilo JS. El tick loop es `__uiwkTick(nowMs)` conducido por
`Choreographer` en Kotlin.

**Sincronización bidireccional:**

- main→UI: `watch(signal → nativeSetSignal)` solo mientras haya worklets
  vivos que capturen esa signal — set "seed" que no re-propaga a views
  (el write ya viajó por el path normal).
- UI→main: al `done`, el result JSON trae `finals` (valor por signal
  capturada) y el runner los escribe en las Signal reales — el modelo
  queda consistente con lo que el usuario vio por última vez.

**Resultados** viajan por `__elur_uiwk` JSON `{id, status, finals?}`
entregado al JsThread como cualquier callback (`postToJs`). Entrega
tardía tras reset: `uiRunner` descarta por id desconocido — no revive
estado de una sesión muerta.

**Spring como driver paramétrico** (`kind:"spring"`): `spring(target,
to, cfg)` no recibe `src` de usuario — recibe una Signal directa. Si el
target tiene binds compositor, el runner emite un spec paramétrico:

```json
{ "id": "uiwk-N", "kind": "spring", "capture": {"s": "s3"},
  "binds": {"s3": [[12, "translateX"]]}, "values": {"s3": 0},
  "spring": {"to": 200, "stiffness": 90, "damping": 11, "mass": 1,
             "velocity": 0, "epsilon": 0.01} }
```

El prelude lo registra como entrada `{kind:"spring", x, v, lastT}` y la
física se ejecuta en `__uiwkTick` con el mismo semi-implicit Euler de
`runner.ts` (dt real del frame con clamp 64ms; reposo cuando
`|x-to|<eps && |v|<eps` clava `to` exacto y reporta `done`). Paridad
visual bit a bit con el MainThreadRunner; la única diferencia es qué
hilo integra. Cancel/tombstone/sync/reset reusan el contrato común.

**Scroll-worklets** (`kind:"scroll"`): `list.scrollFx` declara un
worklet conducido por el offset del RecyclerView — parallax, fade y
sticky headers que no despiertan el JsThread por evento de scroll.

- El reconciler registra `(listId, worklet)` en
  `animations/scrollWorklets.ts` (globalThis) al montar el nodo; el
  dispose del binding lo retira al destruir el nodo.
- El runner emite `{id, kind:"scroll", src, capture, binds, values,
  scroll:"__scroll_<listId>"}`. La fn recibe el offset en unidades
  lógicas como argumento (paralelo a `t` en animate).
- **Feed nativo**: `ElurListView.onScrolled` →
  `ElurUiWorklet.setSignalNow("__scroll_<id>", y)` directo en el hilo UI
  — el JsThread no participa en absoluto. Si no hay scroll-worklets
  suscritos es un map-set barato (no-op funcional).
- El prelude marca `dirty` las entradas suscritas a esa signal
  (`__uiwkScrollSubs`) y `setSignalNow` postea el frame solo si hubo
  dirty. `__uiwkHasActive` excluye scrolls idle — sin ese gating el
  Choreographer repostearía por siempre (dreno de batería).
- Nunca reportan `done`: viven hasta el destroy del nodo (cancel) o el
  reset de sesión. ScrollFx sin binds compositor no cruza — su trabajo
  sería invisible en UI.
- Convención de nombre `__scroll_<listId>` — el renderer no necesita
  saber del spec: el mismo canal sirve a toda lista nativa.

**Fallthrough deliberado**: `animate`/`spring` sin binds compositor
delega al `MainThreadRunner` — el mismo worklet corre donde haya canal;
`schedule` siempre delega (es scheduling puro sin escritura de signals).

**Excepción en `wk.fn` (divergencia intencional)**: el prelude captura
la excepción y reporta el worklet como `cancelled`. En `runner.ts` la
excepción propaga y congela el tick; en el contexto UI compartido una
excepción de un worklet no debe congelar a los demás — el contexto es
recurso escaso del host.

**Teardown**: `ElurRenderer.destroy()` → `uiWorkletReset` →
`nativeReset` limpia worklets/binds y `uiRunner.reset()` rechaza los
`finished` pendientes — nada del contexto UI sobrevive a la sesión.

## Alternativas descartadas

- **Animar en el hilo JS con writes directos**: no resuelve el caso
  central (busy-loop JS) — el tick sigue en el hilo congelado.
- **ValueAnimator/interpolador nativo declarativo** (sin contexto JS):
  cubre solo `wk` que sean mapeables a interpolador+propiedad; el
  contrato `worklet()` admite lógica arbitraria (ramas, múltiples
  signals). Re-evaluar `src` en un segundo contexto preserva el
  contrato tal cual.
- **Compartir el mismo `JSRuntime`** entre hilos: QuickJS no es
  thread-safe por contexto — exigiría lock alrededor de cada tick del
  hilo UI contra todo el trabajo del JsThread; elimina el beneficio.

## Consecuencias

- **Whitelist cerrado**: `UI_STYLE_KEYS` es la única fuente — ni el
  runner ni C++ aceptan propiedades fuera de ella. Ampliarla es un
  cambio de contrato (ADR nuevo): cada clave nueva debe confirmarse como
  no-Yoga en ambos backends.
- **Signal compartida en UI es plana por nombre**: dos signals distintas
  con el mismo nombre canónico no ocurre (`sN` es único por objeto) —
  invariante del registry de nombres.
- **View destruido / id reciclado**: `applyProp` consulta `views` del
  renderer y no-op si el id no existe — un write tardío a una fila
  reciclada se descarta por ausencia, no por validación.
- **`finished` resuelve solo al `done` nativo** — incluye espera del
  `finals` antes de resolver, para que el modelo refleje el estado
  visual final.
