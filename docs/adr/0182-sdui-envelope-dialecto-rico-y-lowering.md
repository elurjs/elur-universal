# ADR-0182: SDUI — envelope versionado, dialecto rico y lowering compartido

Fecha: 2026-10-14 · Estado: aceptado (núcleo, manifiestos, lowering
estático, función gateway y firma del envelope implementados; servicio
gateway, downlevelers y verificación por módulo host pendientes)

## Contexto

`docs/PENDIENTES.md` §11 registra la tensión SDUI ↔ rechazo estricto:
`createReconciler` exige `irVersion === IR_VERSION` (correcto para
bundles dentro del APK, inoperante servidor→flota heterogénea). El
documento de diseño `SDUI.md` (workspace, fuera del repo) propone la
arquitectura agente-compilador: documento IR rico versionado que se
verifica contra oráculos y se baja al perfil del cliente en un gateway.

La propiedad que hace ejecutable la propuesta sin relajar §7.5: el
dialecto rico **baja a `IRDocument` estándar antes del reconciler** —
`createReconciler` nunca ve `when`/`switch`/expression-AST. Un único
evaluador DOM-free corre en el cliente (al montar, conservando
reactividad) y, cuando exista, en el gateway (evaluación única a IR
estático para perfiles antiguos).

## Decisión

### Contrato nuevo: `SDUI_VERSION`

`src/sdui/envelope.ts` define `SDUI_VERSION = 1` y el tipo
`SduiEnvelope`: `{sdui, doc:{root:RichNode, handlers?}, signals?,
requires?, profile?, etag?, ttl?}`. Es un formato independiente del IR:
el lowering emite `IRDocument` al `IR_VERSION` vigente, por lo que
**`IR_VERSION` no bumpa** — el wire entre lowering y reconciler es el
contrato IR de siempre, ya versionado. Cambios incompatibles al envelope
o al vocabulario del dialecto bumpan `SDUI_VERSION` (misma disciplina:
ADR + bump).

Restricción heredada de ADR-0037 que el envelope impone a los autores
remotos: un documento **no puede declarar `kind:"js"`** — las funciones
no serializan. Los handlers remotos son `do`-blocks (intents como dato)
o descriptores `command`; el cliente materializa las closures al montar
desde el evaluador local.

### Expression-AST cerrado y total (`src/sdui/expr.ts`)

Vocabulario: literales, `ref`, `not`, `and`, `or`, `eq`, `neq`,
`lt`/`lte`/`gt`/`gte`, `add`/`sub`/`mul`/`div`/`mod`, `concat`, `if`,
`get`, `len`. Sin bucles, sin IO, sin `Date`/`random` — total y
determinista: `evalExpr` **nunca lanza**; errores de tipo producen
`null` y `ref` desconocido produce `null` (la validación estática lo
reporta antes). Límites estructurales: profundidad ≤ 24, ≤ 256 nodos —
`validateExpr` los exige estático, `evalExpr` los defiende en runtime.

`{ref:"result"}` lee el resultado del último intent `module` dentro de
un `do`-block (scope local de la invocación).

### `when`/`switch` — montado pero oculto, no destruido

Los wrappers son claves sobre objetos de nodo, no `IRNodeType` nuevos
(`switch` ya es el widget toggle):

- `{when: expr, then: nodo}` → el nodo bajado con `style.display`
  ligado a un computed derivado: `cond ? displayOriginal|"flex" : "none"`.
  El sub-árbol queda montado (conserva estado, coste cero en toggle) y
  reacciona a patches de signal sin re-enviar el documento.
- `{when: expr, then: n, else: n}` y `{switch: expr, cases, default?}`
  → wrapper `column` con cada rama ligada a su guardia. Es transparente
  porque Yoga ignora hijos `display:none`; documentado: solo una rama
  es visible a la vez.

La semántica elegida es **ocultar, no destruir** — deliberada:
destruir/recrear perdería estado local y obligaría a re-montar
sub-árboles por cada patch de signal. El coste es memoria de los
sub-árboles ocultos, acotado por el tamaño del documento.

