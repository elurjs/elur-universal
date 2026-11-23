# Registro de ADRs

Los textos formales se redactan en Phase 1. Estado y evidencia: documento
maestro §A.3.1.

> **Nota**: ADR-0002…0012 existen solo como entrada de índice — sus
> decisiones viven en el documento maestro v4.1 y nunca se extrajeron a
> archivo propio. El registro formal con archivo comienza en ADR-0013.

| ADR | Tema | Estado |
| --- | --- | --- |
| ADR-0002 | Modelo transaccional render/update + detach/destroy | Implementado y validado (v4.0) |
| ADR-0003 | Reconciler único en Capa 3, backends = aplicadores puros | Implementado y validado (v4.0) |
| ADR-0004 | Hermes prod / QuickJS-ng fallback | Confirmado (v4.0) |
| ADR-0005 | Virtualización manual sobre FrameLayout | Resuelto |
| ADR-0006 | Keyed diff con índices relativos | Resuelto |
| ADR-0007 | Text input composition-safe, flujo usuario-driven | Resuelto |
| ADR-0008 | Transporte binario default, JSON debug | Resuelto |
| ADR-0009 | Platform Views default; Skia opt-in con promotion gate | Resuelto |
| ADR-0010 | iOS bridge: JNI vs Objective-C++ | Pendiente (requiere Mac) |
| ADR-0011 | Nodo `shell` en el IR (navegación estructural) | Resuelto (v4.1) |
| ADR-0012 | Ops semánticas nav-push/pop/replace en Display List | Resuelto (v4.1) |
| ADR-0013 | Transiciones de navegación (stack): `NavigateOptions.transition` → nav-* → WAAPI/ViewPropertyAnimator | Resuelto (Phase 1.5 — swipe-back/parallax verificado en físico 2026-09-29) |
| ADR-0014 | `list.renderItem` admite factory por item | Resuelto (v4.1) |
| ADR-0015 | Header versionado (magic+abi) en Display List binario | Resuelto (v4.1) |
| ADR-0016 | Runtime Hermes V1 en Android: artifacts y jsi | Resuelto (Phase 1) |
| ADR-0017 | Encoder nativo del Display List (flushOps/encodeOps) | Resuelto (Phase 1) |
| ADR-0018 | Árbol Yoga único en C++ (P1-TREE, op 17 en uso) | Resuelto (Phase 1) |
| ADR-0019 | SSR universal + hidratación por data-elur-id | Resuelto (Phase 1 · §1.5) |
| ADR-0020 | canvas draw-list serializable (Skia opt-in) | Resuelto (Phase 1 · §1.2) |
| ADR-0021 | text-input completo + evento `select` | Resuelto (Phase 1 · §1.3) |
| ADR-0022 | deep links: `__elur_deeplink` → router.push | Resuelto (Phase 1 · §1.3) |
| ADR-0023 | prop `animate` declarativo serializable → WAAPI/ViewPropertyAnimator | Resuelto (Phase 1.5 — exit verificado en físico 2026-09-29; worklets por ADR-0087/0089) |
| ADR-0024 | estilos reactivos por clave + vocabulario `StyleKey` expandido | Resuelto (Phase 1 · IR_VERSION 4) |
| ADR-0025 | worklets: contrato `worklet()`/`.worklet` + runner pluggable con fallback | Aceptado (UIThreadRunner nativo: ADR-0087) |
| ADR-0026 | threading Android: runtime JS en `HandlerThread` dedicado | Aceptado (implementado — prerequisito de UIThreadRunner) |
| ADR-0027 | ui`` acepta arrays de hijos + scope de signals por fila | Aceptado (implementado) |
| ADR-0028 | commit por frame en host embebido (batching real, F02) | Aceptado (implementado — verificado en host Android 2026-09-29) |
| ADR-0029 | render commit latest-wins en ScreenHost (F07) | Aceptado (implementado) |
| ADR-0030 | destrucción recursiva explícita + IDs monotónicos (F01/R1.3/R1.4) | Aceptado (implementado) |
| ADR-0031 | scopes formales de propiedad + pool LRU de filas + métricas (R1.1/R1.2/R1.5/R1.6, IR v5) | Aceptado (implementado) |
| ADR-0032 | commit de navegación con estado autoritativo depth/v/stack (R3.1, DL_ABI v3) | Aceptado (implementado) |
| ADR-0033 | lista virtual: ventana materializada + feed de scroll normalizado (R5.4, IR v6) | Aceptado (implementado) |
| ADR-0034 | attach-event con u8 class + strictStyles + Yoga %/auto + matriz de capacidades (R4.6, DL_ABI v4) | Aceptado (implementado) |
| ADR-0035 | pipeline acotado de imágenes remotas Android: executor fijo + LRU bytes + single-flight + downsampling (R5.5) | Aceptado (implementado — validado en dispositivo 2026-09-29) |
| ADR-0036 | data por entry en SPA: `dataUrl` consume el SSR una vez + `loadData` hook + endpoint `/__elur-js/data` (R3.6) | Aceptado (implementado) |
| ADR-0037 | IR serializable: `renderItem` por id + `UIResult.factories` runtime (F12, IR v7) | Aceptado (implementado) |
| ADR-0038 | transforms de compositor: translateX/Y, scaleX/Y, rotate (R6.1, IR v8) | Aceptado (implementado) |
| ADR-0039 | `ReconcilerHandle.destroy()` postorder + ownership de handlers por pantalla + `ScreenCtx.onCleanup` + Scope.dispose tolerante + ScreenHost.closed (V02/V03) | Aceptado (implementado) |
| ADR-0040 | lane outbound embebido: barreras estructurales, overflow→flush temprano, acks acotados con defer (V04) | Aceptado (implementado) |
| ADR-0041 | diff keyed con treap implícito O(n log n) + rechazo estricto de `irVersion` en createReconciler (V06/V07) | Aceptado (implementado) |
| ADR-0042 | `/__elur-js/data` endurecido: same-origin, Request sintético, no-store, errores genéricos + `meta.hasLoader` generado + `onError` en ScreenHost (V08) | Aceptado (implementado) |
| ADR-0043 | Aplicador DOM único `applyDomOp` con estrategia create/adopt: mount e hidratación comparten switch, índices O(1) y reglas (V09) | Aceptado (implementado) |
| ADR-0044 | Descriptor de runtime explícito: identidad de motor y capacidades declaradas por el host | Aceptado (implementado) |
| ADR-0045 | NavStatePayload versionado y restauración de scroll settle-aware | Aceptado (implementado) |
| ADR-0046 | Harness de paridad y build de assets fail-closed | Aceptado (implementado) |
| ADR-0047 | Envelope de evento normalizado (web ≡ Android) | Aceptado (implementado) |
| ADR-0048 | Sesión embebida con estados (EmbeddedHost) | Aceptado (implementado) |
| ADR-0049 | strictStyles valida valores + semántica `as` portable | Aceptado (implementado) |
| ADR-0050 | update-style tipado en el Display List (ABI v5) | Aceptado (implementado) |
| ADR-0051 | Plugin SDK: `defineNativeModule` + ModuleRuntime + ModuleRegistry | Aceptado (implementado) |
| ADR-0052 | Harness de benchmarks reproducibles (capa DOM-free) | Aceptado (implementado — mitad on-device cubierta por benches 2026-09-27/28) |
| ADR-0053 | Fling target nativo (`ty`) y pool estructural de filas | Aceptado (implementado) |
| ADR-0054 | Lista nativa: `renderPolicy` sobre el nodo `list` (ABI v6) | Aceptado (implementado) — eje de ventana refinado por ADR-0056 |
| ADR-0055 | CESM: CrossEngineSharedMemory, núcleo mínimo para worklets | Aceptado (implementado) |
| ADR-0056 | Lista: dos ejes ortogonales — `renderPolicy` (superficie) vs `list.materialization` (propietario de ventana) — IR v9 | Aceptado (implementado) |
| ADR-0057 | Pool estructural: firma de reciclaje por keys aplicadas + op `reset-node` (U03, DL_ABI v7) | Aceptado (implementado) |
| ADR-0058 | Scope provisional de montaje con commit/rollback — reconciler transaccional + teardown explícito (U10) | Aceptado (implementado) |
| ADR-0059 | Traza on-device U01 + productor único de scroll por nodo (U08 parcial) — heap QuickJS 8→64 MiB | Aceptado (implementado) |
| ADR-0060 | `list-update` como patch preciso por campo (U05) — campos ligados por plantilla, effect por key, `removed[]` (DL_ABI v8) | Aceptado (implementado) |
| ADR-0061 | Elegibilidad de plantilla para lista nativa (U06) — bindings de entorno, tipos, eventos y layout del perfil de fila | Aceptado (implementado) |
| ADR-0062 | Invalidación del adapter de lista nativa (U07) — notifyItemChanged+payload, viewType=versión de plantilla, keyToIndex O(1), pseudo-id por holder, onViewRecycled + bindGuard | Aceptado (implementado) |
| ADR-0063 | Autoridad por fuente de eventos (U08) — coalescencia `name\|identidad`, `data.node`, CESM por fuente, origen honesto en filas, detach/reconnect real de scroll | Aceptado (implementado) |
| ADR-0064 | Punto único de admisión de commits (U09) — `flush()` como única puerta, cota dura HARD_PENDING con fallo explícito, `list-update` coalescible por (id,key) | Aceptado (implementado) |
| ADR-0065 | Runtime de sesión (U11) — suspend real, epochs estampados, ready/failed, teardown ordenado (GC explícito + fuga del global CESM), TCK de sesión | Aceptado (implementado) |
| ADR-0066 | Perfil de layout declarado (U12) — override shorthand/longhand, alignItems/alignSelf reales, space-between, style-state por nodo, safe-area/IME universal, cache de medidas | Aceptado (implementado) |
| ADR-0067 | Sesión robusta y procedencia de build (U13) — singleTask, init idempotente con teardown defensivo, tokens de destroy, época con dueño cross-bridge, host state sin sello, rejection tracker, manifest verificado + fingerprint, perfil release | Aceptado (implementado) |
| ADR-0068 | Metodología de benchmark: correctness antes que timing, réplicas alternadas y carril verificable (U14) | Aceptado (implementado) |
| ADR-0069 | Schema de wire cerrado y corpus común de codecs (U15) | Aceptado (implementado) |
| ADR-0070 | Modelo público de aplicación y composition root común (U16) | Aceptado (implementado) |
| ADR-0071 | ImageService extraído + TCK de plataforma on-device | Aceptado (implementado) |
| ADR-0072 | Par compilador+runtime Hermes declarado y verificado | Aceptado (implementado) |
| ADR-0073 | Corpus de semántica cross-engine y frontera del lowering ES5 | Aceptado (implementado) |
| ADR-0074 | Perfil i18n: formateo DOM-free con datos CLDR embebidos | Aceptado (implementado) |
| ADR-0075 | Back predictivo, restauración de NavState y layout adaptativo | Aceptado (implementado) |
| ADR-0076 | Contrato de módulos nativos, capa 1 (ABI v3) | Aceptado (implementado) |
| ADR-0077 | Manifiesto de plugin `elur.plugin.json` y `elur plugin sync` | Aceptado (implementado) |
| ADR-0078 | Extracción de i18n a `@elurjs/i18n` | Aceptado (implementado) |
| ADR-0079 | Host Objects por handles ligados al epoch de sesión | Aceptado (implementado) |
| ADR-0080 | Platform Views como primitiva de contrato | Aceptado (implementado) |
| ADR-0081 | Codegen del DSL cerrado de módulos (capa 4) | Aceptado (implementado) |
| ADR-0082 | Variante web de módulos nativos (`fallback.web`) | Aceptado (implementado) |
| ADR-0083 | Perfiles dev/release: engine declarado en el manifiesto | Aceptado (implementado) |
| ADR-0084 | Instrumentación base: métricas acotadas y exportables | Aceptado (implementado) |
| ADR-0085 | Medición agrupada en main: collect → drain → re-dirty | Aceptado (implementado) |
| ADR-0086 | Matriz de capacidades de props y eventos + modo estricto | Aceptado (implementado) |
| ADR-0087 | UIThreadRunner: segundo contexto QuickJS en el hilo de UI | Aceptado (implementado) |
| ADR-0088 | Extracción estática de `worklet.src` en build (`__src`) | Aceptado (implementado) |
| ADR-0089 | Composición de animaciones (`kind:"seq"`) y settle post-release de drag | Aceptado (implementado) |
| ADR-0090 | Linter estático de capturas de worklet (Capa 7 — rechazo en build) | Aceptado (implementado) |
| ADR-0091 | Router de `@elurjs/core` vs router universal: límite de capas | Aceptado |
| ADR-0092 | `SharedRegionDecl` normalizado a type-strings del DSL (ABI v5) | Aceptado (implementado) |
| ADR-0093 | `permission.request` como comando estándar del ABI (ABI v5) | Aceptado (implementado) |
| ADR-0094 | Dispatch `worker`/`any` y `timeoutMs` en ModuleRegistry | Aceptado (implementado) |
| ADR-0095 | Carril TCK-módulos (`elur.tck` + `runModuleTck`) | Aceptado (implementado) |
| ADR-0096 | CESM `mode: "ring"`: deferral con semántica fijada | Superado por ADR-0105 (ring implementado con la semántica fijada aquí) |
| ADR-0097 | Tooling de plugins diferido: `create`, `add`, debugger, codec binario | Superado: `create`/`add` por ADR-0104; debugger + codec + logs por ADR-0106 |
| ADR-0098 | `moduleAbi` declarado por el host en el handshake | Aceptado (implementado) |
| ADR-0099 | Resolución ambient de módulos (facades estilo RN) | Aceptado (implementado) |
| ADR-0100 | Auto-declaración de módulos por import (`declareModule`) | Aceptado (implementado) |
| ADR-0101 | Resolución por plataforma en build + `Platform` + `mountApp` | Implementado |
| ADR-0102 | Merge de permisos `plugin.json` → `AndroidManifest` en build | Implementado |
| ADR-0103 | Registrant de módulos generado + ownership híbrido del proyecto nativo | Implementado |
| ADR-0104 | Toolchain de release: signing, AAB, splits, keep-rules, 16 KB, motores AAR, `elur dev`, `plugin create/add` | Implementado |
| ADR-0105 | CESM `mode: "ring"`: byte ring SPSC end-to-end (NATIVE_ABI 6) | Implementado |
| ADR-0106 | Observabilidad de módulos: traza acotada, `elur debug`, codec binario sobre ring CESM, `elur dev --json` | Implementado |
| ADR-0107 | Perfil de layout L1 + oráculo Yoga host-side contra el engine vendored | Implementado |
| ADR-0108 | Semántica de accesibilidad como op `update-semantics` (DL_ABI 9, TCK T4) | Implementado |
| ADR-0109 | Protocolo composition-safe de text input + evento `composition` (EVENT_CONTRACT 2) | Implementado |
| ADR-0110 | Yoga vendored 2.0.1 → 3.2.1 (C++20, `Errata::None` explícito, corpus intacto) | Implementado |
| ADR-0111 | Hot reload con estado (devSeq + snapshot de proceso / sessionStorage) + linter de módulos completo | Implementado |
| ADR-0112 | Métricas nativas reales — `nativeYogaNodeCount` (g_nodes JsThread) + heap JS (`JS_ComputeMemoryUsage`/`getHeapInfo`) muestreados a `ElurMetrics` | Implementado |
| ADR-0113 | CESM proyección ampliada — cas, waitVersion/notify, buffer(), bytes, strings, structs + ringWait; NATIVE_ABI 7 | Implementado |
| ADR-0114 | Deps androidx — core explícito, activity unifica back (ComponentActivity+OnBackPressedCallback), window viewport eager, tracing Perfetto, profileinstaller baseline | Implementado |
| ADR-0115 | Coil 3 como fetch+decode remoto de imágenes delegado en ElurImageService (capa JVM intacta) | Implementado |
| ADR-0116 | Medida de texto off-UI: PrecomputedTextCompat+StaticLayout en el hilo JS para hojas TextView (87% sin latch on-device) | Implementado |
| ADR-0117 | Semántica v2 (SEMANTICS_VERSION 2): checked/selected/disabled/hint/focused/focusable — state a11y+widget, foco pendiente pre-attach | Implementado |
| ADR-0118 | Vocabulario Yoga 3.2.1: alignContent, aspectRatio (unitless), boxSizing, direction, edges lógicos, static, contents (bbox Android), baseline callback | Implementado |
| ADR-0119 | Codecs wire desde esquema — wireSchema.ts canónico → encoder TS runtime + dlOps.inc (qjs/jsi) + DlOpsDecode.kt; enc-parity byte-exacto on-device | Implementado |
| ADR-0120 | Unidades lógicas + PointScaleFactor: árbol Yoga en px/ρ, op `layout` lógico en el wire (DL_ABI_VERSION 10), snapping al grid de px verificado on-device | Implementado |
| ADR-0121 | Árboles Yoga por view-holder: ElurListView pierde el mini-flex — YogaRowScope posiciona por rects del árbol compartido, hojas miden vía measureLeaf enrutado | Implementado |
| ADR-0122 | Delegado de layout por subárbol: `layout` StyleKey marca el nodo; post-pasada customMeasure fija dims auto y customLayout sustituye rects de hijos — masonry de referencia | Implementado |
| ADR-0123 | `canvas` con `renderPolicy:"custom"` sobre libelur-skia raster (flat-pool JNI del draw-list ADR-0020); cap `skia` por presencia — primer píxel Skia del framework, árbol completo sigue gated §7.1 | Implementado |
| ADR-0124 | Evaluación Taffy 0.14 (CSS Grid nativo, PoC Rust externa): paridad con GridDelegate verificada; gap real = fr/spans/intrinsic tracks — adopción diferida, encaje como delegado built-in | Diferido |
| ADR-0125 | Paridad visual Android: Button neutro (sin mayúsculas/elevación/minWidth), estilo del texto absorbido en el label, padding de hojas en la View (Yoga no lo duplica), barras del sistema con el fondo de la pantalla visible, placeholder del color del texto | Implementado |
| ADR-0126 | Documento web: `generateMetadata` en páginas universales, `<head>` configurable del handler SSR (`title`/`headLinks`/`headScripts`/`htmlAttributes`), `href` portable y clic plano en `<a>` resuelto por el router | Implementado |
| ADR-0127 | Perfil L1 en ambos motores: `ELUR_BASE_CSS` aplica L1 en web, shorthand `flex`→longhands y herencia de estilos de texto resueltos en el reconciler — IR_VERSION 10 | Implementado |
| ADR-0128 | Pantallas que llenan: defaults `screenRoot`/`scroll-view`, shell web recortado (`position:relative; overflow-x:clip`) con layering de transición corregido, fragmentos disueltos y `list` no virtual `display:contents` | Implementado |
| ADR-0129 | Paridad residual: `content-visibility:auto` solo en filas de `list`; `canvas` Android en unidades lógicas (escala por densidad una vez) | Implementado |
| ADR-0130 | `${() => expr}` en ```ui```: expresiones reactivas (texto/prop/style por clave) y regiones dinámicas `() => cond ? ui : null` como `list` keyed | Implementado |
| ADR-0131 | `stateStyle` (pressed/hovered/focused/selected/disabled): solo claves visuales, hoja gestionada compartida web/SSR, StateListDrawable/ColorStateList/StateListAnimator en Android | Implementado |
| ADR-0132 | `createTheme`: modos nombrados con tokens-signal, `initial:"system"` siguiendo `systemColorScheme` (matchMedia web / uiMode Android), persist opcional por kv ambient | Implementado |
| ADR-0133 | Navegación: `app/` fuente única con `elur gen-routes` → `routes.gen.ts` lazy, `href` navega sin `@press` (router interno / `openUrl` externo), `ShellDef.chrome:"none"` | Implementado |
| ADR-0134 | Servicios ambient: `declareModule`/`whenModule`, hidratación con negociación + `onReady`, timers embebidos (`setTimer`/`__elur_timer`, pausa en suspended), `clock()`, `persisted()` | Implementado |
| ADR-0135 | Registro de fuentes: `elur.app.json` `fonts[]` (+ plugins) → assets Android + `fonts.json` + `ElurFontRegistry` (stack CSS × peso × cursiva por vista); web `/_elur/fonts/` + `@font-face` en SSR | Implementado |
| ADR-0136 | i18n: `DateOpts.zone` con tabla DST mínima (UE/EEUU/fijas) en `zones.ts`, precedencia `tzOffsetMinutes` > `zone` > host; locale/hostInfo reactivos por signals; `createI18nSync` para SSR determinista | Implementado |
| ADR-0137 | SSG universal: `buildUniversalStatic` sobre el pipeline SSR (streaming off), `generateStaticParams` expande dinámicas, `elur build --target web --ssg`, `staticSite` → document nav sin endpoint de data, metadata en streaming por swap `data-elur-head` | Implementado |
| ADR-0138 | Plantillas de fila ```ui``` para la lista nativa: `repeat({template})` con `row.*` (FieldRef → binding `kind:"field"`, `list.renderItem`) | Implementado |
| ADR-0139 | Paridad geométrica e inspector: reloj determinista (`setDebugNow`/`?__now`/`-e now`→`debugNow`), `elur visual-parity` (rects por `data-elur-id` ↔ `[rect]` de ElurTrace, ±1dp), overlay `?__inspect=1`/`-e inspect`, avisos strict (row+wrap basis-sin-shrink, texto largo en row, scroll sin contenido) | Implementado |
| ADR-0140 | Medida de `lineHeight` unitless como caja CSS exacta (`lineCount × lh × fontSize`) en el path off-UI de Android; `EditText` incluido; `measureKey` con tipografía; `--config` deriva el paquete dev | Implementado |
| ADR-0141 | Build SSR autocontenido (`--ssr` en `elur build`/`dev --target web`) | Implementado |
| ADR-0142 | Esquema de color en SSR por cookie / `Sec-CH-Prefers-Color-Scheme` | Implementado |
| ADR-0143 | Paridad geométrica automatizada en CI | Implementado |
| ADR-0144 | Oráculo de layout certificado contra Chromium | Implementado |
| ADR-0145 | Regla de admisión del vocabulario de opcodes: metadata `adr`/`scope`/`justification` en `WIRE_OPS`, set cerrado de ops por-componente, enforcement en `gen-wire-codec` + test | Implementado |
| ADR-0146 | Presupuesto de divergencias semánticas web↔nativo: fichas `{class,adr,note}` en las tres fuentes + `cli/check-divergences.mjs` en CI (`core`) + `--report` en `android-parity` | Implementado |
| ADR-0147 | `spans`: texto enriquecido inline en nodos `text` (rangos UTF-16, anidación, `href` por `__elur_span_href`) — web `<span>`/`<a>`, SSR mismo árbol, Android `SpannableStringBuilder` | Implementado |
| ADR-0148 | Restauración de scroll tras remount: `scroll` aditivo en `NavStackSnapshot`, tracker `__elur_sct` por scrolleable nombrado, prop `scrollTop` por `update-props` (web rAF-retry, Android scrollTo/posición+offset) | Implementado |
| ADR-0149 | Gestión de foco: `focus` aditivo en `NavStackSnapshot`, tracker `__elur_foc` por nodo enfocable nombrado, restore por `update-semantics focused` (remount + pop-back) y foco a11y `TYPE_VIEW_ACCESSIBILITY_FOCUSED` en Android | Implementado |
| ADR-0150 | `sticky`: prop `update-props` (no style — Yoga no la conoce) que pinea hijos de scroll-view al top; web `position:sticky`, Android `translationY` por tick de scroll con clamp al containing block | Implementado |
| ADR-0151 | Política de migración de snapshots: ventana `[MIN, CURRENT]` en `loadRestoreSnapshot`/`NAV_STATE`, descarte fuera de ventana con log (caso OTA), bumps solo en ruptura — payload de la app migra en `restore()`/`accept()` | Implementado |
| ADR-0152 | Vocabulario semántico v3 (SEMANTICS_VERSION 3): `expanded`/`invalid`/`required`/rango `valueMin-Max-Now-Text`/`actions` + `checked:"mixed"`; evento universal `action` (EVENT_CONTRACT_VERSION 3); Android por nodeInfo (`isContentInvalid`, `RangeInfoCompat`, `ACTION_EXPAND/COLLAPSE`, acciones custom), web por aria-*/CustomEvent `elur:action` | Implementado |
| ADR-0153 | Puerta doc↔código: `docs/doc-data.json` generado desde `src/` + bloques `<!-- docgen:* -->` en los .md vivos + `check-doc-sync` (`--write`/`--check` + guard inline de versiones stale) | Implementado |
| ADR-0154 | Matriz de paridad multi-eje (`visual-parity --matrix`): carriles vp 320/390/768 + dark + rtl + fontScale (android-only), diff perceptual `--perceptual`, goldens por carril | Implementado (web goldens + Android verificado en emulador API 35) |
| ADR-0155 | Dirección ambiente RTL en Yoga: `layoutDirection`/`force_rtl`/extra `rtl` → `g_direction` en todas las pasadas `CalculateLayout` (root, medida de hojas, árboles de fila) — el parámetro direction hereda a nodos `Inherit`; `setViewport` lleva el cuarto argumento | Implementado |
| ADR-0156 | Bump QuickJS-ng vendored v0.16.2 → 0.17.0+@`60984dc` (BC 27→28): `FetchContent` pineado al commit exacto del clone de referencia — oracle dev == runtime device; `.qjsc` desbloqueado en versión (qjsc del clone == lo que el runtime lee) | Implementado |
| ADR-0157 | Bytecode `.qjsc` en el host Android: `gen-qjsc` (`qjsc -b -C -s -s`, gate BC 28 en byte 0) + `JS_ReadObject`/`JS_EvalFunction` + selección simétrica a `.hbc` — init quickjs −40 % on-device, assets −27 % vs hbc | Implementado |
| ADR-0158 | ABI de host explícita: `BRIDGE_ABI_VERSION` reportada en handshake + contrato de hilos normativo (hilo JS único, apply en UI, measure drain interno, uiWorklet = único engine en UI) + `platform` declarada por el host (patrón `engine`) | Implementado (constante + reporte; spec en propuesta targets-nativos §2) |
| ADR-0159 | Entrada desktop: `pointer`/`contextmenu`/`key` → EVENT_CONTRACT 4 — decisión aprobada; bump + emitters aterrizan con `targets/linux` (bump prematuro rompería el parse fail-closed) + políticas declaradas (scrollbars=cromo, cursor=heurística, no-selección, Alt+←=back, sin multi-ventana, `window{}` en elur.app.json) | Decidido, implementación diferida |
| ADR-0160 | Port Linux: wire locale-invariante (`g_ascii_*` — strtod traga comas bajo `es_ES`, `setlocale` no basta porque `gtk_init` re-fija `LC_ALL`), alias de fuentes declarada→real en el host (fontconfig ignora reglas `<match>`/`<alias>` inyectadas en runtime), `--trace` omite `display:none` (semántica del colector web) | Implementado |
| ADR-0161 | Paridad `--screens`: `--deeplink` en Linux replica el contrato Android (`path?query` → `__elur_deeplink` tras eval+drain); el runner realinea ids nativos→web por estructura DFS (SSR renumera desde 1, el host continúa la secuencia del stack) y descuenta hijos absorbidos por `button` (`absorbidos=N`) | Implementado |
| ADR-0162 | fontScale en Linux: semántica sp de Android (declarado × factor en CSS y en `lines×lh×fs`); fuente `ELUR_FONT_SCALE` > GSettings `text-scaling-factor` (con watch = `onConfigurationChanged`) > 1.0; el runner fija siempre el env (1.0 paridad / eje en `font-*`) | Implementado |
| ADR-0163 | `overflow:hidden` en Linux: `ElurClip` (medida = caja Yoga almacenada + `GtkWidget:overflow=hidden`) insertado en `w` → clip → fixed interno; GtkFixed/Viewport no clipean (hijo recibe medida natural). Runner: `XDG_DATA_HOME` a tmp fresco por run — el kv persistido divergía del SSR limpio (puerto favorito ≠ default) | Implementado |
| ADR-0164 | Transiciones nav-* en Linux: `gtk_widget_add_tick_callback` interpola `gtk_fixed_move` de la entrante (cubic-bezier(.32,.72,0,1) exacta desde 2026-10-09) + la saliente detachada del shell re-insertada como overlay (push debajo 0→-30%, pop encima 0→+100%, replace fade 180ms) | Implementado |
| ADR-0165 | Transiciones nav declarativas multiplataforma: `registerTransition(name, def)` con descriptor DOM-free (`x/y/scale/opacity` × `from/to` × easing cerrado) — el dev registra datos, no código; cada host interpreta el mismo descriptor (WAAPI / View.animate / tick-callback). Wire binario exige `DL_ABI_VERSION` bump | Implementada (web + Android + Linux; wire binario DL_ABI 11) |
| ADR-0166 | IME composition en Linux: `GtkIMMulticontext` observador en paralelo al IM interno del entry (key controller capture-phase que nunca traga la tecla) → fases `start`/`update`/`end` reales + `input` con `composing` + deferral de `value` (drain por idle tras el commit interno; `end` diferido que el commit gana con su texto — orden GTK preedit-end→commit) | Implementado |
| ADR-0167 | `spans` ADR-0147 en Linux: `PangoAttrList` (no markup) — rangos UTF-16→bytes clampeados al texto vigente, la medida hereda los attrs del layout real del label; `href` por GtkGestureClick + hit-test `pango_layout_xy_to_index` → `__elur_span_href` (paridad ClickableSpan) | Implementado |
| ADR-0168 | `stateStyle` ADR-0131 en Linux: reglas `.elur-n<ID>:<pseudo>` en el CssProvider del nodo (hover→`:hover`, pressed→`:active`, focused→`:focus-visible`, disabled→`:disabled`, selected→`:selected` aproximado) — el estado lo resuelve GTK sin cruzar el puente JS; transforms de estado por CSS transform nativo | Implementado |
| ADR-0169 | `animate`/`animate-exit` ADR-0023 en Linux: tick del frame clock conduce curvas por propiedad interpoladas entre keyframes (offset explícito o uniforme — más fiel a WAAPI que el first→last de Android); opacity+transform por `animTf`/set_opacity; exit = widget zombie retenido en el GtkFixed como overlay (sin re-parenting) destruido por el free del tick; barrido de exit-pending sin delete-node post-flush | Implementado |
| ADR-0170 | ImageService ADR-0071 en Linux: libsoup-3 async (finish en main context, single-thread intacto) + `gdk_texture_new_from_bytes` (PNG/JPEG/WebP); identidad src+bucket, waiters dedup por nodo, entrega solo si `imgSrc` vigente, cache LRU 16MB, presión live 64MB, cota 16MB/fetch, `data:` con estimación previa, local directo por `set_filename` | Implementado |
| ADR-0171 | `update-semantics` en Linux: vocabulario a11y por instancia GtkAccessible — `accessible-role` + update/reset de estados y propiedades; `accessible=false`→ROLE_NONE (STATE_HIDDEN no excluye del árbol); tristate `checked` real; `live`→`gtk_accessible_announce` con gate de frame de montaje (paridad ARIA) y limitación GTK de contexto AT perezoso; `actions` gap declarado | Implementado |
| ADR-0172 | Conformidad de host por terceros: ABI de host como dato normativo (`hostAbi.ts` → Apéndice I generado + test de deriva contra backend y hosts), `ElurBridge.bridgeAbi` declarado con fail-loud, carril de host en el TCK de sesión (identidad, frame, timers, ack), eco hostil y cero payloads inválidos en el de módulos, `run-tck --host` con gate de versiones y reporte JSON; estándar declarado: regresión hasta que un tercero pase | Implementado (parte técnica); tercero, publicación y gobernanza pendientes — licencia resuelta en ADR-0173 |
| ADR-0173 | Licencias: código bajo Apache-2.0 (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, `license` en los `package.json`); especificación bajo CC-BY-4.0 + OWFa 1.0 (cesión de copyright y non-assert de patentes para implementadores); `TRADEMARKS.md` («compatible con Elur» exige reporte `run-tck` en verde); DCO 1.1 en `CONTRIBUTING.md`; el build copia la licencia de cada fuente declarada junto a los `.ttf` en cada artefacto; textos MIT restaurados junto a Yoga vendorizado y `libhermesvm.so` | Implementado — pendiente firma material del OWFa; repo público |
| ADR-0174 | Tabla estilo→Yoga compartida en `native/layout` (`elur::layout::applyStyleProp`): una sola copia normativa que compilan Android, Linux y el oráculo — el oráculo valida la tabla que shipean los hosts; convergencia: `flex` numérico aplica en hosts, gap-% inaplicable, alignSelf/alignContent del oráculo corregidos | Implementado |
| ADR-0175 | Easings con nombre normativos: cada nombre → cubic-bezier exacta de CSS Easing L1 (+ `spring` ADR-0165) en los cuatro evaluadores — `easing.ts` (solver Newton-Raphson+bisección), `animEase` Linux, `navInterpolator` Android vía PathInterpolator; default documentado `ease-out` | Implementado |
| ADR-0176 | Harness de plataforma Linux (T6): `tck-platform-linux.mjs` + probe AT-SPI — 17/17 sobre X real; bug corregido: `snprintf("%.4f")` rompía JSON en locale es_ES (scroll/pointer → `g_ascii_dtostr`); gaps declarados `label`@text, `dir`, `as`, XY_SCREEN | Implementado |
| ADR-0177 | Gaps Linux alcanzables: `dir`→widget direction + justify start-align; `as` h1–h6→`GTK_ACCESSIBLE_ROLE_HEADING` (paridad Android); NavState persistente a disco write-through (`$XDG_STATE_HOME/elur/<appId>/navstate.json`, `platforms` +linux); fix tema oscuro→`color:#111` en BASE_CSS. Declarados no alcanzables: `enterkey`, `shell` chrome, `semantics.actions`, scrollbars chrome | Implementado — harness 36/36 (ADR-0179 añadió EV×9, ADR-0181 PV×5 + GAP×3) |
| ADR-0178 | Linux en la matriz normativa (`linux:` en `CapabilityEntry`, `CAPABILITY_PLATFORMS`/`isDivergentCapability` únicas — strict+gate+tablas comparten la definición) + todas las tablas normativas generadas (§4.2/§4.3/§4.4, E.1 enums, D.4 StyleKey, §15.1 CLI, Ap. C ADRs); `bun run build:spec` reproducible sobre la fuente interna; `gen-doc-data --check --run-tests` en CI | Implementado |
| ADR-0179 | Eventos de gesto y teclado — payloads de hover/longPress/pan/submit/shortcut (EVENT_CONTRACT 5); despacho en web/Android/Linux con umbrales del SO; `shortcut` normalizado en el reconciler y comparado como string en los hosts (ámbito ventana, gana el último). Fixes: `keyboard` en Linux (leía `keyboardType`), máscara de password, `key` con nombres DOM, `contextMenu` en minúsculas | Implementado — unit 15, paridad, JVM 4, T6 Linux 9 carriles, TCK-EV físico Android 10/10 (charoite API 36, UiDevice, 2026-10-13) |
| ADR-0180 | Estrategia desktop nativa: D1/Tauri y D2 descartados — Linux GTK4 ya es el desktop nativo implementado (TCK 36/36); Windows siguiente (WinUI 3/MSIX, runner `windows-*`); macOS y ChromeOS pendientes; Skia deja de ser requisito de plataforma (sigue como renderer `custom` con gate §19.3) | Decisión adoptada |
| ADR-0181 | Linux: platform views por `ElurPlatformViewSource` (contract-first + escape ad-hoc, gate de suscriptor en `pvEmit`); `uiWorklet` por MainThreadRunner declarado (hilo único — segundo contexto sin delta observable); gaps GTK4 (`actions`/`shell`/`enterkey`) certificados en TCK (warn afirmado, no silencio) | Implementado — TCK 36/36 |
| ADR-0182 | SDUI: envelope `SDUI_VERSION` 1 (contrato propio, `IR_VERSION` intacto — el dialecto baja a IR antes del reconciler); expression-AST cerrado/total; `when`/`switch` → `display` ligado a computed (montado pero oculto); intents `module`/`set`/`emit`/`nav` secuenciales con `warnOnce`; lowering DOM-free único para cliente y gateway; `elur sdui catalog/validate/lower` | Implementado — unit 25, parity qjs 25 asserts; manifiestos y gateway pendientes |
| ADR-0183 | Hermes: `RuntimeConfig.ES6BlockScoping` activado en el bridge Android — sin él `let`/`const` son `var` y los closures de loop capturan el valor final (upstream #575/#707/#1550); arregla el render en blanco de bundles dev modernos bajo source-eval; `.hbc` conserva sus compileFlags | Implementado — Mareas pixel-parity con QuickJS en emulador API 35 |
| ADR-0184 | SDUI consumidor de referencia (`examples/sdui-demo`) + módulo `http` host (def JS + `ElurHttpModule.kt` async por `callCommand`) + gateway como proceso (`sdui gateway --port`, `POST /serve`); fix de host: raíz Yoga persistente `parentId:0` (multi-root) | Implementado — certificado on-device API 35 en ambos motores |
| ADR-0185 | SDUI modelo de seguridad: `SduiPolicy` cliente (keyring `trustedSigners` por `kid` + `requireSig` — política en el cliente, no flag del gateway); anti-replay firmado `seq`/`notAfter`; grants por firmante + allowlist `httpTransport`; cuotas de worklet (`SDUI_WORKLET_MAX_SRC`, forma literal anti-IIFE, globals ensombrecidos, interrupt-handler por polls + heap/pila en el contexto UI nativo); límites honestos declarados | Implementado — unit 44, parity 24/24 ambos motores, on-device verificado (interrupt real, ~3% CPU) |
| ADR-0186 | Linux fase 2 packaging: AppDir como staging común → `.deb` real (`dpkg-deb --root-owner-group`, verificado ejecutando el AppRun extraído en Xorg), receta `.rpm` (spec+staging, rpmbuild ausente) y manifest Flatpak+metainfo (flatpak-builder ausente); sin builder = receta honesta, nunca silencio | Implementado — unit 1, .deb extraído y ejecutado |
| ADR-0187 | Modelo de hilos: cuatro ejecutores lógicos (`js`/`ui`/`bg`/`compositor`), 5 invariantes normativos (propiedad, epoch, no-bloqueo js→ui, anti-reentrancia, cancelación), `threadModel` declarado en el hello (S/D), perfiles de conformidad (S=reentrancia, D=orden+TSan), Linux perfil D por flag de build con segundo contexto parse-only (`g_pctx`), `elur.worker` y compositor delegado diferidos | Implementado |
| ADR-0188 | SDUI hardening post-0185 (6 frentes): lockdown de intrínsecos en contexto UI nativo (prelude IIFE + `__uiwkCompile` nativo + ctor-envenenado + `call(void 0)`); oráculo doble del form-checker vs `@babel/parser` + fuzz 40k (cazó cola-coma, keyword-boundary y tail-operador); grant `worklets` default-deny + AST aritmético (`min`/`max`/`abs`/`clamp`/`lerp`/`interpolate`); cuota CPU Linux (cap `workletQuota`) + heap/pila 64MB/2MB — el aborto uncatchable exige auto-disarm en el handler + `__elurInterruptRecovery`; `SeqStore` durable (persist-antes-de-aceptar, `max(policy,stored)`, wipe=reset); egreso por salto (redirects manuales re-chequeados + rangos privados default-deny + `finalUrl`) | Implementado — unit 74, paridad 54 probes lockdown, JVM 11, TCK host 42/42 en S y D |
| ADR-0189 | Worklets web en `Worker` dedicado (cuota CPU = watchdog + `terminate`, prelude con lockdown espejo del nativo, elegibilidad fail-closed y fallback declarado; instalado en `mountWebApp`/`hydrateUniversal`) + `import()` vedado en toda frontera + capture-locals validados como identificadores en las tres fronteras + `workletForm.ts` compartido + pinning DNS por salto en `ElurHttpModule` (cierra el TOCTOU rebinding) | Implementado — unit 11 worker, JVM 11, paridad 108/108 |
| ADR-0190 | `semantics.actions` en Linux: `GSimpleActionGroup` por nodo → GTK4 exporta por `org.a11y.atspi.Action` (exige nombre de grupo — `NULL` lo rechazaba silenciosamente; ids AT-visibles prefijados `elur.`); `DoAction` → `emitEvent` → handler JS | Implementado — TCK plataforma: actions listadas + activadas E2E bajo Xephyr |
| ADR-0191 | Reporte de errores en producción: `ElurBridge.reportError(kind, json)` cap opcional (`session-overflow`/`session-close`/`unhandled-rejection`/`engine-init`/`js-stall`/`prev-exit`); tracker de rechazos en ambos JNI; Linux → stderr; stamps `[boot]` fases de arranque + `onFirstApply` (TTFD) | Implementado — compilado ambos JNI, E2E en Linux |
| ADR-0192 | Source maps y simbolización de producción: `gen-es5`/`gen-hbc` emiten `.map` (composición en 2 saltos — `-source-map` de hermesc no compone), `gen-qjsc` a `-s` (conserva pc2line, +36 KB medido), `cli/symbolicate.mjs` + `lib-vlq.mjs` sin deps; maps nunca entran al APK | Implementado — unit 7, cadena verificada hbc→es5→source |
| ADR-0193 | Renderer Skia opt-in en Linux (fase 0 `skia-renderer-arbol`): `native/skia-tree` agnóstico (mismo DL ABI, rects por espejo Yoga, FontMgr inyectado), `SkiaApplicator` + `GtkDrawingArea` raster, `HostRenderer` seam, `--renderer`/`ELUR_RENDERER`, cap por presencia de `skia-libs/libskia.a` con warn+fallback a views (default intacto); `--shot` compartido | Implementado — TCK 42/42 bajo skia, Mareas pixel-parity visual vs views |
| ADR-0194 | Superficie declarada (`surface`: `native`/`custom`/`auto`) y carril Skia-árbol en Android: `supportsSkiaTree`/`skiaBackend`, `ElurSkiaTreeRenderer` sobre `SurfaceView` raster, fallback a views sin lib; Platform Views sigue siendo el default | Implementado — compilado en Android, paridad visual Skia/views |
| ADR-0195 | Bundles embebidos: solo `@elurjs/core/signals` es external; context/form/store/plugins se bundlean y su `./signals.js` se redirige al external; fail-closed si queda un `__require("@elurjs/core/<subpath>")` | Implementado — qjs/Hermes y build de Mareas sin `__require` de subpaths; parity 0 FAIL |
| ADR-0196 | Matriz de capacidades honesta: 15 props web-only pasan a `no` nativo, `refreshing`/`endReachedThreshold` a `no`, `safeArea`/`keyboardAvoiding` a `approx`, 5 eventos a `no`; budget de aproximaciones 25→42 con deuda P1.1; gate `VERIFIED_EXACT` | Implementado — `check-divergences` 42/42, tests de verdad |
| ADR-0197 | Entorno reactivo cableado: canales `__elur_viewport`, `__elur_insets` y `__elur_reduced_motion` en hosts embebidos y listeners `resize`/`prefers-reduced-motion`/`visibilitychange` en web + `notify::is-active` en Linux | Implementado — unit + Android/Linux/Web |
| ADR-0198 | CSPRNG host-backed: global síncrono `__elurRandom(len)` (/dev/urandom en Linux/Android) como fuente primaria de `crypto.getRandomValues`; orden host → WebCrypto nativo → opt-in inseguro → throw fail-closed; `native/rand/elur_random.h` compartido; obligación de host documentada | Implementado — qjs/Hermes con host, tests y build Linux |
| ADR-0199 | Arnés de tests DOM-free `@elurjs/universal/testing`: `renderTestScreen` sobre el reconciler real + aplicador en memoria, búsqueda por texto/rol/label y `fire.press/input/change/custom` con el envelope de producción; `unmount` con destroy+dispose | Implementado — unit 4 casos, typecheck |
| ADR-0200 | Overlays declarativos: `overlay-host`/`toast-host` persistentes en el shell, `createModal`/`createBottomSheet`/`createToast`, back LIFO (`handleBack`/`pushBackInterceptor`), inert del fondo (`accessible:false`) y `restoreFocus` al cerrar; sin opcodes nuevos | Implementado — unit 4 casos, typecheck |
| ADR-0201 | Paridad nativa fase 1 de props de texto/input: `maxLines`/`textOverflow`/`selectable` (TextView/GtkLabel), `readOnly`/`autoCapitalize`/`spellcheck` (EditText/GtkEntry), `multiline`/`rows` en Android; web convierte a textarea antes del batch; niveles `approx` hasta evidencia on-device/GTK | Implementado — unit web 3, build Linux/Android; verificación funcional pendiente |
| ADR-0202 | `NodeRef` real: `ui` escribe `ref` como prop (no binding), resolver backend id→elemento (`setNodeElementResolver`/`refreshNodeRefs`), `_refresh` tras flush y `measureInWindow` web por `getBoundingClientRect`; nativo pendiente de host measure | Implementado — unit 1, typecheck |
| ADR-0203 | Primitivas headless DOM-free: `createTabs`/`createAccordion`/`createSelect`/`createPinInput` (estado + prop-getters + `render()` por defecto) sobre roles/estados/eventos IR existentes; sin opcodes nuevos | Implementado — unit 4 con renderTestScreen |
| ADR-0204 | `load`/`error` de imagen + `fallbackSrc`: semántica de error definitivo (fallback recuperable no emite), payload `{width,height,fallback?}` / `{message,fallback?}`, web en captura, Android en `ElurImageService` (resultado al renderer), Linux `imgSettle` + decode local con error real + replay del attach; budget 42→44 | Implementado — web 5 tests, probe GTK real, Android compilado/JVM |
| ADR-0205 | Primitivas headless fase 2: `createNumberInput` (spinbutton/clamp), `createRatingGroup` (radiogroup/checked), `createSegmentedControl`, `createSteps`, `createTooltip` (pointer/focus/hint), `createPopover` (dialog/expanded) y `createCombobox` (búsqueda/teclado/listbox); estado + getters + `render()`, sin opcodes | Implementado — unit 7 con renderTestScreen |
| ADR-0206 | A2UI: materializa `Tabs` (tablist/tab/tabpanel + estado local), `Modal` (trigger/dialog en flujo + Cerrar), `ChoicePicker` (single/multiple con binding al data model y `filterable`) e `Icon` (glifos Unicode + switch dinámico); añade `includes`/`arrayConcat` al dialecto; Video/AudioPlayer siguen fallback | Implementado — unit A2UI/expr, paridad qjs+Hermes |
| ADR-0207 | Superficie A2UI viva: `mountA2uiSurface` separa `updateDataModel` (parcheo de signals en `batch`, sin remount) de `updateComponents` (remount); `dataSignals`/`boundPaths`/`syncModel` en el renderer y `sendDataModel` adjunta el model sincronizado a `a2ui.action`/`a2ui.function` | Implementado — unit 4 (incl. ops del reconciler) + paridad qjs/Hermes |
| ADR-0208 | A2UI `checks`: `required`/`numeric`/`email`/`regex` (subconjunto anti-ReDoS)/`length` como ops Expr; `withChecks` escribe `invalid` semántico y muestra el primer mensaje con `when`/`else` en TextField/CheckBox/Slider/DateTimeInput | Implementado — unit expr/A2UI + paridad qjs/Hermes |
| ADR-0209 | `loadData` nativo por defecto: `defaultEmbeddedLoadData` usa `meta.dataPath` o `/__elur-js/data`, `?url=<entry>`, `{data}` y `!ok` lanza (V08); resuelve `baseUrl` con error explícito; wired en `mountEmbeddedApp` | Implementado — unit 4 |
| ADR-0210 | Primitivas de navegación fase 3: `createMenu` (menu/menuitem, teclado ↑/↓/Enter/Escape, disabled/closeOnSelect), `createTreeView` (tree/treeitem, expanded/selected, recursivo) y `createPagination` (página 1-based, ventana de N, clamp, navigation); estado + getters + render, sin opcodes | Implementado — unit 3 con renderTestScreen |
| ADR-0211 | A2UI formato: ops `formatNumber`/`formatCurrency`/`formatDate`/`pluralize`; `format` se inyecta por mount (`IntentContext`/`LowerCtx`/`evalExpr`) y permite usar `@elurjs/i18n` sin que el core dependa del paquete; fallback determinista sin locale; sin setter global | Implementado — unit expr/A2UI + paridad qjs/Hermes |
| ADR-0212 | Red/offline fuera del core: se revierte `isOnline`/`connectionType`/`setNetwork` y `__elur_network`; el estado de red pertenece a `@elurjs/query` (offline) o a un paquete `@elurjs/network`; `environment` solo aloja estado de UI/layout; `loadData` nativo es transporte de página, no query | Corrección de límites — sin código de red en core |
| ADR-0213 | `elur dev --dev-fast`: omite ES5/HBC/QJSC y bundles de verificación (source JS); incompatible con release/require; auto `gen-routes` antes de cada rebuild si el entry tiene `app/` con `page.ts` | Implementado — build dev-fast (2 assets) + dev web regenera rutas |
| ADR-0214 | Dev web: servidor estático Bun en `--port`/3419, inyección de script SSE `/__elur_dev` solo en la respuesta HTTP, broadcast `reload` por rebuild, SPA fallback + anti-path-traversal, `--no-serve`; SSR sigue en su propio server | Implementado — curl/SSE real, reload tras cambio |
| ADR-0215 | Módulo builtin `"ui"` (`measureInWindow` + `setBackIntercept` para Android 16/Escape Linux), `"http"` sobre `libsoup-3.0` en Linux con `AbortSignal`, `ModalController.open()` con `Promise<T>`, corrección de `forms` (`data.text`/eco `program`), radios por esquina/gradientes/`objectFit` nativos y `elur dev --target linux` | Implementado — Vitest, JVM, GTK4 y paridad qjs/Hermes |
| ADR-0216 | Paridad P1.1 fases 2–3: `<switch variant>` nativo, `@scroll` `{y,x,vh,vw,ch,cw}`, `endReached`/`endReachedThreshold` en reconciliador, `horizontal`/`scrollLeft`/`paging`/`inverted`/`columns` y `refresh`/`refreshing` en Web, Android y Linux; budget de aproximaciones 44→41 | Implementado — Vitest, JVM, GTK4 y paridad qjs/Hermes |
| ADR-0217 | Overlays: drag-to-dismiss del bottom sheet vía `pan`→`translateY` DOM-free, `createAnchoredPopover`/`createAnchoredTooltip` (medida `measureInWindow`, hooks `prepare`/`afterMount` en `createModalLike`) | Implementado — Vitest + paridad qjs |
| ADR-0218 | Gateway SDUI/A2UI live (`CORS` + `/publish` + SSE `/stream` + `/poll` + `/action`), MCP con 9 tools (`a2ui_inspect`, `sdui_publish`, `a2ui_publish`, `sdui_actions`) + fallback sin CMake, `EXPR_OPS` único, prefijo monótono en `lowerDocument` live, `--template sdui` en `elur create` y desacople de plugins opcionales en `package.json` | Implementado — Vitest + paridad qjs + npm |
| ADR-0219 | `{ref:"event"}` resuelve al EventEnvelope (`data`/`origin`) — fix de bindings A2UI que escribían null; `layoutRules` suprime overflow del borde lejano en el eje de scroll del ancestro | Implementado — Vitest + paridad qjs/Hermes + verificación live |
| ADR-0220 | Target Windows: host nativo WinUI 3 (`targets/windows`, `Microsoft.UI.Xaml.Controls`, unpackaged framework-dependent, reúso `native/layout`+QuickJS); descartados WebView2 y Skia self-drawn; columna `windows` en la matriz | Implementado — UIA 25/26 en Win11 23H2 y Win10 22H2 |
| ADR-0221 | Shell `tabs` en desktop: barra nativa inferior/superior según densidad de host, preservando contrato declarativo de `defineShells` | Implementado |
| ADR-0222 | A2UI v1.0: dialecto por superficie (`version:"1.0"`/`v1_0`), `@path`/`@call`/`@index`, mixins `@checks`/`@accessibility`/`@catalogId` y RPC bidireccional sin eval | Implementado — unit 25 + paridad qjs |
| ADR-0223 | Distribución modular por plataforma estilo Capacitor (`@elurjs/android`, `@elurjs/linux`, `@elurjs/windows`) + binarios prebuilt por SO/CPU (`@elurjs/linux-x64`, `@elurjs/windows-x64`), `elur create` ligero, `elur add <target>` y sincronización lockstep (`sync-platform-packages.mjs`) | Implementado — Vitest + `npm pack` verificado |
| ADR-0224 | Toolchain `elur` sobre Node.js 20+ sin exigir Bun en `PATH`: `#!/usr/bin/env node`, `resolveJsRuntime` (`tsx`), bundler unificado `cli/bundler.mjs` (`esbuild`), servidores `node:http` en `dev`/SSR y detección automática de package manager (`detectPm`) | Implementado — verificado en Node puro sin `bun` en `PATH` |
