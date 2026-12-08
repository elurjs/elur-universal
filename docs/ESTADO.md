# Estado vigente del framework (fuente viva — R7.6)

Documento vivo por commit: los informes en `docs/benchmarks/` y la
auditoría son snapshots fechados; este archivo refleja el estado
**actual** del árbol. Actualizar en el commit que cambie el hecho.

Última actualización: 2026-12-07 (`0.5.10` — ADR-0242 / ADR-0243):
- **Hardening integral, multimedia y `action.module` fail-closed (`0.5.4`–`0.5.10`, `ADR-0243`)**:
  - Nuevos paquetes opcionales `@elurjs/camera` y `@elurjs/microphone` (Android, Web, Linux V4L2/PipeWire/ALSA, Windows) con `index.web.ts` y `decodeBase64` puro JS compatible con QuickJS-ng/Hermes; `permissions: [...]` declarativo en `elur.app.json` validado por regex estricta y fusionado en `AndroidManifest.xml`; y `action.module` declarativo en A2UI con bloqueo fail-closed por defecto de módulos sensibles (`secure_storage`, `auth_session`, `crypto`, `kv`, `http`) y enforcement de `grants.modules`/`grants.hosts`/`manifest.modules`.
  - Remediación completa de auditoría (`docs/AUDITORIA-2026-12-07-CHECKLIST.md`): anti-IDOR en `/poll`/`/serve` en TS, Go y Python; PoP y Root Keys fail-closed en Python/Go; `POST /session` autenticado y sin sobrescritura (`409`); `intersectGrants(permissions)` + revocación root sin `kid` + invariancia `tenant`; RFC 9421 con `created` obligatorio y cobertura de query en `/actions`; data race de Go `handleAction` y mutex de `FileStore`; `verifyExpected` sobre `SignedKeyset` rotado; `scopedLiveItems` persistidos en `SduiServerStore`; lectura streaming acotada contra OOM en servidores/Android; paridad de 14 tools MCP stdio ↔ HTTP; cota `repeat(<=256)` + `catch_unwind` en Taffy Rust FFI; y hardening de todos los bindings Android, Linux, Windows y Web.
- **Pilares de producción, permisos declarativos y MCP HTTP (`0.5.0`–`0.5.3`, `ADR-0242`)**:
  - Sesiones multi-usuario aisladas `(tenantId, userId, surfaceId)` + JWT Data Plane (`createJwtUserAuthenticator`) en TS/JS, Go y Python; `@elurjs/secure-storage`, `@elurjs/permissions` y `@elurjs/files` (con `ElurActivityResultGate`); OAuth 2.0 + PKCE (`src/auth/oauth.ts` + `ElurAuthSessionModule`); mutaciones declarativas A2UI (`idle → pending → success | error` con rollback optimista); permisos declarativos y hooks `onMount`/`onFocus`/`requiresPermission`/`requestPermission`; `ElurFormData` multipart binario; `useQuery`/`useMutation`/`QueryClient` (`src/data/`); Android `swipeActions` + caché de imágenes en disco 50 MiB LRU + `placeholderColor`; `elur dev-workspace`; y CRUD oficial `examples/crud-ai/`.

Anterior — 2026-12-05 (`0.4.4` — ADR-0239 / ADR-0240 / ADR-0241):
- **Conformidad `GW-T3` estricta, preservación de estado en `updateComponents` y hub público `benchmarks/` (`ADR-0241`)**:
  - `cli/tck-server.mjs` verifica los 8 checks obligatorios de `GW-T3` (SSE, MCP `initialize`/`tools`/`resources`/`prompts`, A2A, AG-UI) + extensión opcional `--verify-tools` (`GW-T3+verify`), certificados al 100 % en los 3 SDKs (TS/JS, Go y Python con drenaje real HTTP `413`).
  - `src/sdui/a2uiSurface.ts` preserva borradores two-way (`preserveDrafts: true`) y foco/selección/scroll (`captureState`/`restoreState`) ante reorganizaciones estructurales `updateComponents` (**13/13 PASS** en `benchmarks/sdui-maintenance-bench.mjs`).
  - Hub público [benchmarks/README.md](../benchmarks/README.md) con [benchmarks/android-pulsefeed-1000/](../benchmarks/android-pulsefeed-1000/README.md) y gate `cli/check-bench-json.mjs`.
- **Android `ElurListView` (`RecyclerView` + Taffy completo), arranque sin flash esqueleto y R8 Hermes (`ADR-0240`)**:
  - `src/reconciler/reconciler.ts`, `ElurListView.kt` y `elurLayout.cpp`: elegibilidad nativa para `flexShrink`/`flexBasis`/`min*`/`max*`/`rowGap`/`columnGap`, `styleBinds` en hijos `<text>` de `<button>` y marcado dirty de hojas medidas al reciclar holders.
  - `ElurRenderer.kt` y `MainActivity.kt`: `drainMeasureBatch()` filtra `views[id] != null` (elimina 3 latches + 3 pasadas en vacío), `declaredEngine` respetado en Debug, skip de lectura `.js` bajo bytecode `.hbc`/`.qjsc`, pre-draw gate hasta primer contenido real y `reportFullyDrawn()` en `onFirstApply`. Reglas R8 `-keep` para `com.facebook.jni.**` y `com.facebook.soloader.**` en `proguard-rules-elur.pro`.
  - **Benchmarks publicados**: suite canónica `P1`–`P8` ([docs/PERFORMANCE-SUITE.md](PERFORMANCE-SUITE.md), [2026-12-05-perf-suite-v0.4.2.md](benchmarks/2026-12-05-perf-suite-v0.4.2.md)) y comparativa head-to-head Android físico `PulseFeed 1000` ([2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md](benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md)): Elur `0.4.3` **5.69 MB APK**, **585 ms TTFD**, **90 ms warm**, **0 blanking** en flings de 100 ms (`p50/p90/p95 = 10/12/13 ms`, `0.11 %` jank) y **107.1 MB PSS** (`20.0 MB` Native Heap).
- **Motor de layout unificado Taffy 0.14 + CSS Grid Level 1 (`ADR-0239`) y SDKs GW-T3 (`0.4.0`–`0.4.2`)**:
  - Meta Yoga (`native/yoga/`) retirado definitivamente; los 3 hosts nativos (`targets/linux`, `targets/android`, `targets/windows`) enlazan `libelur_layout_taffy` detrás de `native/layout/elur_layout.h`.
  - Oráculo **`layout_oracle` / `layout_oracle.wasm`** (~422 KB sin WASI) con auditoría WCAG 2.1 AA + truncado de texto (`src/sdui/oracle.ts`), corpus **43/43** (31 L1 + **12/12 CSS Grid** con 0 divergencias en Chromium, `0.00 px` CLI↔WASM), contratos estrictos `elur sdui schema` para OpenAI/Anthropic/Gemini/GBNF, y SDKs de servidor certificados GW-T3 en TypeScript, Go y Python (`server-sdks/python`, `elur create --server py`).