### Intents (`do`-blocks, `src/sdui/intents.ts`)

`{module:"mod.cmd", args?, as?}` — invocación async al runtime de
módulos; resultado disponible como `ref:"result"` y en `set from:"result"`.
`{set:"sig", value?:expr, from?:"result"}` — escritura de signal.
`{emit:"name", args?}` — acción del registry de la app.
`{nav:"/path"|{path,params?}}` — navegación por callback inyectado.

Ejecución secuencial con `await`; un `module` que falla hace
`warnOnce` y **aborta el resto de la secuencia** (un `set` con un
resultado fallido sería escritura falsa). Target desconocido:
`warnOnce` + continuar — el documento no tumba la app.

### El lowering pass único (`src/sdui/lower.ts`)

`lowerDocument(rich, deps)` DOM-free `RichNode → {IRDocument, signals,
handlers}`: materializa `computed` derivados en el mapa de signals,
`{expr}` en text/props/style → bindings `kind:"signal"` apuntando al
derivado, `do`-blocks → closures en el registry de handlers +
descriptor `command`/`js` local en `IRDocument.handlers`.

Detalle de contrato corregido en implementación: los bindings se emiten
con `kind:"signal"`, no `"computed"` — los paths de suscripción de
props/style del reconciler solo resuelven `signal`; el derivado ya ES
un signal en el mapa (`computed` es solo la procedencia semántica).

`mode` del lowering:

- **`"live"`** (default, cliente): `when`/`switch` → sub-árboles
  montados con `display` ligado a derivados — reaccionan a patches.
- **`"static"`** (gateway): evalúa condicionales y `{expr}` **una vez**
  con las signals iniciales y emite IR plano — sin wrappers, sin
  derivadas, sin bindings. Regla honesta: el gateway solo resuelve lo
  que conoce (signals iniciales del envelope); una condición que
  depende de estado que no tiene se rechaza server-side o exige perfil
  con dialecto — nunca se adivina. Los `do`-blocks siguen
  materializándose en el cliente (no hay dispatch `kind:"command"`
  separado del registry hoy).

La paridad del evaluador se certifica en el carril `tests/parity`
(qjs + Hermes + unit en V8).

### Manifiestos declarativos (`src/sdui/manifest.ts`)

`SduiManifest` — la superficie de cómputo contra la que compila el
agente: `{modules: {name: {commands, permissions?, platforms?}},
actions: {name: {args?}}, nav: string[]}`.

- `manifestFromDefs(defs, {actions, nav})` lo **genera** desde los
  `NativeModuleDef` normativos — las signaturas `CommandSpec.input`/
  `output` se reusan tal cual (fuente única de verdad; nada de
  duplicar declaraciones a mano).
- `checkIntentManifest` autoriza cada intent del documento:
  `module:"mod.cmd"` debe existir con sus `input` declarados,
  `emit:"name"` en `actions`, `nav` en `nav`. Fuera del manifiesto →
  diagnóstico `intent-auth` **antes de publicar**, no en runtime.
- `checkSpecValue` valida args literales contra el DSL de tipos ya
  existente (`parseSpecType` — `string|number|boolean|bytes`, uniones
  literales, `?`/`|null`, `[]`, refs nombradas).
- `validateEnvelope(env, {manifest, platform})` los integra: sin
  manifiesto + `do`-blocks → info `sdui.manifest.absent` (los intents
  quedan sin verificar); con `platform` → cada `type`/`prop` se contrasta
  contra `ELEMENT_CATALOG`/`PROPS_CAPABILITY` de esa plataforma
  (`—`/`no` → error `capability`, `approx` → warn, `exact` → pasa).

### El gateway como función pura (`src/sdui/gateway.ts`)

