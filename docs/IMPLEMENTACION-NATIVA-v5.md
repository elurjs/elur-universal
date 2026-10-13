# Implementación nativa v5 — estado normativo consolidado

Documento consolidado del frente de módulos nativos + toolchain +
capítulos v5 implementados. Fuente viva: cada sección cita su ADR
normativo; el estado contractual vigente está en `ESTADO.md`.

Fecha de corte: 2026-10-01. Scope implementado: todo el backlog de
módulos nativos + toolchain + las piezas §9.2 del v5 (pasos 5–7)
excepto Desktop e iOS (plataforma), publicación npm/AAR/SPM pública
y firma real de release (requieren cuenta/keystore externos).

---

## 1. Arquitectura de módulos nativos

Contrato: `defineNativeModule(def)` en `src/native/module.ts` — ABI
tipado por el manifiesto generado `elur.plugin.json` (ADR-0076/0092).

Wire JS ↔ host:

```text
JS → host:  ElurBridge.callCommand(callId, module, command, argsJson)
            ElurBridge.cancelCommand(callId)
host → JS:  __elur_module_result   (reply por callId — una sola vez)
            __elur_module_event    (nombre + data)
ctl:        __elur_module_ctl      (handshake / subscribe / unsubscribe /
                                   release-all / cesm.create)
```

Handshake (ADR-0098): `hello` → `{platform, sessionId, moduleAbi,
capabilities[]}`; el JS verifica `moduleAbi == NATIVE_ABI_VERSION`
(fail-loud `abi_mismatch`) y las capabilities requeridas — una cap
ausente tumba un `required` del mount.

## 2. Modelo de consumo público (RN/Flutter-like)

Implementado por ADR-0099/0100/0101/0102/0103/0104:

- `bun add @elurjs/x` + `import { createX } from "@elurjs/x"` — el
  import auto-declara el módulo (`declareModule`, ADR-0100); la app
  no pasa `app.*` ni registra a mano.
- `mountEmbeddedApp`/`mountApp` negocia `required`/`optional` del
  `services.modules` del def de app; el handle lo resuelve
  `resolveModule` ambient (ADR-0099).
- `elur plugin create <nombre>` — scaffold compilable: def tipado,
  `index.web.ts`, `elur.plugin.json`, Kotlin con ctor `(Context)`
  (el codegen lo emite para coincidir con el registrant).
- `elur plugin add @scope/x` — `bun add` en el consumidor + verifica
  `elur.plugin.json` del paquete.
- `elur create <app>` — app consumidora con `elur.app.json`
  (applicationId/version/scheme/engine) + `elur doctor` (sanidad del
  entorno: engines, ABIs, signing, alineación 16 KB).
- `gen-host-integration.mjs` regenera artefactos host del consumidor:
  `AndroidManifest.xml` (merge de permisos del grafo de plugins —
  ADR-0102), `ElurModuleRegistrar.kt` (ADR-0103), sourceSets con los
  bindings Kotlin de cada paquete, `proguard-rules-elur.pro`.

## 3. ABI y versionado

| Contrato | Versión | Bump exige |
| --- | --- | --- |
 | `NATIVE_ABI_VERSION` | **7** | ADR-0113 (CESM `cas`/`wait`/`notify`/`buffer`/struct) — host lo reporta en `hello.moduleAbi`; mismatch → `abi_mismatch` fail-loud |
| `DL_ABI_VERSION` | **10** | ADR-0120 (pipeline en unidades lógicas + PointScaleFactor) — decoder rechaza header != ABI |
| `IR_VERSION` | 10 | ADR-0127 (herencia de estilos de texto en el reconciler) |
| `EVENT_CONTRACT_VERSION` | **4** | ADR-0159 (`pointer`/`key`/`contextMenu`/`hover` desktop) |
| `SEMANTICS_VERSION` | 3 | ADR-0152 (vocabulario `SEMANTIC_PROPS` formularios + `action`) |
| `NAV_STATE_VERSION` / `STATE_SNAPSHOT_VERSION` | 1 / 1 | ADR-0012 / restauración de proceso |
| `BRIDGE_ABI_VERSION` | 1 | ADR-0158 (ABI de host explícita + contrato de hilos) |
| Hermes runtime | `260318099.0.2` (HBC 99) | ADR-0016/0072 — par hermesc+hermes fijado |