Anterior — 2026-11-13 (P0 de integridad y release — ADR-0195/0196/0197/0198):
`gen-bundle` deja de externalizar `@elurjs/core` completo — solo
`/signals` es external y context/form/store/plugins se bundlean; el
generador aborta si queda un `__require("@elurjs/core/<subpath>")`.
Esto elimina el `TypeError: not a function` de `_pushComponentContext`
en QuickJS/Hermes: **paridad 114/114 (qjs + Hermes)**, con
`mount-embedded`, `screen-host`, `transitions`, `data-entry` y
`lifecycle-forms-data` verdes. La matriz de capacidades es honesta
(ADR-0196): 15 props web-only pasan a `no` nativo, `refreshing`/
`endReachedThreshold` a `no`, `safeArea`/`keyboardAvoiding` a `approx` y
los 5 eventos sin emisor a `no`; budget de aproximaciones 25→42
(44 tras ADR-0204) con deuda P1.1 y gate `test-capability-truth`. Entorno reactivo cableado
(ADR-0197): `__elur_viewport`/`__elur_insets`/`__elur_reduced_motion`
en el mount embebido; web emite resize + prefers-reduced-motion,
Android emite viewport/insets lógicos y Linux viewport en resize. A2UI:
`Image` emite `src` + `label` en props, `CheckBox` usa
`variant:"checkbox"`, `TextField longText` usa `multiline`, y
`DateTimeInput` usa `keyboard:date|time|datetime`; `lowerDocument`
fusiona el alias `semantics`. Los 25 ejemplos con entry/app tienen
`elur.app.json` y gate de identidad. `crypto.getRandomValues` usa el
global host-backed `__elurRandom` (/dev/urandom; QuickJS y Hermes en
Linux/Android) con orden host → WebCrypto → opt-in inseguro → throw
fail-closed (ADR-0198); `persisted()` expone `ready`/`hydrated`.
Nuevo arnés de tests DOM-free `@elurjs/universal/testing`
(`renderTestScreen`, `byText/byRole/byLabel`, `fire.*`) sobre el
reconciler real (ADR-0199). Overlays de aplicación (ADR-0200):
`overlay-host`/`toast-host` persistentes en el shell,
`createModal`/`createBottomSheet`/`createToast`, back LIFO
(`ScreenHost.handleBack`/`pushBackInterceptor`), inert del fondo
(`accessible:false`) y `restoreFocus` al cerrar; Escape web y
`__elur_back` Android/Linux consumen el overlay antes del router.
Paridad nativa fase 1 de texto/input (ADR-0201): `maxLines`,
`textOverflow`, `selectable`, `readOnly`, `autoCapitalize`,
`spellcheck` y `multiline`/`rows` (Android) en los aplicadores;
`maxLines` verificado en el host GTK (15/30 px para 1/2 líneas).
`NodeRef` queda cableado de verdad: `ui` escribe `ref` como prop, el
backend web resuelve id→elemento y `measureInWindow()` usa
`getBoundingClientRect` (ADR-0202); nativo sigue pendiente de comando de
medida. Linux emite `appState` (`notify::is-active`) y
`reducedMotion` (`gtk-enable-animations`). Primitivas headless DOM-free
(ADR-0203): `createTabs`, `createAccordion`, `createSelect`,
`createPinInput` (estado + prop-getters + `render()`), testeadas con
`renderTestScreen`. Fase 2 de controles (ADR-0205):
`createNumberInput` (`spinbutton`/clamp), `createRatingGroup`,
`createSegmentedControl`, `createSteps`, `createTooltip`,
`createPopover` y `createCombobox` (búsqueda/teclado/listbox), también
DOM-free y testeadas con el arnés. Imagen (ADR-0204): `load`/`error` con payload
`{width,height,fallback?}` / `{message,fallback?}` y `fallbackSrc` en
web, Android y Linux; un fallo recuperable por el fallback no emite
`error`, y el attach tardío replica el resultado en Linux (decode
local/data síncrono). Verificado con probe GTK real: load normal,
load con fallback, error sin fallback, error con fallback fallido y
ruta local rota. A2UI materializa el catálogo básico restante
(ADR-0206): `Tabs` (tablist/tab/tabpanel con estado local), `Modal`
(trigger/dialog en flujo), `ChoicePicker` (single/multiple ligado al
data model, `filterable`) e `Icon` (glifos Unicode + switch dinámico);
el dialecto gana `includes`/`arrayConcat`. Video/AudioPlayer siguen en
fallback visible. Superficie A2UI viva (ADR-0207): `mountA2uiSurface`
separa `updateDataModel` (parcheo de signals en `batch`, sin remount)
de `updateComponents` (remount); con `sendDataModel` las acciones
`a2ui.action`/`a2ui.function` reciben el `dataModel` sincronizado.
A2UI `checks` (ADR-0208): `required`/`numeric`/`email`/`regex`/`length`
como ops Expr portables; los campos marcan `invalid` semántico y
muestran el primer mensaje de error con `live:"polite"` en
TextField/CheckBox/Slider/DateTimeInput. `loadData` nativo por defecto
(ADR-0209): `defaultEmbeddedLoadData` usa `meta.dataPath` o
`/__elur-js/data?url=<entry>` con `fetch` universal y `!ok` lanza
(V08); wired en `mountEmbeddedApp`. Primitivas de navegación
(ADR-0210): `createMenu` (teclado/disabled), `createTreeView`
(expandible/selección) y `createPagination` (ventana/clamp), DOM-free
y testeadas con `renderTestScreen`. A2UI formato (ADR-0211):
`formatNumber`/`formatCurrency`/`formatDate`/`pluralize` como ops Expr,
con `format` inyectado por mount (`IntentContext`/`LowerCtx`) para
usar `@elurjs/i18n` sin que el core dependa del paquete, y fallback
determinista sin locale. Red/offline NO
vive en el core (ADR-0212): pertenece a `@elurjs/query` o a un paquete
`@elurjs/network`; `environment` solo aloja estado UI/layout.
Dev loop (ADR-0213): `elur dev --dev-fast` omite ES5/HBC/QJSC y los
bundles de verificación (source JS); `dev` regenera `routes.gen.ts`
antes de cada rebuild si el entry tiene `app/` con `page.ts`.
`elur dev --target web` sirve `dist/` con SSE `/__elur_dev` y recarga
el navegador en cada rebuild (ADR-0214; `--no-serve` lo desactiva).
Gates: unit **134 archivos / 1.268 tests**,
typecheck, Linux C++ build, assemble Android (Kotlin + C++ QuickJS/
Hermes), `check-divergences`, `gen-doc-data --check` y
`check-doc-sync --check` verdes.

Anterior: 2026-11-15 (evidencia on-device + overlays — ADR-0216/0217):
`examples/natprobe` verificado en emulador Pixel 7 (QuickJS real):
`measureInWindow`, lista horizontal+paging+snap, `scrollLeft` vivo,
`endReached` en lista y scroll-view, `refresh`+spinner, `inverted`,
`columns=3` y las 3 variantes de `<switch>` con `@change`. Cinco bugs
de host cerrados con esa evidencia: NPE de `layoutParams` en los swaps
de variant/orientación, `yogaRowLayout` que forzaba el ancho de fila al
spec (filas horizontales a 0), medición 0×0 de `CompoundButton` por el
path off-UI de texto, `pendingZero` que nunca re-medía controles sin
texto y `android.widget.Switch` sin drawables bajo `Theme.Material3`
(→ `SwitchCompat`). Linux en vivo (`dev --target linux`, GTK4 real):
monta natprobe, watch→rebuild→relaunch→remount en dos ciclos, scroll
con métricas completas. Path JS de `list` en Linux: `display:contents`
ya no anula la caja cuando la lista declara props/eventos de eje
(`needsBox`), `list` hace swap perezoso GtkFixed→GtkScrolledWindow
(`ensureListScroller`) y `columns` usa `flexBasis` absoluto recalculado
en `relayout` (margin fuera del shrink de Yoga — `1fr` real).
Overlays (ADR-0217): `createBottomSheet` con drag-to-dismiss DOM-free
(`pan`→`translateY`, `closeThreshold`), `createAnchoredPopover`/
`createAnchoredTooltip` (ancla `NodeRef|NodeRect`, hooks
`prepare`/`afterMount` en `createModalLike`, mount asíncrono con
`mountPending`) y `mountSduiOverlay` (envelope SDUI en overlay-host).
Combobox: la opción activa se anuncia `focused` — equivalente de
`aria-activedescendant` dentro del vocabulario semántico cerrado.