`serveEnvelope(env, profile, {manifest})` — política sin IO: el
servidor que la use la envuelve. `SduiProfile = {platform, ir, sdui?,
manifest?}`: lo que el handshake publica. `versions()` del host ya
reporta `platform` y `sdui` (este último por `opts.sdui` del
composition root — patrón `engine`, declarado nunca inferido);
`manifest` es el digest de la superficie negociada.
`profileFromRuntime(descriptor, {manifest})` es el glue DOM-free que
convierte el descriptor en perfil — `platform` fuera de
`CAPABILITY_PLATFORMS` (sin columna en la matriz) → `null` +
diagnóstico `sdui.profile.platform`, nunca una plataforma inventada.
Si el digest declarado difiere del manifiesto de autorización → warn
`sdui.gateway.manifest` (no es rechazo: el doc ya validó, pero un
intent puede resolver contra un comando distinto en el cliente).

- **`sdui === SDUI_VERSION` → `live`**: el envelope viaja y el cliente
  baja el dialecto en `mountEnvelope`.
- **`sdui` ausente + `ir === IR_VERSION` → `static`**: evaluación única
  a IR plano. **Restricción de wire honesta**: los `do`-blocks no
  pueden servirse — las closures materializadas no serializan y
  `HandlerDescriptor` no lleva payload (campo aditivo en IR exigiría
  ADR+bump). Doc con intents + perfil plano → `sdui.gateway.intents`.
  `events:{handler:"name"}` sí pasan — resuelven en el registry del
  cliente por el patrón de siempre.
- **`ir < IR_VERSION` → `static` + cadena de downlevelers**
  (`src/sdui/downlevel.ts`): el IR plano ya bajado se transforma por
  escalones `STEPS[to]`; escalón ausente → `sdui.downlevel.missing`,
  `ir` futuro → `sdui.gateway.version` (upgrade del servidor, no de
  downlevel). Un perfil con `sdui` + `ir` viejo también sirve
  static+downlevel — live exige ambas versiones porque el lowering
  emite IR vigente (un cliente que quiera conservar reactividad en IR
  viejo puede bajar por su cuenta: `downlevelDocument` es exportada).
- **Escalón 10→9 (ADR-0127)** — hornéa herencia tipográfica y shorthand
  `flex`: las claves heredables se copian dentro del style propio de
  cada nodo `TEXT_BEARING` — literal **o binding** (`{kind:"signal"}`
  se suscribe igual en v9; la propagación en v10 también es por
  binding). `renderItem` template IRNode se recorre con el contexto
  del nodo lista; factory `"f<N>"` → warn `sdui.downlevel.factory`
  (closure runtime no horneable — en docs remotos no debería aparecer).
  La semántica es fuente única: `src/style/textInherit.ts`
  (`TEXT_INHERITED_KEYS`, `TEXT_BEARING`, `expandFlex`) la comparten
  reconciler y downleveler.
- **Cadena completa IR_VERSION→1** — cada escalón se reconstruyó del
  ADR de su bump: 9→8 retira `list.materialization` (ADR-0056), 8→7
  retira las claves de transform del compositor (ADR-0038), 7→6
  rechaza `renderItem:"f<N>"` (ADR-0037), 6→5 retira `list.virtual`
  (ADR-0033), 5→4 retira `list.poolSize` (ADR-0031), 4→3 rechaza
  bindings de style y retira el vocabulario nuevo (ADR-0024), 3→2
  retira props/`select` de text-input (ADR-0021), 2→1 rechaza
  `renderItem` no-IRNode (ADR-0014). `ir<1` → `sdui.downlevel.version`.
  Regla de continuidad: todo bump futuro de `IR_VERSION` exige su
  escalón en `STEPS` — la cadena nunca se corta por omisión.

`fallback` por nodo (`RichNode.fallback`): el agente declara el
sub-árbol alternativo; `applyPlatformFallbacks` lo sustituye cuando el
`type` no tiene materialización (`—`) en la plataforma del perfil —
antes de validar y en ambos modos. Sin `fallback` declarado la matriz
reporta el error `capability` — nunca sustitución inventada.

`manifestDigest(manifest)` — FNV-1a hex8 sobre `canonicalJson`; viaja
en el handshake (`profile.manifest`) para que gateway y cliente
comparen superficie de comandos/acciones sin listarla entera.