## 4. CESM — memoria compartida engine↔host

ADR-0055 (plain) + ADR-0105 (ring). Dos modos declarados por
`SharedRegionDecl.mode`:

- **`"plain"`**: slots f64 + seqlock — datos estructurados pequeños.
- **`"ring"`** (ADR-0105, implementado): byte ring **SPSC** —
  `ringWrite` parcial fail-on-full (0 = sin espacio, nunca drop
  silencioso), `ringRead` consume FIFO con wraparound, `ringAvailable`/
  `ringFree`/`ringCapacity`. Access gating por el decl; región ring no
  usa slots f64 (modo exclusivo). JS facade: `attachSharedRing(name)`
  — null sin host (CESM nunca es único camino, §6.4.10).
- Cadena: `native/cesm/core/Ring.h` + `Region.h`/`Core` → adapters
  QuickJS/Hermes → JNI `elurBridge{,Hermes}.cpp` → Kotlin overrides →
  `src/native/sharedMemory.ts`. Verificado: 24 tests C++/qjs,
  parity `shared-memory.js`, `assembleDebug`.
- `ctl cesm.create` (ADR-0106): regiones bajo demanda — módulos que
  crean rings propios sin declararlas en el manifest (p.ej. el codec
  binario los aloja).

## 5. Permisos

ADR-0102 — `plugin.json.permissions[]` = `PermissionDecl`
(android manifest entries, iOS Info.plist keys, razón de uso). El
generador mergea a `AndroidManifest.xml` del consumidor; runtime
pide vía `ElurPermissionGate` (`permission.request` estándar
ADR-0093). iOS queda pendiente del target (ADR-0010).

## 6. Handles y hostObjects

`createHostObject` en def → host object disposable; host responde con
handles opacos por `sessionId` (ADR-0079); `release-all` del ctl los
libera al cerrar la sesión. Verificado en device con `@elurjs/kv`
(SharedPreferences real, evento `changed`, rehidratación tras kill).

## 7. Eventos y épocas de sesión

Envelope uniforme `EventEnvelope` (`v`/`event`/`origin`/`ts`/`data`)
— origin `"user"|"program"` honesto (V14). EVENT_CONTRACT_VERSION 4 <!-- docgen:skip -->
(ADR-0159: `pointer`/`contextMenu`/`key`/`hover` desktop + payload de `contextMenu`). Sesiones con `sessionId` por handshake; respuestas tardías
post-close se descartan (counters `droppedAfterClose`); lifecycle del
host embebido: init→active→suspended→closed + reinit limpio (TCK
sesión lo certifica — 27 checks).

## 8. Codec binario opt-in

ADR-0106 — capability `elur.binary-codec` negociada por handshake.
Payload serializado LE (tag u8: null/false/true/f64/str/array/obj) por
la **región ring CESM**; el canal de comandos lleva el marcador
`{"$bin":"<region>","len":N}`. JSON es el fallback universal — un host
sin la capability jamás ve binario; request-scoped (el host responde
binario solo a llamadas binarias). IEEE-754 completo sin DataView
(prohibido en embebido). Espejo Kotlin en `BinaryCodec.kt`.

## 9. Observabilidad

- **`ElurTrace` runtime** (`src/native/trace.ts`, ADR-0106): buffer
  acotado de tráfico de módulos — calls/results/errors/events con
  callId + latencia; export NDJSON; DOM-free.
- **`elur debug`** (`cli/debug.mjs`): inspección — `--trace` streamea
  logcat filtrado (timeout, no bloqueo).
- **`elur dev --json`**: NDJSON estructurado — `dev.start`,
  `dev.build.start/end` (ms), `dev.watch` — stdout limpio para tooling.
- DoD-trace Kotlin (`ElurTrace.enabled`) cubre hop click→JS y a11y.

## 10. Toolchain de release (ADR-0104)

- `elur.app.json` → applicationId/versionCode/Name/app_name/scheme/
  engine — fluye a build.gradle/strings/manifest (idempotente).
- **Signing release**: `keystore/release.properties` (gitignored) o
  env `ELUR_STORE_FILE/STORE_PASSWORD/KEY_ALIAS/KEY_PASSWORD`; sin
  credenciales → firma debug (medible, sin secretos; `elur doctor` lo
  reporta).