Anterior: 2026-10-12 (licencias — ADR-0173): código bajo
Apache-2.0 (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, `license` en
los `package.json`); especificación bajo CC-BY-4.0 + OWFa 1.0
(`LICENSE-SPEC.md`, `OWFA-1.0-Elur-Universal.md` — suscrito por el
titular, `/s/` + 2026-10-12); `TRADEMARKS.md` («compatible con Elur»
exige reporte `run-tck` en verde); DCO 1.1 en `CONTRIBUTING.md`; el
build copia la licencia de cada fuente declarada junto a los `.ttf`;
textos MIT restaurados junto a Yoga vendorizado y `libhermesvm.so`.
Anterior: 2026-10-12 (conformidad de host por terceros —
ADR-0172): la superficie `ElurBridge` es un dato normativo
(`hostAbi.ts` → Apéndice I generado, test de deriva contra backend y
hosts); el host declara `bridgeAbi` (fail-loud); el TCK certifica al
host — sesión con carril de host (identidad, frame, timers, ack) y
módulos con eco hostil y cero payloads inválidos; `run-tck --host` con
gate de versiones y reporte JSON; carriles TCK en CI. Linux: sesión
35/35, módulos 17/17 tras corregir JSON de replies, parser de
surrogates y `__elur_commit_ack` con frame 0. El estándar (un tercero
pasa el TCK) sigue abierto — PENDIENTES §12.
Anterior: 2026-10-08 (host Linux GTK4 — `update-semantics`
materializa a11y real (ADR-0171): vocabulario completo por instancia
GtkAccessible — `accessible-role` + update/reset de estados/props,
`accessible=false`→ROLE_NONE (STATE_HIDDEN no excluye del árbol AT-SPI),
tristate `checked` real, `disabled`→sensitive, `live`→
`gtk_accessible_announce` con gate `bornCycle` (paridad ARIA: el texto
de montaje no anuncia); verificado con pyatspi sobre examples/a11ysem
(árbol con roles/names/states correctos) y dbus-monitor del bus a11y
sobre examples/a11ylive (señal `Announcement` emitida con el mensaje).
`semantics.actions` queda gap declarado. Además el clip
`overflow:hidden` (ADR-0163) pasa a respetar `borderRadius` — GTK4
recorta a la border box redondeada con emitir `border-radius` en el
widget clip; verificado con examples/cliprad.
Anterior: 2026-10-08 (host Linux GTK4 — IME composition
(ADR-0166): GtkIMMulticontext paralelo observador (capture-phase, nunca
traga) → evento `composition` con fases reales + `input` con
`composing` + deferral de `value` durante composición; orden GTK medido
preedit-end→commit, `end` diferido por idle para que el commit lo gane
con el texto real y el pendiente drene tras ambos commits; verificado
end-to-end XTest con examples/imecomp (dead_acute+e → é + PROG
diferido). `spans` ADR-0147 implementados como PangoAttrList
(ADR-0167): rangos UTF-16→bytes clampeados, gdk_rgba_parse para
colores, fontSize/letterSpacing × fontScale_, href por gesture +
hit-test `pango_layout_xy_to_index` → `__elur_span_href`, y la medida
hereda los attrs del layout real del label. `stateStyle` ADR-0131
compila a pseudo-clases GTK en el provider del nodo (ADR-0168) —
verificado con examples/statestyle (hover/pressed reales). Transforms
de nodo (ADR-0038) por CSS transform nativo — las partes viajan como
dobles crudos (locale es_ES truncaría "1.4"→1 por strtod).
`animate`/`animate-exit` ADR-0023 por tick del frame clock (ADR-0169):
curvas por propiedad interpoladas entre keyframes (supera el first→last
de Android), iterations/delay/direction/fill completos, opacity +
transform por `animTf`; exit = widget zombie retenido en el GtkFixed
como overlay destruido por el free del tick — verificado con
examples/anim (enter slide+fade, pulso infinito alternate, exit
fade+drop 450ms exactos y remount limpio). `image src` remoto/data:
por libsoup async — pipeline ADR-0071 completo (ADR-0170): identidad
src+bucket, waiters dedup, LRU 16MB, presión live, cota 16MB/fetch;
verificado con examples/imgtest (http local + base64 + archivo).
Bug transversal corregido:
apps documento (sin router) montaban la raíz huérfana — `embedded.ts`
ahora emite el `insert-child {parentId:0}` del root documental, mismo
sentinel que el shell routed).
Anterior: 2026-10-08 (host Linux GTK4 — dos fixes nav-*:
(1) la ventana crecía en cada nav porque el sink de layoutIfDirty nunca
emitía el root (shell) → su ElurClip no recibía la caja Yoga y medía
por unión de hijos (~2·W con la entrante a +W); ahora el root también
emite — ventana 390×844 estable; (2) flash/stall al inicio del push —
relayout del mismo batch re-ponía la posición Yoga final a la entrante;
`navAnimating_` la exime del gtk_fixed_move hasta que el tick termina
— curva monotónica 390→0 verificada. ADR-0164 § correcciones.
ADR-0165 transiciones declarativas multiplataforma implementadas en
los 3 targets (registry DOM-free + `def` por flush JSON y binario —
ABI v11; web WAAPI, Android ViewPropertyAnimator, Linux frame-clock).
Anterior: 2026-10-08 (host Linux GTK4 — transiciones
nav-* (ADR-0164): entrante por tick-callback + saliente detachada como
overlay parallax (push/pop/fade), verificado con capturas mid-slide;
`custom` cae a system, swipe-back por gesto pendiente — ahora cubierto:
GtkGestureDrag en CAPTURE + `__elur_swipe_begin/commit/cancel` con
preview síncrono y settle frame-clock (ADR-0013 §6).
Anterior: 2026-10-08 (host Linux GTK4 —
`overflow:hidden` real: `ElurClip` (medida = caja Yoga) dentro del
`w` del nodo + `GtkWidget:overflow=hidden` clipea el fixed interno —
GtkFixed/Viewport no clipean por medida natural del hijo (ADR-0163);
el runner aísla `XDG_DATA_HOME` por ejecución — el kv persistido
divergía del SSR limpio, falsa regresión 6→39 en el marigram;
paridad intacta 6/13/20).
Anterior: 2026-10-08 (host Linux GTK4 — `text-input`
medido por contenido (off-UI layout + padding, espejo EditText) en
vez de la caja natural de GtkEntry: home divergentes 13→6; residuo
= grid px Yoga compartido con Android).
Anterior: 2026-10-08 (host Linux GTK4 — fontScale +
`--matrix`: semántica sp de Android con fuente `ELUR_FONT_SCALE` >
GSettings `text-scaling-factor` (watch = `onConfigurationChanged`,
reapply de declarado + re-medida de hojas) — ADR-0162; `--linux
--matrix` corre los 7 carriles, font-1.3/2.0 responden 119/146 nodos;
CI gana smoke de respuesta fontScale).
Anterior: 2026-10-08 (host Linux GTK4 — carril
`--screens`: `--deeplink <uri>` despacha `path?query` a
`__elur_deeplink` tras eval+drain (contrato Android ADR-0013) y el
runner realinea ids nativos→web por estructura DFS con descuento de
hijos absorbidos por `button` (ADR-0161): /ajustes comunes=39
divergentes=13, /puerto/a-coruna comunes=98 divergentes=20; smoke de
deeplink en CI bajo xvfb).
Anterior: 2026-10-08 (host Linux GTK4 — fuentes
declarativas: `fonts[]` de app+paquetes → `generated/fonts/` +
`fonts.json` → `FcConfigAppFontAddFile` + mapa declarada→real en el
host (fontconfig ignora alias runtime — probado); fix de parseo
`strtod` bajo `es_ES` que tragaba comas ajenas → `g_ascii_strtod`/
`g_ascii_dtostr` en todo el wire. Paridad web↔linux Mareas:
divergentes ≈100→13, solo-linux 12→0 — display:none fuera del
--trace (filtro cs.display del colector), fontSizePx inalcanzable
por rama VISUAL (fórmula lh×fs nunca aplicaba), residuo = grid px
de Yoga compartido con Android).
Anterior: 2026-10-08 (host Linux GTK4 — módulos ABI v7
vivos: `callCommand`/`cancelCommand` en el bridge, registry con ctl
reservado (handshake/epoch/subscribe/release-all) y
`permission.request` estándar (sin runtime-prompt — granted
declarado); bindings `state` builtin + `kv`/`location`/`i18n` por
paquete vía `bindings.linux` del plugin.json → registrar y
`module_sources.cmake` generados; kv persiste en
`~/.local/share/elur/<appId>/kv.json`, location=GeoClue2 async,
i18n=locales GLib+tm_gmtoff; plataforma `linux` añadida a los defs
TS y manifests de los tres paquetes).
Anterior: 2026-10-08 (host Linux GTK4 — fase 1 en
curso: runtime QuickJS-ng + ElurBridge (flush JSON, `flushOps`
in-process, timers GLib, `--trace` formato ElurTrace, `--rtl`,
`--now`), aplicador DisplayOp→widgets sobre `GtkFixed`, medida Pango
con wrap, árbol Yoga espejo de Android, EVENT_CONTRACT 4 con <!-- docgen:skip -->
pointer/contextmenu/key/hover (ADR-0159). Hallazgos resueltos:
crash de navegación por ownership GTK (floating ref → `ref_sink`
en `nodes_`), locale es_ES corrompiendo CSS/JSON (`LC_NUMERIC=C`),
`edgeOf` alineado (Inline/Block/fallback Left), leaf padding
widget-side (port `applyLeafPadding`), `G_APPLICATION_NON_UNIQUE`
para instancias paralelas. Carril `--linux` en `visual-parity.mjs`:
baseline Mareas web=168/linux=180/comunes=168/divergentes≈100 —
métrica Pango≠Chromium, misma clase que el punto de partida de
Android pre-convergencia. Detalle en `targets/linux/README.md`).
Anterior: 2026-10-07 (bytecode `.qjsc` en el host
Android — ADR-0157: `gen-qjsc` (`qjsc -b -C -s -s`, gate BC 28) +
`JS_ReadObject`/`JS_EvalFunction` en `elurBridge.cpp` + selección
simétrica a `.hbc`; medido on-device API 35: init quickjs 72.5→43.5 ms
(−40 %), assets −27 % vs hbc. Y bump QuickJS-ng vendored a
0.17.0@`60984dc` — ADR-0156, BC 27→28, oracle dev == runtime device).
Anterior: 2026-10-07 (carriles Android de la matriz de
paridad corridos en emulador API 35 — 21 ejecuciones 7 carriles × 3
pantallas: home converge 0 divergentes fuera de viewports; hallazgos
reales corregidos — dirección ambiente a Yoga `g_direction` por
`setViewport(…,rtl)` (ADR-0155), texto vacío puro mide 0×0 como CSS,
restore de densidad preserva override previo, runner lee `scheme` de
`elur.app.json`; divergencias restantes fichadas: labels de `button`
plegados en widget nativo + `list` display:contents — doc v5.5).
Anterior: 2026-10-07 (cierre del lote §11 resoluble sin
hardware: matriz de paridad multi-eje `visual-parity --matrix`
— ADR-0154, carriles vp320/390/768+dark+rtl+fontScale-android-only,
diff perceptual `--perceptual`, goldens por carril verificados en web;
corpus/oráculo `sticky` — caso wire nº 12 + `tests/layout/corpus-web/`
con `scrollY` fijado, 29 ok / 0 fail, `aspect-ratio` convergió;
gate doc↔código — ADR-0153, `gen-doc-data` + `check-doc-sync` con
bloques `docgen` y guard inline de versiones; métrica % compartido
honesta — host-code dev explícito, Mareas: 0 líneas Kotlin propias;
matriz de API Android generada en §15.3).
Anterior: 2026-10-07 (vocabulario semántico v3 — ADR-0152:
`expanded`/`invalid`/`required`/rango `valueMin-Max-Now-Text`/`actions`
y `checked:"mixed"` por `update-semantics`; evento universal `action`
nuevo — EVENT_CONTRACT_VERSION 3 <!-- docgen:skip --> — despachado desde
`performAccessibilityAction` en Android y CustomEvent `elur:action` en
web; tope aproximacion 21→23).
Anterior: 2026-10-07 (tabla de zonas generada desde tzdata
IANA — `cli/gen-zones.mjs` parsea TZif v2 + footer POSIX →
`zones.gen.ts` con transiciones reales 1970→2100; `zoneOffsetMinutes`
es búsqueda binaria, correcta también en historia pre-regla;
`ZONE_RULES_VERSION` 2).
Anterior: 2026-10-07 (re-medición Hermes vs QuickJS-ng con
bytecode — `cli/measure-engines.mjs`: el gap de init era parse, no
engine — bytecode qjsc lo reduce 80→7 ms; Hermes sigue ~2.5× en eval
payload y ~24 % en stress, qjsc gana tamaño (−25 %) y RSS; adopción de
`.qjsc` en host Android queda como decisión pendiente).
Anterior: 2026-10-07 (política de migración de snapshots —
ADR-0151: ventana `[MIN, CURRENT]` en `loadRestoreSnapshot` +
`NAV_STATE_MIN_VERSION` en hydrate/parseNavPayload, descarte fuera de
ventana con log por `console.log`, regla de bumps codificada — aditivo
no bumpa, ruptura sube `MIN`; payload de la app migra en
`state.restore()`/`accept()`).
Anterior: 2026-10-07 (Grupo A: scroll restoration tras
remount — `scroll` aditivo en NavStackSnapshot + tracker `__elur_sct` +
prop `scrollTop` web/Android (ADR-0148); gestión de foco — `focus`
aditivo + tracker `__elur_foc` + restore por `update-semantics focused`
en remount y pop-back + foco a11y `TYPE_VIEW_ACCESSIBILITY_FOCUSED` en
Android (ADR-0149); métrica % compartido — `cli/measure-shared.mjs`:
Mareas **90.7 % líneas / 91.4 % código** compartido, 0 archivos
exclusivos Android). Sticky post-layout (ADR-0150).
Anterior: 2026-10-07 (cierre de los menores de §8 + doc
v5.1: flag `--ssr` en build/dev (ADR-0141), tema SSR por
cookie/`Sec-CH-Prefers-Color-Scheme` + `data-elur-scheme` (ADR-0142),
paridad geométrica en CI — golden web por PR + nightly emulador
(ADR-0143), oráculo de layout certificado en Chromium con manifiesto de
divergencias Yoga↔CSS (ADR-0144), `measureRowNode` con la matemática
ADR-0140 → paridad Mareas **168/168, 0 divergentes**; reescritura
universal de Mareas sin parches de plataforma).
Anterior: 2026-10-06 (app de referencia `examples/mareas`:
SSR web + Android con un solo código; paridad visual Android ADR-0125;
documento web con metadata, `<head>` y enlaces ADR-0126; lecciones de DX y
plan por fases en propuesta interna «dx-y-paridad» → `PENDIENTES.md §8`).
Anterior: 2026-10-04 (verificación en dispositivo físico
Xiaomi charoite 25100RA69G API 36 — instrumentación 6/6: ATF,
UIAutomator, update-semantics end-to-end, composition IME con
InputConnection real; TCK 28/28 + módulos 16/16 on-device; Macrobenchmark
con traces perfetto válidos — cold ~971ms, warm ~350ms). Anterior:
2026-10-01 (grupos 2–4 del plan nativo
implementados: CESM `mode:"ring"` end-to-end NATIVE_ABI 6 (ADR-0105); <!-- docgen:skip -->
observabilidad de módulos — traza acotada + `elur debug` + codec
binario `elur.binary-codec` sobre ring CESM + `elur dev --json`
(ADR-0106); perfil de layout L1 + oráculo Yoga host-side 19/19
(ADR-0107); semántica a11y como op `update-semantics` DL_ABI 9 <!-- docgen:skip -->
(ADR-0108); protocolo composition-safe de text input +
`EVENT_CONTRACT_VERSION` 2 (ADR-0109)). Anterior: toolchain de
release ADR-0104 (elur.app.json, signing/AAB/splits, keep-rules,
16 KB, AAR hermesvm, `elur dev`, `plugin create/add`).

## Versiones de contrato vigentes

| Contrato | Versión | Archivo | ADR más reciente |
| --- | --- | --- | --- |
<!-- docgen:contracts-estado -->
| IR | 10 | `src/ir/schema.ts` | ADR-0127 (herencia de estilos de texto en el reconciler) |
| Display List ABI | 11 | `src/transport/format.ts` | ADR-0165 (`transition` custom lleva `str32` JSON con el descriptor declarativo) |
| Módulos nativos ABI | 7 | `src/native/manifest.ts` | ADR-0113 (CESM `cas`/`wait`/`notify`/`buffer`/struct) |
| Estado de navegación | 1 | `src/router/types.ts` | ADR-0012 |
| Snapshot de estado app | 1 | `src/app/state.ts` | Restauración de proceso |
| Envelope de eventos | 5 | `src/events.ts` | ADR-0179 (gestos desktop: hover/longPress/pan/submit/shortcut) |
| Vocabulario semántico | 3 | `src/ir/semantics.ts` | ADR-0152 (expanded/invalid/required/valueMin-Max-Now-Text/actions/mixed) |
| Bytecode Hermes | HBC 99 | `cli/gen-hbc.mjs` | ADR-0016 |
| Bridge host ABI | 1 | `src/backends/native/index.ts` | ADR-0158 |
| Envelope SDUI | 2 | `src/sdui/envelope.ts` | ADR-0182/0227 (envelope firmado v2: RFC 8785 JCS, domain separation, context binding, hash-chain; Ap. J) |
<!-- /docgen:contracts-estado -->

## Políticas vigentes (las que mandan)

- **Render móvil**: Platform Views (vistas del SO) por defecto
  (ADR-0009); RecyclerView para listas nativas (ADR-0054). Skia es
  superficie opt-in con gate de promoción — no el default. El texto
  de la v4.1 §7.1/§7.2 que dice «Skia renderer propio por defecto»
  está derogado; la política corregida vive en
  `../../planes/PROPUESTA-DOCUMENTO-MAESTRO-v5.md` §4.4/§5.5.
- **Worklets**: `MainThreadRunner` = contexto JS principal — en
  Android corre en `JsThread`, no en el hilo UI (ADR-0026).
  `UIThreadRunner` (ADR-0087): segundo contexto QuickJS en el hilo
  UI — instalado cuando el bridge declara cap `uiWorklet`; elegible
  solo para worklets con signals capturadas ligadas a claves
  compositor (whitelist cerrada `UI_STYLE_KEYS`); spring/schedule y
  worklets no elegibles delegan al `MainThreadRunner` (fallback
  declarado). En **web** los worklets elegibles corren en un `Worker`
  dedicado con watchdog de CPU (`WorkerRunner`, ADR-0189 — instalado
  por `mountWebApp`/`hydrateUniversal`); sin `Worker` disponible caen
  al hilo principal con warn declarado.
- **SDUI seguridad**: modelo de seguridad completo en ADR-0185 +
  hardening ADR-0188/0189 — keyring firmada en el cliente, `lastSeq`
  durable (`SeqStore`), grants por firmante (`worklets` default-deny),
  `src` literal sin `import()` y captures identificador en toda
  frontera de compilación, egreso por salto con pinning DNS
  (`pinHop`); residuales declarados en §J.6.5/§J.6.6.
- **Módulos nativos**: negociación por handshake
  (`services.modules.required|optional` → `__elur_module_ctl`);
  required ausente aborta el mount; optional entrega sentinel
  `unavailable` (nunca null implícito). Consumidor real:
  `examples/i18n/` con `@elurjs/i18n`.
- **Modo estricto**: `strictProps`/`strictEvents`/`strictStyles`
  filtran el vocabulario no soportado por backend (ADR-0086).

## Verificado en dispositivo (orzhofv4eu657h4l, 2026-09-28)

- Cadena `touch → click → handler → modelo → commit → adapter`
  completa con ElurTrace.
- Touch targets 48dp (ElurTouchTargets, renderer + lista nativa).
- Foco DPAD (`.F` + activación en fila reciclada), TalkBack bound,
  IME real (demo `tasks`: InputConnection + commit por teclado).
- fontScale runtime (ElurFontScale, WeakHashMap por View — cubre
  filas recicladas).
- Lifecycle: cold/warm/back/kill/rotación/swap engine — sin
  recreación donde corresponde, sin acumulación en background.
- i18n module end-to-end: `module: host`, setLocale en vivo.
- hostObjects end-to-end: `@elurjs/kv` `store` real —
  `store/set → SharedPreferences` (`elur_kv.xml` en disco), evento
  `changed` con `key` al JS, rehidratación tras `force-stop`
  (pid nuevo → 5 expenses). Paridad qjs+hermes del contrato
  (`tests/parity/kv-module.js`).
- App vertical en web (chromium, e2e): `tests/e2e/vertical.spec.ts`
  vía `E2E_APP` — add→fila keyed, `store: localStorage`,
  rehidratación tras reload del documento.
- Permiso SO real: `@elurjs/location` — diálogo del sistema para
  ACCESS_COARSE_LOCATION vía ElurPermissionGate; grant → fix
  `10.37,-75.45 ±20m`; deny → `permission_denied` → `geo: denied`.
- input→present: `touch→applyEnd` 0–3 ms, `touch→present` ~13–14 ms
  (release quickjs; `docs/benchmarks/raw/2026-09-28-input-chain*`).
- R6.2 UIThreadRunner (ADR-0087): segundo contexto QuickJS en el hilo
  UI — worklet write a ~60fps desde tid main; animación continúa
  durante busy-wait de 3s del JsThread (`worklet write #481` entre
  busy start/end, `examples/uiwk`); cancel aplica finals del corte
  (`x=124.4`); destroy purga ids vivos (`reset: ["uiwk-1"]`,
  idempotente). `kind:"spring"` (física en el tick del prelude —
  settle exacto x=200 bajo busy-wait) y `kind:"scroll"` (offset del
  RecyclerView directo al contexto UI — `s4=-651` durante busy-wait,
  parallax en `native-list` vía `repeat(scrollFx)`). Validación de
  capturas (B3 → Capa 7 formalizada en ADR-0090): el toolchain hace
  análisis de scope real del AST sobre el bundle emitido — todo
  identificador libre no declarado en `signals:{}`/`__mainCaptures:[]`
  ni global seguro **aborta el build** (exit 1, sin output; verificado
  con `leaked`/`console` en call-site literal). `__mainCaptures`
  documenta las capturas de closure main-only intencionales (pump de
  feedstress, worklet-2s de stress). El scanner runtime queda como
  red secundaria (warn en dev/tests; corregido el falso positivo de
  `it.likes.value`); en Hermes sigue inerte — `__src` estático
  (ADR-0088) cubre build + wire. Cap `uiWorklet` declarada en los dos
  motores de Android (Linux: MainThreadRunner declarado — hilo único, ADR-0181): `elurBridgeHermes` reenvía los specs por JSI al mismo
  contexto QuickJS del hilo UI — verificado en device con
  `engine=hermes` (write #121 durante busy-wait del JsThread, cancel
  detiene, finals `x=197.8` al modelo); unit+paridad qjs/hermes verdes.
  Extensiones del canal (ADR-0087 §gestures/§bind/§cesm/§conflicts —
  implementadas y **verificadas en emulador x86_64 + Hermes,
  2026-09-28, y en REDMI Note 15 Pro arm64 + Hermes, 2026-09-29**;
  unit+paridad 62/62 + APK verde): `dragFx`
  gesture-worklet (OnTouchListener → `__drag_<id>_dx|dy|p` al contexto
  UI, fn(dx,dy,phase)) — la caja siguió el dedo y persistió, writes
  `s6` a ~60fps DURANTE busy-wait de 3s del JsThread; `rowFx` en
  `repeat()` (eval síncrono dentro de `onBindViewHolder` — proxy `row`
  escribe compositor sobre el itemView con reset de identidad por
  reciclaje) — zebra visible por posición en bind inicial + reciclaje;
  CESM JS↔UI (`worklet(..., {cesm:{alias:region}})` — Region*
  workletSafe resuelto por el bridge del motor activo, lectura
  `slots::read/readAll` seqlock en el contexto UI, bag de regiones
  como último arg idéntico en ambos runners) — badge fade `s8`
  0.95→0.67 trackeando scroll real de región `ev:*`, también durante
  busy-wait; detección de conflictos compositor (bindOwner por
  `viewId:prop` — warn determinista una vez por par observado en
  logcat, claim liberado en done/cancel/dispose). La validación
  expuso y cerró 3 bugs reales: registro `dragFx` antes del bloque de
  estilo (binds compositor aún no registrados → emit abortado),
  muerte silenciosa de `kind:"bind"` en el tick (entrada sin `t0` →
  raw=NaN → removida como finished), y saturación de
  `parseElurColor` con `Double.toInt()` (ARGB>Int.MAX → blanco 50%).
  En device físico (REDMI Note 15 Pro, arm64, MIUI gesture nav):
  drag anclado al translate vigente (scratch-signal `dragOX/OY` +
  eval síncrono de phase-1 — sin teleport al re-agarre), `s7` CESM
  0.48→0.36 durante busy-wait, warn de conflicto en logcat.
  Composición (ADR-0089, 2026-09-29): `kind:"seq"` —
  `withSequence`/`withRepeat` corren los tramos en serie dentro del
  contexto UI (drivers de tramo compartidos `__uiwkStepTiming/
  __uiwkStepSpring`, claims = unión de binds); settle post-release
  de drag — `VelocityTracker` alimenta `__drag_<id>_vx|_vy`, el
  worklet decide en `p=0` y `release{drive,target,commit,spring}`
  arma un spring in-context (commit → done con la decisión en
  finals; snap-back → rearma); `swipeDismiss` es el helper
  declarativo sobre ese canal. **Verificado en emulador x86_64 +
  Hermes y en REDMI Note 15 Pro arm64 + Hermes (2026-09-29)**:
  seq mid-flight→`seq done` con la caja de vuelta en 0,
  `repeat done` ×3, seq completada durante busy-wait de 3s del
  JsThread (`s3=138.84` intercalado con busy start/end en físico),
  drag corto → snap-back a x=0, drag largo → caja fuera de
  pantalla + `verde dismissed` por finals, y **fling puro** —
  swipes de 82-86 lógicos (< umbral 96) a >800 lógicas/s
  comprometieron el dismiss por velocidad exclusivamente.
  Smoke del prelude en qjs 17/17 + unit 36/36 + paridad 59/59
  qjs+hermes.
  Detalle en propuesta interna «ui-worklet-capacidades-exclusivas».
- Nested-stack UX real (navdemo, 2026-09-28): push `/detail/42` sobre
  tabs-shell, hw-back pop, tab-switch Inbox↔Enviados.
- Deeplink E2E (`elur://app/*` → `__elur_deeplink` → router.push):
  warm `elur://app/detail/7` (onNewIntent, singleTask) y cold
  `elur://app/detail/9` desde proceso muerto — ambos renderizan la
  pantalla detalle.
- TalkBack real (servicio `marvin.talkback/.TalkBackService` bound):
  `label`→`contentDescription` en botones ("Abrir detalle", "Volver",
  "Sumar mensaje") y tabs shell nativas (`navigation_bar_item` con
  `selected`); tap = foco a11y + anuncio TTS por stream
  `AUDIO_USAGE_ASSISTANCE_ACCESSIBILITY`; doble-tap = `ACTION_CLICK`
  → handler `goDetail` → navegación — la acción a11y alcanza el
  handler JS completo.
- 2026-09-29, mismo dispositivo (Hermes HBC 99):
  - **Swipe-back nav (ADR-0013)**: edge-drag → parallax pop, commit
    por umbral/velocity y cancel verificado con swipes reales;
    predictive back de MIUI conduce el mismo driver.
  - **Exit animations (ADR-0023)**: bug de orden encontrado —
    `remove-child` desprendía la vista antes del `delete-node`, el
    anim corría invisible. Fix: reparent al `ViewOverlay` raíz en
    coords de pantalla (no cuenta en `childCount` → no confunde el
    "top screen" de nav), descendientes protegidos, remoción en
    `endAction` — chip fade+shrink visible 2516 ms en físico.
  - **Imágenes remotas (ADR-0035)**: picsum sobre datos móviles —
    fetch inicial, recycling en scroll rápido, LRU hit instantáneo al
    volver, bucket 720px en detalle, evicción >16 MB cap sin errores,
    deep scroll a item ~598 con `upd` vivo. Cero fallos
    `ElurImageService`.
  - **Tab restore (bug nuevo)**: tras restore el BottomNavigationView
    nacía con item 0 seleccionado pese a `activeTab` distinto —
    `setTab` early-returnaba y el tab quedaba muerto. Canal
    `update-props(shell, {activeTab})` JS→host lo fija; verificado
    con rotación (save/restore real).
  - **Commit-por-frame (ADR-0028)**: ring `recentCommits` — 128
    commits con `f` contiguos únicos, mediana 10 ms (~85/s bajo panel
    120 Hz), ops/commit 2.1, `jsq` 0/máx 11, `pendingAcks` 2,
    `deferredByAck` 0, `stale` 0, apply mediana 0.19 ms. El hallazgo:
    `onGlobalLayout` de `ElurListView` reportaba scroll en cada
    relayout (~76 dispatch/s espurios → segundo commit ~1 ms tras el
    de frame, 48% pares). Con dedup por {y,vh}: 4/127 residuales —
    ops de eventos reales drenadas por el pull `__elurFlush`
    (excepción documentada del ADR), `scrollEv` de ~76/s a 2 totales.

## Pendientes estructurales abiertos

- **DX y paridad web/Android** (propuesta interna «dx-y-paridad»,
  `PENDIENTES.md §8`): el backend web no aplica el perfil L1 (ADR-0107);
  falta hoja base del documento web; pantallas/scroll con receta manual y
  transiciones web sin recorte; `ui``` sin `${() => expr}` ni
  regiones dinámicas; sin herencia de estilos de texto, tema, estados
  visuales ni registro de fuentes; dos fuentes de rutas; hidratación sin
  negociación de módulos; host embebido sin timers; lista nativa no
  escribible con `ui```; sin SSG universal; `canvas` Android sin
  densidad.

- **Módulos nativos** (detalle en
  propuesta interna «modulos-nativos» §17/§19): el bloque ABI v5 quedó
  implementado — `SharedRegionDecl`→type-strings (ADR-0092),
  `permission.request` estándar (ADR-0093), dispatch `worker` +
  `timeoutMs` + reply-única en el registry (ADR-0094) y el carril
  **TCK-módulos** `runModuleTck`/`ElurTckModule.kt` (ADR-0095) y
  `moduleAbi` declarado por el host en el hello con verificación
  fail-loud `abi_mismatch` (ADR-0098) y resolución **ambient** de
  handles estilo RN — `resolveModule`, facades de paquete sin arg
  (ADR-0099) — más auto-declaración por import (`declareModule`,
  ADR-0100). Modelo de consumo completo en
  propuesta interna «modelo-de-consumo»; ya implementados también:
  resolución `X.<plataforma>.ts` en el bundler + `Platform` como
  --define + `mountApp` único con `mount.<p>.ts` e `index.web.ts` de
  auto-registro web por paquete (ADR-0101), merge gestionado de
  permisos a AndroidManifest + `ElurModuleRegistrar.kt` generado +
  sourceSets de paquetes gestionados (ADR-0102/0103,
  `cli/gen-host-integration.mjs`) y `elur create`/`elur doctor`
  (ADR-0103) — detalle completo del toolchain en
  propuesta interna «toolchain-y-distribucion». Además, toolchain de
  release implementado (ADR-0104): `elur.app.json` consumido por el
  build (applicationId/version/scheme/engine), `signingConfigs.release`
  por `keystore/release.properties` o env + `--aab`, `--splits` por ABI +
  keep-rules R8 generadas del grafo de plugins, linker flag 16 KB en
  los `.so` del repo + verificación ELF en `elur doctor`, motor Hermes
  publicable como AAR local (`:engines:hermesvm` → `elur engines` →
  `dist/maven`), `elur dev` (watch → rebuild → assets al canal dev
  `/data/local/tmp`) y `elur plugin create`/`add` (scaffold +
  instalación en consumidor). Cerrado además el grupo pendiente:
  CESM `mode:"ring"` byte-SPSC implementado end-to-end con ABI 6
  (ADR-0105; el ADR-0096 fijó la semántica que se mantuvo),
  observabilidad completa — `ElurTrace` runtime acotada + `elur debug` +
  codec binario opt-in `elur.binary-codec` sobre rings CESM +
  `elur dev --json` NDJSON (ADR-0106), y el carril del v5 §9.2: perfil
  L1 de layout + oráculo Yoga host-side contra el engine vendored
  (19/19, ADR-0107; vendored bumped a 3.2.1 por ADR-0110 — corpus
  intacto), semántica a11y como op dedicada `update-semantics`
  con TCK T4 (ADR-0108, DL_ABI 9) y protocolo composition-safe de <!-- docgen:skip -->
  text input con evento `composition` + deferral de `value` en ambos
  backends (ADR-0109).
  Detalle completo en `docs/IMPLEMENTACION-NATIVA-v5.md`.
- **Residuales no bloqueantes**: firma de publicación real (del
  publisher, R7.1); ~~publicación externa de paquetes npm~~ (resuelto
  2026-11 — 6 paquetes modulares `@elurjs/{universal,android,linux,linux-x64,windows,windows-x64}@0.2.1`
  en registry.npmjs.org con `elur add`, binarios prebuilt x64 y CLI
  Node.js 20+ sin exigir Bun — ADR-0223/0224; queda AAR/Maven —
  propuesta interna «i18n-libreria-separada» §residual);
  aceptación final de la matriz R7.8.
  (R7.3 cerrado 2026-09-30: el host loguea `dlAbi`/`moduleAbi`/
  engine/fp del manifiesto al init — `MainActivity.kt`).
- **Plataformas**: Linux nativo implementado (GTK4, TCK 36/36 — incl. platform views + gaps certificados, ADR-0181);
  Windows nativo implementado (WinUI 3, ADR-0220 — `text-input`
  incluida: resuelto 2026-11-19 con `IXamlMetadataProvider`
  code-only + merge en `OnLaunched`; verificado con typing real
  y eventos en Win10 22H2 unpackaged y Win11 empaquetado);
  macOS y ChromeOS
  pendientes (ADR-0180 — Tauri descartado); iOS pendiente
  (ADR-0010, requiere Mac); 120 Hz diferido por scope.
- Heap JS en métricas: sin API de engine (ausencia aceptada).

## Cierres recientes

- **Primera app de terceros** (2026-11-20) — **PetRutine** (`mi-demo`,
  `com.example.midemo`): aplicación construida por un desarrollador
  externo al autor usando únicamente los paquetes npm públicos
  (`elur create --template sdui` sobre `@elurjs/universal@0.1.13`).
  El mismo `src/app.ts` corre en web (`targets/web/dist`), Android
  (`targets/android` materializado) y Windows nativo
  (`elur-windows.exe` WinUI 3 compilado y lanzado — `hostInit ok`,
  `eval app 1` en `elur-run.log`). Cierra el hueco «nadie externo ha
  construido algo con Elur»; el estándar de conformidad de terceros
  (§12 de PENDIENTES) sigue abierto solo en su parte de **host**
  (aplicador propio + reporte `run-tck --host`).
- **Distribución modular + CLI sin Bun** (2026-11) — 6 paquetes
  `@elurjs/{universal,android,linux,linux-x64,windows,windows-x64}@0.2.1`
  públicos en npm: `elur add <plataforma>` estilo Capacitor, hosts
  prebuilt x64 (`elur-windows.exe` + `elur-linux` sin compilar) y el
  toolchain completo (`create`/`dev`/`build`/`sdui`/SSR/gateway) corriendo
  sobre Node.js 20+ con cualquier package manager — Bun ya no es
  requisito del consumidor (ADR-0223/0224).
- **App de referencia Mareas** (2026-10-05) — `examples/mareas`: tablas de
  marea de 11 puertos con SSR web (páginas file-based en `app/`,
  metadata por página, `<a href>` + hidratación) y Android (`entry.ts` +
  `app.ts`) sobre las mismas pantallas `ui```, diseñada con la skill
  `frontend-design` (sistema "carta náutica", modos día/noche,
  responsive por flex: 1 columna en móvil, 3 en escritorio/tablet).
  Verificado: Playwright con Chrome del sistema (búsqueda, navegación sin
  recarga, favoritos, días, back, idioma, tema, persistencia kv web,
  0 errores) y emulador Pixel 7 API 35 (recorrido con uiautomator,
  permiso de ubicación real, persistencia tras reinicio, simulación
  tablet). Destapó 6 divergencias de render Android (ADR-0125) y 3 huecos
  del documento web (ADR-0126); el resto de parches de la app está
  analizado en propuesta interna «dx-y-paridad» con plan por fases
  (`PENDIENTES.md §8`). El bug de salto/scroll horizontal en las
  transiciones del router web quedó resuelto por ADR-0128
  (`PENDIENTES.md §3.3`).

- **§5.13b tooling de tests: adoptado** (2026-10-03) —
  **fast-check**: property tests del wire en
  `tests/unit/test-wire-property.test.ts` — arbitrarios derivados del
  propio `wireSchema` (un op nuevo en la tabla obtiene cobertura sin
  tocar el test) + decoder espejo que lee la misma tabla: P1
  determinismo byte-exact, P2 `opCount` == hojas expandidas, P3
  roundtrip decode(encode) ≡ proyección por guardas, P4 límites.
  **Hallazgo real**: `str16` >0xffff B y navState >0xff entradas
  truncaban el prefijo en silencio (desync del frame) → fail-fast en
  los 3 encoders (format.ts + dlEncoderQjs/Jsi).
  **axe-core**: `tests/unit/test-axe-a11y.test.ts` (jsdom) — pantalla
  con semántica completa → 0 violaciones; pantalla rota → `image-alt`
  detectado (la señal no pasa vacuamente).
  **androidx.test on-device**: `app/src/androidTest/` con ATF
  (`AccessibilityChecks` de espresso-accessibility valida la
  jerarquía real en cada check) + UIAutomator (cold launch fuera de
  proceso) — `connectedDebugAndroidTest` 4/4 en emulador.
  **Macrobenchmark**: módulo `:benchmark` (`com.android.test`) con
  cold/warm `StartupTimingMetric` (benchmark-macro 1.5.0);
  `profileable` en el manifest; `dropShaders.throwOnFailure=false`
  (MIUI no entrega el broadcast de profileinstaller a apps
  force-stopped — en AOSP sigue intentándose). `StartupTimingMetric`
  exige slices que no todos los entornos emiten (emulador TCG sin
  UI/RT; MIUI sin `launching` de system_server) → `Assume` skip
  honesto. Verificado en dispositivo físico (Xiaomi charoite
  25100RA69G, API 36, 2026-10-04): traces perfetto válidos por
  iteración; `android_startups` extrae **cold 991/966/955ms** y
  **warm 402/350/274ms** (intent→primer frame); fallback `am start
  -W` mide cold launch real **762/766/767ms**. En emulador Pixel_7
  API35 el mismo fallback midió 465/436/443ms (2026-10-03).
- **§5.8 delegado de layout por subárbol: implementado** (ADR-0122,
  2026-10-03) — `layout` StyleKey marca el nodo por `update-style`
  (JsThread-confined); Yoga 3.2.1 prohíbe measure func con hijos, así
  que el delegado corre post-pasada: `customMeasure` fija dims auto y
  `customLayout` sustituye rects de hijos directos. `layoutParams`
  prop portable (web: `approx`, ignorada explícita). `masonry` de
  referencia (greedy por columna, `columns`/`gap`) verificado
  on-device — columnas 487px+gap21, box auto=col más alta. 3/3 JVM +
  14/14 paridad + 28/28 test-ir.
- **§5.6/§5.7 evaluados y acotados** (2026-10-03) —
  **Skia**: `canvas` con `renderPolicy:"custom"` pinta por
  `libelur-skia.so` raster (ADR-0123): flat-pool JNI del draw-list
  ADR-0020 completo, cap `skia` por `supportsSkia()` en ambos bridges,
  degradación a views con warn. On-device: mismo draw-list en views y
  Skia → salida píxel-equivalente; 31/31 test-ir + 17/17 paridad.
  Primer píxel Skia real del framework — el renderer del árbol
  completo (hit testing/foco/IME/a11y/GPU) queda abierto tras el gate
  §7.1.
  **Taffy**: PoC externa en `tests/layout/taffy-poc` (ADR-0124):
  paridad con GridDelegate; gap = fr/spans/intrinsic tracks; adopción
  diferida — encaje natural como delegado built-in tras `layout:"grid"`.
- **§5.4 layout fuera de L1: cerrado honesto** (2026-10-03) —
  `GridDelegate` built-in (columns uniformes, fila al máximo)
  certifica que el mecanismo ADR-0122 generaliza: on-device 3 cols
  ×321px, filas a máx de hijas (y=173), 4/4 JVM. `aspectRatio`×
  min/max certificado en corpus 31/31 (main explícito manda; cross
  deriva por ratio y clampa por dim sin back-prop). **sticky**
  implementado (ADR-0150) — ajuste visual post-layout, no canal
  scroll→layout; **inline** excluido — motor de texto, no modelo de
  cajas.
- **R7.7 energía: cerrado** — medida real unplugged 2026-09-28
  (fuel gauge, adb WiFi, Xiaomi charoite, 2 sesiones × réplicas):
  ventana 180s estable — workload fling sostenido 7.3µAh/min
  (22µAh ×2) vs idle pantalla-encendida 4.7µAh/min (14µAh) →
  margen ≈ +2.6µAh/min (~0.16mA); ventanas de 60s son ruido del
  contador (~10µAh/tick). Sin drenaje patológico (scrollEv
  11748/fps52 confirman workload real). Raw en
  `benchmarks/raw/2026-09-28-*`.
- **R7.8 resto**: ninguno — paquetes reales i18n+kv+location
  cubren comandos, hostObjects, fallback web y permisos SO
  reales.