### Firma del envelope (`src/sdui/sign.ts`)

Un documento remoto es una frontera de confianza: sin firma, SDUI es
RCE de diseño. Decisión: **ed25519 con verificación inyectada**.

- `sig` es **objeto** `{alg:"ed25519", key, sig}` (campos base64url,
  consistencia JWK — `key` es la `x` pública; permite keyring futuro).
- Lo firmado es `canonicalJson(envelope − sig)` — claves ordenadas
  recursivamente, sin espacios; el mismo canon que `manifestDigest`.
- `verifyEnvelopeSignature(env, verify)` es paso **async separado**:
  `VerifyFn` la inyecta el llamador — node:crypto en el CLI/servidor
  (`sdui keygen|sign`, `--require-sig --pubkey`); en motores embebidos
  (sin WebCrypto) va el comando de módulo host `crypto.verify`:
  `cryptoModuleDef` (src/sdui/cryptoModule.ts) declara
  `verify{payload,sig,key}→{ok}` y `moduleVerifier(entry)` fabrica el
  `VerifyFn` sobre el handle negociado — sentinel/invoke fallida →
  inválida, nunca un pase por error de transporte.
  `verifyEnvelopeViaModule(env)` es el camino seguro en una llamada
  (resolveModule ambient → moduleVerifier → verify; sin módulo
  negociado → `sdui.sig.unavailable`, fail-closed). `cryptoModuleDef`
  se **auto-declara por import** (`declareModule` en cryptoModule.ts,
  ADR-0100): montar la capa SDUI negocia `crypto` como optional sin
  wiring manual. **Bindings host**:
  `ElurCryptoModule.kt` (Android) y `elur_crypto_module.cpp` (Linux,
  OpenSSL EVP Ed25519 — el build localiza `libcrypto` por pkg-config
  y define `ELUR_HAVE_CRYPTO`; sin él el módulo no se registra, nunca
  un comando mudo).
- **Android — la capacidad es del provider, no del API**: medido
  on-device (emulador sdk_gphone API 35 vs Xiaomi API 36) — el
  Conscrypt es módulo Mainline/APEX (se actualiza vía Play) y un build
  puede no implementar EdDSA: `getInstance("Ed25519")` sin provider
  resolvía a `AndroidKeyStore` (factory solo-keystore →
  `InvalidKeySpecException` en X509) y tras iterar la cadena **ningún
  provider completaba la ruta** (`AndroidOpenSSL` incluido:
  `NoSuchAlgorithmException`). El registro usa
  `ElurCryptoModule.isSupported()` — probe real de la ruta completa
  (X509 + initVerify + verify sobre la clave pública del RFC 8032
  TEST 1, firma cero): sin provider que la recorra, el hello no lista
  `crypto` y el def negocia `unavailable` — nunca un módulo anunciado
  que siempre responde `ok:false`. En 24–32 el probe es false por
  `SDK_INT` antes de tocar providers; la vía
  `net.i2p.crypto:eddsa` queda documentada para cubrir APIs/builds sin
  EdDSA cuando haya consumidor.
- `validateEnvelope({requireSig:true})` chequea presencia/forma
  (`sdui.sig.absent|shape|alg`); la verificación criptográfica la
  exige el llamador antes de montar/servir — un `VerifyFn` que lanza
  produce `sdui.sig.invalid`, nunca propagación.
- Descartado HMAC: exige el secreto en cada cliente (un cliente
  comprometido = firma falsificable); ed25519 deja la privada solo en
  el servidor.

### El oráculo de layout del bucle (`src/sdui/oracle.ts`)

P2 exige que el agente verifique contra un oráculo antes de publicar.
Decisión: **el Yoga vendored del host como oráculo headless**
(`native/layout-oracle`, ADR-0107) — el MISMO código C++ y la misma
tabla `applyStyleProp` (ADR-0174) que ejecutan Android/Linux, no la
aproximación del browser. `irToOracleInput` convierte el IRDocument
bajado a líneas `node <id> <padre> <k=v>` + `layout <root> <w> <h>`;
los bindings se resuelven al valor vigente de la signal (el estado
inicial del documento), `display:none` viaja y Yoga le da 0×0 — el
mismo contrato «montado pero oculto» de `when`.