- **AAB**: `--aab` → `bundleRelease` (`app-release.aab` verificado).
- **ABI splits**: `--splits` → universal + arm64-v8a + x86_64 APKs.
- **R8**: `--minify` + `proguard-rules-elur.pro` generado del grafo de
  plugins (bindings `android.class` + keep del shell `com.elur.**`).
- **16 KB page-size**: `-Wl,-z,max-page-size=16384` en CMake (fix real
  — los .so del repo salían a 4 KB); `elur doctor` verifica p_align
  ELF de cada .so que entra al APK (26/26 alineados).
- **Maven**: `:engines:hermesvm` publica
  `com.elur.engines:hermesvm:260318099.0.2` a `dist/maven/` —
  `elur engines`; repo remoto por env `ELUR_MAVEN_URL`/`USER`/`PASS`
  (publishable, cuenta externa queda a cargo del publisher).

## 11. Layout — perfil L1 + oráculo (ADR-0107)

- Vocabulario certificado: flexDirection/justify*/align*/flexWrap,
  flex/flexGrow/flexShrink/flexBasis, dimensiones num/%/auto,
  min/max, gap, padding/margin num/%/auto, aspectRatio,
  position:absolute + insets.
- Divergencia normativa vs CSS: **`flexShrink` default = 0** (Yoga sin
  `useWebDefaults` — sin shrink implícito); `%` de margin/padding se
  resuelven contra el content-box del padre (igual que CSS real).
- Oráculo: `native/layout-oracle/` compila el **Yoga vendored**
  (**3.2.1** — bump desde 2.0.1 por ADR-0110, corpus intacto 19/19)
  host-side — no un npm paralelo; `cli/layout-oracle.mjs` corre el
  corpus `tests/layout/corpus/` y compara rects (±0.5pt).
  **19/19 verde.**

## 12. Semántica como ops (ADR-0108, DL_ABI 9) <!-- docgen:skip -->

- Op dedicada `update-semantics` (opcode 24): entradas tipadas
  str16+tag(0=f64,1=str16,2=null,3=bool). El reconciler separa las
  claves del vocabulario de `update-props` — la a11y ya no es una prop
  más.
- Vocabulario normativo `SEMANTIC_PROPS` (`src/ir/semantics.ts`):
  `label`/`accessible`/`role`/`live` con materialización declarada por
  plataforma (aria-* ↔ contentDescription/importantForAccessibility/
  roleDescription/accessibilityLiveRegion). Web runtime + SSR +
  Android applier implementados.
- TCK T4: cobertura de la tabla, opcode en el stream, ABI vigente —
  27/27 en qjs + hermes. Corpus wire `tests/wire/corpus.json` (abi 9)
  con el caso `semantics` — byte-parity JS↔JVM.

## 13. Text input composition-safe (ADR-0109)

Protocolo formal del IME:

1. Evento `composition {phase: start|update|end, text}` — web: los
   tres DOM events; Android: transiciones del SPAN_COMPOSING en el
   watcher compartido (un watcher por EditText sirve `input` +
   `composition` — attach/detach independientes). Linux: el IMContext
   del GtkEntry es privado → `GtkIMMulticontext` observador en paralelo
   (key controller capture-phase que nunca traga; el IM interno conserva
   preedit visual y commit). Orden GTK medido: `preedit-end` precede a
   `commit` en el mismo dispatch — el `end` se arma diferido por idle y
   el commit lo gana con su texto; el drain del `value` diferido corre
   igualmente en idle para quedar sobre ambos commits. ADR-0166.
2. `value`/`selection` programáticos durante composición **difieren**
   — última gana, se aplica al `end`; el eco input→signal→value es
   inofensivo por construcción.
3. Spec normativa DOM-free `src/backends/textInputProtocol.ts`;
   Android la re-implementa palabra a palabra. Cobertura:
   unit jsdom (5/5) + parity qjs (12/12).

## 14. D01–D16 — decisiones normativas adoptadas

Estado por decisión, no por deuda. "Implementada" = contrato + código +
cobertura; "diferida" = decisión tomada con criterio de reactivación.