Límite honesto: el oráculo no tiene fuentes — el host remide las
vistas hoja con métricas de plataforma (`requestLeafRemeasure`). Los
`text` llevan `measure=<w>x<h>x<lineH>` con una **estimación
documentada** (avance ≈ 0.52em, lineH ≈ 1.25×fontSize, wrap por
líneas enteras, `maxLines`); el rect sale marcado `est:true` — guía,
no certificación. Widgets sin tamaño explícito
(`switch`/`slider`/`text-input`/`image`/`platform-view`) producen
`sdui.oracle.unmeasured` — el oráculo no inventa métricas de
plataforma.

Reglas deterministas sobre rects (clase `layout`/`a11y` del
diagnóstico): `sdui.layout.overflow` (error — desborde del viewport),
`sdui.layout.overlap` (warn — hermanos visibles solapados),
`sdui.layout.zero-size`, `sdui.a11y.touch-target` (<44pt),
`sdui.a11y.label` (interactivo accesible sin nombre — un descendiente
con texto da nombre, no falso positivo), `sdui.a11y.legibility`
(fontSize<12).

### Carriles del CLI y MCP

`elur sdui render|inspect|trace|parity|mcp`:

- `render <env> --viewport WxH` → rects NDJSON por nodo (`est` marca
  medida estimada); `inspect` añade detalle de nodo + todas las reglas.
- `trace` → los DisplayOp que emitiría el reconciler real al montar
  (sink grabador; `--json` un op por línea, si no resumen por op).
- `parity <env> [--platforms a,b]` → el mismo envelope bajo el perfil
  de cada plataforma (`serveEnvelope` aplica los fallbacks — la
  sustitución que vería ese cliente), render por el oráculo y diff
  por id de nodo: divergencia estructural (`sdui.parity.structure`)
  vs divergencia geométrica (`sdui.parity.rect` >tol). La paridad
  real web↔dispositivo sigue siendo `cli/visual-parity.mjs` — este
  carril es la pre-verificación determinista del documento.
- `mcp` → servidor MCP mínimo (JSON-RPC 2.0 stdio, protocolo
  2024-11-05, sin dependencias) con tools `sdui_catalog`,
  `sdui_validate`, `sdui_lower`, `sdui_render`, `sdui_inspect` — el
  agente compila contra las mismas funciones que el CLI.
- `gateway --port` → el gateway como proceso: `POST /serve
  {envelope, profile}` envuelve la función pura — el perfil viaja
  en la petición (un perfil inventado serviría el doc a un cliente
  que no lo monta), `--require-sig --pubkey` verifica antes de
  servir; 200 payload | 409 rechazo de negociación | 400
  envelope/política | **304 sin cuerpo** cuando `req.etag`
  coincide con `envelope.etag` (validador condicional — el tag lo
  emite el documento y viaja firmado; nunca se inventa en la
  petición). Verificado: `ir=9` → `mode:static` con
  `irVersion:9` por la ruta HTTP real (el downleveler corre);
  `etag` vigente → 304, etag viejo → 200 (on-device:
  `notModified` en la revalidación del consumidor).
- **Caché `etag`/`ttl`** — `etag` es el validador opaco del
  documento; `ttl` son los segundos de frescura desde el fetch
  (`envelopeFresh`). Ausente/≤0 → siempre revalidar. La cache la
  posee el consumidor: `fetchServed` devuelve `notModified` y
  `materializeServed` rechaza montarla sin payload — un 304 sin
  copia es `sdui.client.notModified`, nunca un documento vacío.
  Restore: copia vencida → revalidar antes de montar.

### Worklets y transiciones como dato (ADR-0165)

La única lógica que viaja en el documento es la forma serializable
diseñada para el wire — `WorkletSpec{src,capture,cesm,release}` y
`TransitionDef` (nunca un closure):