| ID | Decisión | Estado |
| --- | --- | --- |
| D01 Perfil de Core | **Implementada** — Core 4.x pineado (`@elurjs/core`), guard `isSignal` por API pública (ADR-0070); una sola instancia reactiva por sesión. | ✔ |
| D02 Autoría/lifecycle común | **Implementada** — `ui`` ` (IR authoring) separado de `html`` ` de Kit; sin alias falso; cleanup por scope del reconciler (`trackBinding`/`dispose`). | ✔ |
| D03 SPA/SSG/SSR/híbrido | **Implementada** — `createHtmlApplicator` SSR + modo por ruta vía `gen-ssr-client`; islands/streaming evaluadas (Kit). | ✔ |
| D04 Integración con Core | **Implementada** — protocolo signals de Core directo (sin wrapper). | ✔ |
| D05 Sesión/scopes | **Implementada** — EmbeddedHost con sessionId, suspend/resume/close, counters `droppedAfterClose`, reinit limpio (TCK sesión). | ✔ |
| D06 Fronteras host/backend/capacidades | **Implementada** — `services.modules.required\|optional` + `hello.capabilities` negociadas; backends son aplicadores puros. | ✔ |
| D07 Blueprint/ABI de commits | **Implementada** — DL binario versionado (ABI 9) con corpus byte-exacto JS↔JVM↔QJS↔JSI. | ✔ |
| D08 Router/nav-state/loaders | **Implementada** — NavState autoritativo post-commit por ops nav-* (ADR-0032) + snapshot/restore (ADR-0075). | ✔ |
| D09 Scheduling/commits | **Implementada** — commit-por-frame con acks diferidos (ADR-0028), coalescing por origen, métricas `recentCommits`. | ✔ |
| D10 Servicios/assets | **Implementada** — `elur.app.json` + merge de permisos + registrant generado (ADR-0101–0103). | ✔ |
| D11 SDK de módulos | **Implementada** — def tipado + capability negotiation + `plugin create/add` + TCK-módulos (ADR-0076/0095/0104). | ✔ |
| D12 Worklet ABI | **Implementada** — UIThreadRunner QuickJS en hilo UI + whitelist compositor + capturas validadas build-time (ADR-0087/0090). | ✔ |
| D13 CESM | **Implementada** — plain (ADR-0055) + ring (ADR-0105); fallback a null siempre (nunca único camino). | ✔ |
| D14 Matriz de soporte/release | **Implementada** — `PROPS_CAPABILITY`/`EVENTS_CAPABILITY` + strictProps/strictEvents + toolchain release (ADR-0086/0104). | ✔ |
| D15 Runtime motores/TCK | **Implementada** — QuickJS-ng + Hermes HBC 99 pineados (par declarado U18); TCK sesión+módulos+semántica T4 en ambos. | ✔ |
| D16 Perfil de entorno forzado | **Implementada** — DOM-free verificado por parity lanes reales (qjs+hermes) por archivo; API prohibida (TextEncoder/SAB/BigInt) documentada AGENTS + enforced por los lanes. | ✔ |

## 15. Exclusiones y diferidos declarados

**Excluidos por scope de esta entrega** (no implementados, no deuda):

- **iOS** — target completo (bridge ObjC++ thin + aplicador UIKit +
  bindings Swift + SPM + Info.plist merge): spec lista en
  `toolchain-y-distribucion.md` §T-7 + ADR-0010; requiere Mac/Xcode.
- **Desktop (completo)** — host Linux GTK4 nativo aterrizado en fase
  1 (§17); Tauri v2 sobre backend web sigue como opción alternativa
  declarada (aceptación = TCK web verde en los tres webviews);
  Windows/macOS nativos pendientes.
- **Publicación npm pública** de `@elurjs/*` — cuenta/scope/semver
  externo; el modelo local (file:) funciona end-to-end.
- **SPM/xcframework** — depende del target iOS.
- **Infra externa** — device farm, CI multi-host, Maven Central/Sonatype
  real, keystore del publisher (plumbing implementado — `elur doctor`
  verifica y reporta el fallback debug), OTA+SBOM, app de producto real
  fuera del repo, gobernanza RFC.

**Diferidos por decisión** (no deuda — reactivan con consumidor real):

- Ring CESM: implementado; el **perfil de streaming** (tamaños,
  backpressure por frame) se valida con el primer módulo consumidor.
- Codec binario: implementado; adopción práctica espera módulos con
  overhead de JSON medible.
- Layout fuera de L1: grid, sticky — no certificados (fuera del
  corpus); `boxSizing`/`static`/`contents` existen en Yoga 3.2.1 pero
  no se adoptaron en el wrapper (ADR-0110).