- `doc.worklets`: `Record<nombre, spec>`. El cliente materializa a
  `Worklet` al montar: `src` evalúa a función con los nombres locales
  de `capture` ligados por parámetro a las Signal del envelope (mismo
  contrato que el contexto UI, que los inyecta por nombre). Captura a
  signal no declarada → `sdui.worklet.signal`; `src` que no evalúa →
  `sdui.worklet.src`; referencia desconocida → `sdui.worklet.unknown`
  (rechazo de validación). El `src` es código firmado: la firma del
  envelope lo cubre igual que al árbol — un doc sin `sig` bajo
  política `requireSig` no puede inyectar lógica.
- Marcadores por nombre en el dialecto: `list.scrollFx`/`list.rowFx`
  y `node.dragFx` aceptan `"nombre"` | `{worklet:"nombre"}` (también
  un marcador `Worklet` resuelto para composición local). En modo
  `static` (gateway) se omiten con `sdui.worklet.static` — el IR plano
  no ejecuta worklets.
- `doc.transitions`: `Record<nombre, TransitionDef>` — `mountEnvelope`
  las registra en el registry del router (`registerTransition`); el
  intent `nav` las referencia con `transition:"nombre"` →
  `ctx.nav(path, params, {transition:{kind:"custom",name}})`. Nombre
  desconocido en el consumidor → `system` + warnOnce (regla ADR-0165).
- Degradación por host: sin cap `uiWorklet` el runner cae al hilo
  principal (misma semántica, sin el canal por frame). Verificado
  on-device (API 35): `scrollFx` del doc materializado → spec
  `kind:"scroll"` al contexto UI → feed `__scroll_<id>` desde
  `onScrolled` → `opacity` de la franja conduce el scroll sin tocar
  el JsThread (pixel-verificado ~0.85 al offset real).

### Statecharts planos como dato (§P3b+)

`doc.machines`: `Record<nombre, {initial, states:{s:{on:{ev:target|
{target,cond?,do?}}}}}>` — máquinas de estados FINITAS PLANAS (sin
jerarquía, paralelos ni historia: el vocabulario cubre flujos de UI
servidos, no SCXML). Cada máquina materializa una **signal homónima**
con el estado vigente — `switch`/`when`/`{expr:{ref}}` y `set` la ven
como cualquier signal del envelope. El intent `{send:{machine,event}}`
aplica la transición del estado vigente: `cond` es un Expr del dialecto
(total, acotado) que funciona como guarda; `do` encadena intents del
mismo evaluador (con cota 16 de encadenamiento — cadenas
autoalimentadas cortan con aviso). Fallo cerrado en esquema:
`initial`/destino fuera de `states` → `sdui.machine.{initial,target}`;
colisión con signal → `sdui.machine.collision`; `send` a máquina no
declarada → `sdui.intent.send`; evento que ningún estado maneja →
`sdui.machine.event`; fuera de `manifest.machines` → intent-auth.
Runtime: `send` a evento sin transición vigente o con guarda falsa →
warnOnce, sin cambio de estado. Verificado on-device (API 35):
press → `observando→midiendo→publicado` con `do` encadenado
escribiendo otra signal — el `switch` sobre la máquina reconduce sin
remontar.

### Fuera de alcance (explícito)

`each` **decidido**: el mecanismo de listas del dialecto es
`list.{items,fields,renderItem}` — plantilla de fila serializable que
baja recursiva con contexto de campos (`{expr:{ref:"campo"}}` →
binding `signal:"campo"` contra `fields` del item; `when`/`switch` en
fila → `sdui.template.wrapper`; factory string se preserva). No hay
directiva de iteración en el wire — el iterable es la signal + los
ops `list-*` del contrato (ADR-0138). Verificado on-device:
`list-update`/`list-splice` vivos por intents `set`.