- ~~Bump Yoga 2.0.1 → 3.2.x~~ **hecho** (ADR-0110): vendored 3.2.1,
  C++20, `Errata::None` explícito, corpus 19/19 sin cambiar expects.
  Diferido dentro del bump: `PointScaleFactor` (pipeline sigue en px
  físicos) y eliminar el mini-flex de ElurListView (U12).
- `state` a11y estructurado (checked/selected/disabled dict) y `hint`
  — vocabulario propio pendiente (ADR-0108 §diferidos).
- SDUI y 120 Hz — fuera de scope explícito.

## 16. Matriz de verificación

| Frente | Cobertura |
| --- | --- |
| CESM ring | 24 tests C++/QuickJS adapter + JS unit + parity qjs |
| Codec binario | 23 asserts unit (IEEE-754 completo) |
| Traza módulos | 4 tests unit |
| Layout L1 | 19/19 corpus vs Yoga vendored |
| Semántica ops | 7 unit a11y + TCK T4 (27 checks qjs+hermes) + corpus wire |
| Text input | 5 unit (jsdom) + 12 parity qjs |
| Wire ABI 9 | corpus regenerado + DlDecoderTest JVM |
| Android | assembleDebug + compileDebugKotlin + testDebugUnitTest verdes |
| Release | bundleRelease AAB + 3 splits + 16KB verify + doctor |

## 17. Host Linux GTK4 (fase 1 — 2026-10-08)

Segundo host nativo (primera falsación de `ElurBridge` fuera de
Android): `targets/linux/` — QuickJS-ng embebido en el hilo GTK
(modelo single-thread ADR-0158), aplicador DisplayOp→widgets GTK4,
árbol Yoga espejo de `native/yoga`, medida Pango con wrap (port de
`StaticLayout`), EVENT_CONTRACT 4 con pointer/contextmenu/key/hover <!-- docgen:skip -->
(ADR-0159), módulos ABI v7 con `callCommand`/`cancelCommand` (port de
`ModuleRegistry.kt`: ctl reservado con epoch/sessionId, suscripciones
gated, `permission.request` estándar — en Linux aproximación
declarada sin runtime-prompt, granted a ids declarados). Bindings
vivos: `state` builtin (snapshot NavState en memoria), `kv`
(JSON atómico en `~/.local/share/elur/<appId>/kv.json` — persiste
entre procesos), `location` (GeoClue2 por D-Bus de sistema, cadena
async GetClient→DesktopId→Start→Location, accuracy CITY por permiso
coarse, timeout→`unavailable`, `AccessDenied`→`permission_denied`),
`i18n` (`g_get_language_names` → BCP 47 + `tm_gmtoff`). Los paquetes
declaran `bindings.linux {register,sources}` en `elur.plugin.json` —
`gen-host-integration` emite `elur_module_registrar.cpp` +
`module_sources.cmake` (símbolo débil sin grafo). Build/run y
superficie completa: `targets/linux/README.md`.

**Hallazgos de port resueltos** (clases de divergencia que cualquier
host nuevo encontrará — cada una con su porqué en el README del
target):

- **Ownership GTK**: floating ref + unparent destruía widgets en
  nav-pop → `g_object_ref_sink` en `nodes_` (el mapa posee el widget
  como el map de Views de Android).
- **Locale (formateo y parseo)**: `gtk_init` fija `LC_ALL` —
  `LC_NUMERIC=C` en `main` + `cssNum`/trace coma→punto; sin esto
  `border:1,5px` se descartaba y el JSON de eventos era inválido.
  La contracara en parseo: `strtod` bajo `es_ES` traga comas ajenas
  (`"700,\n"` consume la `,` → mini-JSON rechazaba `fonts.json`
  válido) → `g_ascii_strtod`/`g_ascii_dtostr` en todo el wire. La
  i18n vive en JS; el host solo formatea/parsea wire.
- **Fuentes declarativas** (ADR-0135): `fonts[]` de app+paquetes →
  `generated/fonts/` + `fonts.json` (manifiesto compartido) →
  `FcConfigAppFontAddFile` por cara + mapa declarada→real traducido
  en el host al emitir `font-family` CSS (fontconfig ignora reglas
  `<match>`/`<alias>` inyectadas en runtime — medido).