**Adaptador A2UI (§P3b+) — implementado** (`src/sdui/a2ui.ts`,
consumidor: la propia `sdui-demo`): renderer del protocolo A2UI
v0.9 (Google) — stream JSONL transport-agnostic que traduce los
cuatro mensajes server→client (`createSurface`/`updateComponents`/
`updateDataModel`/`deleteSurface`) a envelopes SDUI del mismo
pipeline (`validateEnvelope` + `mountEnvelope`), no a un IR paralelo.
Reglas honestas: el data model se materializa en signals por JSON
Pointer (RFC 6901, paths relativos en templates = campos de fila);
`ChildList` con template baja a `list.{items,fields,renderItem}`
(idem `each` arriba); `action.event` → intent `emit` `a2ui.action`
con el contexto ya resuelto a valores; `action.functionCall` →
`a2ui.function` (el host decide si ejecuta — nunca `eval`); inputs
(TextField/CheckBox/Slider) escriben su signal (two-way del spec).
Subconjunto soportado del catálogo básico: Text/Image/Icon/Divider/
Row/Column/Card/Button/CheckBox/TextField/Slider/List. Sin mapeo
honesto → `sdui.a2ui.component` (Video/AudioPlayer/Tabs/Modal/
DateTimeInput/ChoicePicker quedan declarados, no silenciados).
Función del catálogo soportada: `formatString` (interpolación
`${path}`); el resto → `sdui.a2ui.function`. Root obligatorio id
`"root"`; updates progresivos por `surfaceId`; `updateDataModel`
soporta upsert y delete (`value` ausente). Verificado on-device
(API 35, 2026-10-15): stream embebido → surface `agente` montado
como segunda raíz → `${/agente/nombre}` interpolado → press →
`a2ui.action {"name":"confirmar","surface":"agente","cid":"a-42"}`.
Paridad qjs+hermes 12/12 (`tests/parity/sdui-a2ui.js`).
`Binding.kind:"expression"` **rechazado**: el
lowering emite `kind:"computed"` ya existente; el AST no entra al IR.

## Alternativas descartadas

- **Dialecto como IRNodeType / Binding nuevos**: contaminaría el IR con
  construcciones que el reconciler no entiende y exigiría bump con
  lectores viejos incapaces de ignorarlas semánticamente.
- **`when` = destroy/recreate**: pierde estado local y convierte cada
  toggle en re-montaje.
- **Expression strings parseadas**: vuelven el lenguaje analizable
  solo con un parser propio; el AST JSON se valida estructuralmente.

## Consecuencias

- `SDUI_VERSION` entra al set de versiones normativas; el envelope es
  contrato público.
- Un documento remoto malformado produce diagnósticos, nunca un throw
  tardío en el reconciler.
- `manifestFromDefs` convierte los `NativeModuleDef` en la superficie
  declarativa que viaja al agente/gateway — el `elur.plugin.json`
  generado y este manifiesto derivan del mismo def normativo.
- Tests: `tests/unit/test-sdui-{expr,lower,intents,manifest,static,
  gateway,sign,downlevel,oracle}.test.ts` + `tests/parity/sdui-{expr,
  lower,manifest,gateway,sign,downlevel,oracle}.js` (mismo corpus,
  tres motores). `tests/tck/crypto.ts` certifica `crypto.verify`
  on-device **en ambas ramas de capacidad**: presente ⇒ verifica —
  **8/8 en QuickJS y 8/8 en Hermes** (Xiaomi 25100RA69G, API 36,
  2026-10-14 — negotiate, ambient resolve, VerifyFn, invoke directo,
  envelope válido y tres alteraciones → `sdui.sig.invalid`); ausente
  ⇒ fail-closed — **4/4 en ambos motores** (emulador sdk_gphone
  x86_64 API 35, 2026-10-14 — Conscrypt sin EdDSA → el probe
  `isSupported()` no lo registra, negotiate devuelve sentinel
  `capability`, `moduleVerifier`→null, `verifyEnvelopeViaModule`→
  `sdui.sig.unavailable`).
- Pendiente declarado: nuevos escalones según próximos bumps de IR.
  `crypto.verify` en API <33 ya va
  por `eddsa` (registrado en `ElurCryptoModule` — el probe
  `isSupported()` decide; emulador API 35 verifica firma de envelope
  por ese proveedor).