- **`edgeOf` completo** (Inline/Block/BlockStart/End, fallback Left)
  y **leaf padding widget-side** (port de `applyLeafPadding`:
  `AppNode.padVals`, precedencia physical>logical>axis>all, CSS solo
  en hojas, Yoga nunca duplica).
- **Tipo→layout**: `row`/`column`→flexDirection, `scroll-view`→
  `YGOverflowScroll`, sin raíz sintética, `ErrataNone`, baseline
  Pango — el tipo porta la dirección como en Android.
- **`G_APPLICATION_NON_UNIQUE`**: la unicidad D-Bus defería la
  instancia de paridad a la interactiva — la decide el empaquetado.

**Paridad geométrica** (`visual-parity --linux`): Mareas
web=168 / linux=168 / comunes=168 / divergentes=6 / solo-linux=0
(baseline pre-fuentes ≈100). Cadena medida: fuentes declarativas
(Δw 16–52px→≤4.4px) → `display:none` fuera del `--trace` (igualando
el filtro `cs.display` del colector web; 12 nodos fantasma→0) →
`fontSizePx` inalcanzable por la rama `VISUAL` (la fórmula
lineCount×lh×fs ADR-0140 nunca aplicaba → 72→13) → `text-input`
medido por contenido (off-UI `gtk_widget_create_pango_layout` +
padding, espejo EditText — no la caja natural de GtkEntry → 13→6).
Residuo declarado: grid de px de Yoga (ceil de medidas de hoja al
entero, mismo `PointScaleFactor=1.0` default que Android — textos
mono en filas, Δh≈1.6-1.8); estructural Yoga↔CSS, compartido.

**`--deeplink` + carril `--screens`** (ADR-0161): el host acepta
`--deeplink <uri>` — extrae `path?query` (`elur://app/ajustes` →
`/ajustes`, scheme/host ignorados) y lo despacha a `__elur_deeplink`
tras evaluar el bundle y drenar jobs (handler ya registrado — mismo
corte que `dispatchDeepLink` de Android). `visual-parity --linux
--screens /,/ajustes,…` recoge cada ruta por deeplink; como el SSR web
renumera ids y el host continúa la secuencia del stack, el runner
realinea por estructura DFS (`cli/parity-align.mjs`) y descuenta los
hijos de `button` absorbidos como label (`absorbidos=N`). Medido:
/ajustes comunes=39 divergentes=13; /puerto/a-coruna comunes=98
divergentes=20 — mismas clases residuales que home.

**fontScale + `--matrix`** (ADR-0162): semántica sp de Android —
`fontSize` declarado × factor al resolver CSS y en `lines×lh×fs`;
fuente `ELUR_FONT_SCALE` > `text-scaling-factor` de GNOME (watch =
`onConfigurationChanged` + reapply: re-emite CSS, `markAllLeavesDirty`,
relayout) > 1.0. `--linux --matrix` corre los 7 carriles: vp-320/390/768
→ 13/13/7 divergentes, dark → 13, rtl → 13 (factor normalizado a 1.0
por el runner — web sin equivalente), font-1.3 → 119/168 nodos
cambiaron, font-2.0 → 146/168 (gate de respuesta del host).

`overflow:hidden` real (ADR-0163): `GtkFixed` no clipea (hijo recibe
medida natural y dibuja fuera) y ni `GtkViewport` ni `ScrolledWindow`
sirven (su natural = la del hijo → el fixed les asigna grande). El
host inserta `ElurClip` dentro del `w` del nodo — widget propio cuya
medida es la caja Yoga almacenada → el padre fixed le asigna la caja
exacta y `GtkWidget:overflow=hidden` recorta el subárbol del fixed
interno que recibe los hijos (`n.inner`, mismo patrón scroll-view).
Rectangular — el clip a `borderRadius` queda pendiente. La misma pasada
expuso que el `kv` persistido contaminaba la paridad (favorito restaurado
≠ default SSR → divergencia falsa del marigram): el runner fija
`XDG_DATA_HOME` a un tmp por ejecución.

Transiciones nav-* (ADR-0164): sin WAAPI, la entrante se mueve por
`gtk_widget_add_tick_callback` + `gtk_fixed_move` con ease-out cúbico
(≈ bezier web) y la saliente detachada del shell se re-inserta como
overlay (push debajo →-30%, pop encima →+100%, replace fade 180ms) —
la lectura iOS del push/pop ya es la misma que web; `custom` sin
registry JS cae a system. Verificado con capturas mid-slide vía XTest.
El shell es `ElurClip` (viewport que reporta su caja Yoga); un bug de
crecimiento de ventana en cada nav expuso que `layoutIfDirty` emitía
hijos del root pero nunca el propio root → el clip caía al fallback
"natural del hijo" (unión inflada con la entrante a +W) → GTK agrandaba
la ventana y `notify::default-width` realimentaba el viewport. El sink
ahora emite también el root: ventana 390×844 estable tras push/pop ×3.
Además la entrante queda eximida del `gtk_fixed_move` del relayout
mientras dura la animación (`navAnimating_`) — antes el relayout del
mismo batch le re-ponía la posición Yoga final (flash + salto al
inicio del slide). Transiciones declarativas por nombre
(`registerTransition(name, def)` DOM-free) implementadas — ADR-0165:
el screen-host adjunta el `def` resuelto a la op `nav-*` (flush JSON) y
el host lo interpreta por frame-clock (`gtk_fixed_move` +
`set_opacity` + `transform:` CSS para scale). Android: intérprete
`View.animate()` + `def` por el carril binario (ABI v11, str32 JSON).

`composition` IME implementado (ADR-0166 — GtkIMMulticontext
observador paralelo, capture-phase sin tragar), `spans` ADR-0147 como
PangoAttrList + hit-test de href (ADR-0167) y `stateStyle` ADR-0131
como pseudo-clases GTK en el provider del nodo (ADR-0168) — el cambio
de estado no cruza el puente JS en ninguna de las tres plataformas.
Transforms de nodo (ADR-0038) por CSS `transform` nativo.
`animate`/`animate-exit` ADR-0023 por tick del frame clock con curvas
por propiedad entre keyframes — más fiel a WAAPI que el first→last de
Android (ADR-0169); exit = widget retenido como overlay hasta el último
frame. Imágenes remotas y `data:` por libsoup async con el pipeline
ADR-0071 (identidad src+bucket, waiters dedup, cache LRU, presión
live) — ADR-0170. `update-semantics` materializa el vocabulario
a11y por instancia GtkAccessible → árbol AT-SPI real (rol,
estados, label/description, live→announce con gate de montaje,
`accessible=false`→ROLE_NONE — STATE_HIDDEN no excluye) — ADR-0171;
`semantics.actions` queda como gap declarado.

**Pendiente declarado**: semantics.actions (AT-SPI),
platform views, save/restore persistente de NavState,
uiWorklet, flushBinary, módulos con platformViews/sharedMemory/
hostObjects.

## 18. Host Linux GTK4 — actualización v5.8 (2026-10-10)

Cierre del grupo gestual de ADR-0013 §6 y huecos residuales de
eventos/orden:

- **Swipe-back interactivo** (ADR-0013 §6): `GtkGestureDrag` en fase
  **CAPTURE** sobre el fixed interno del shell — la zona edge de 24px
  gana al scroll hijo; fuera de zona el gesto cede el sequence
  (`GTK_EVENT_SEQUENCE_DENIED` en `drag-begin`) y el hijo lo reclama.
  `drag-begin` → `__elur_swipe_begin` → `popPreview` aplica **síncrono**
  (`callHandler` → `flushOps` → `applyFrame`, sin posteo — a
  diferencia de Android el veto canPop también se detecta síncrono: si
  la top sigue parentada tras el commit, settle revert 160ms).
  `drag-update` conduce ambas capas por `gtk_fixed_move` sin round-trip
  JS (top `+dx`, previa parallax `-30%→0`), eximidas del relayout por
  `navAnimating_`. `drag-end` → settle por tick del frame clock, 180ms
  ease-out → `__elur_swipe_commit`/`_cancel`. Umbrales idénticos a
  web/Android: progreso ≥33% o flick ≥0.3px/ms — la velocidad se
  estima por ventana de ~80ms (GtkGestureDrag no la expone). La previa
  se detecta como nueva `first_child` del fixed (popPreview emite
  `insert-child` con `index=0` — los attached del modelo son solo
  pantallas; el fixed puede contener overlays residuales, por eso la
  comparación por sibling directo a la top es frágil). Verificado con
  input sintético: attach, deny fuera de zona, begin→preview montado,
  release corto→cancel→re-detach.
- **`insert-child` respeta `index`** vía `gtk_widget_insert_before`:
  GtkFixed no tiene z-index — el orden de inserción ES el orden de
  pintado (último encima). Antes appendía siempre, lo que rompe la
  semántica "montar debajo" del preview (y cualquier reorden futuro).
- **Evento `select`** (ADR-0021): `notify::cursor-position` +
  `notify::selection-bound` del GtkEditable → payload `{start,end}` en
  **unidades UTF-16** (posición en caracteres → code units; astral
  cuenta 2) — paridad con `selectionStart/End` de web y
  `selStart/selEnd` de Android.
- **Carril binario v11**: `transition` serializa el `TransitionSpec`
  completo en `kind:"custom"` (`u8 kind` + `str32` JSON con
  name/duration/def) — el `def` declarado en ADR-0165 ya no es
  JSON-only. ABI bump a 11 en `format.ts`, `dlEncoder.h` (qjs+jsi) y
  `ElurRenderer.kt`; corpus y fixtures congelados regenerados.
- **TCK sobre el bridge real** (`elur-linux --app elurTck*`):
  sesión **29/29** y módulos **15/15**. El módulo de contrato
  `elur.tck` va portado a C++ (`elur_tck_module.cpp`) con el mismo gate
  que Android — solo se registra para assets `elurTck*`. Tres
  hallazgos del port:
  - el check `droppedAfterClose` era absoluto (`===1`): un
    `__elur_module_result` **síncrono** propio del `close()` (mismo
    contexto, sin posteo como en Android) también cuenta — el contrato
    exige contarlo, así que el check ahora es relativo;
  - `run-tck` concatenaba solo el bundle — ahora evalúa `elurSignals`
    primero (mismo orden que on-device; el bundle importa
    `style/theme` que exige los globals);
  - un `std::to_string` emitía coma decimal bajo es_ES en el wire de
    `emitTick` → `{"v":1,}` — `g_ascii_dtostr` (el pozo de ADR-0160
    reproducido en código nuevo, exactamente lo que el ADR prevenía).
  Carril que no aplica: `tck-platform.mjs` es harness-Android
  (adb/uiautomator/dumpsys); el lifecycle U21 exige
  force-stop+relaunch interactivo — ambos quedan como carriles
  Android-only declarados.
- **Auditoría contra el estándar de conformidad** (ADR-0172,
  2026-10-12). El 29/29 de sesión de arriba no certificaba al host
  (el carril pasa igual sin `ElurBridge`) y el 15/15 de módulos corrió
  sobre un `elurTckModules.js` del 2026-10-03 (IR 9 / ABI 10) sin que <!-- docgen:skip -->
  nada lo detectara. Con `run-tck --host` (bundles regenerados + gate
  de versiones + reporte JSON) y los checks nuevos, el host da sesión
  **35/35** (29 + carril de host: identidad, frame real, timers, ack)
  y módulos **17/17** (+ eco hostil y cero payloads inválidos). Antes
  de corregirlo los checks nuevos fallaron con tres bugs reales:
  - `jsonEscape` no escapaba controles (`\t`, `\r`, U+0001) → reply
    JSON inválida que el backend descartaba en silencio (invoke
    colgado); el parser ignoraba `\b`/`\f` y codificaba cada mitad de
    un par surrogate escapado por separado (CESU-8); el eco del módulo
    de contrato truncaba en NUL (`c_str()`);
  - `jsFlushOps` envolvía `{ops}` sin `frame` → `__elur_commit_ack`
    salía siempre con 0: `ackSeen` nunca activo, latencia send→ack
    sin muestras y `pendingAcks` creciendo como si el host estuviera
    bloqueado;
  - el host no declaraba `bridgeAbi` (Android tampoco `platform`).
  El backend ahora loguea y cuenta (`hostProtocolErrors`) los payloads
  inválidos de canales reservados en vez de tragarlos.

**Pendiente declarado** (actualizado): `action` a11y
(`semantics.actions` — GTK4 no expone acciones AT-SPI custom por
instancia), delegado `layout`, platform views,
`save/restore` persistente de NavState, `uiWorklet`, `flushBinary`
(bajo valor — `flushOps` ya es zero-serialization en este host),
módulos con platformViews/sharedMemory/hostObjects, scrollbars
visibles.
