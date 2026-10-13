# APÉNDICES

## A. Glosario

| Término | Definición |
| --- | --- |
| IR | Intermediate Representation: árbol de datos serializable, versionado (IR_VERSION 10) y agnóstico a plataforma — el «QUÉ» declarativo |
| Display List | Lote de ops imperativas acumuladas por frame y enviadas una vez — el «CÓMO»; ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->, transporte binario default, unidades lógicas |
| Backend | Implementación de la Capa 4 para una plataforma (DOM en web; Views+Yoga en Android): aplicador puro de ops |
| Reconciler | Sub-módulo de la Capa 3 que recorre el IR, suscribe bindings a signals y emite ops — único para todos los backends |
| Render pass | Fase transaccional de construcción: los effects registran sin flushear; un único frame al completarse el árbol |
| Update pass | Fase reactiva posterior: cambios de signal batcheados por frame |
| Detach / Destroy | `remove-child` conserva nodo y estado (re-insertable); `delete-node` lo destruye y limpia índices |
| Opcode | Identificador entero de una op del Display List en el wire binario (1–24) |
| strict-flexbox / perfil L1 | Subconjunto certificado de Flexbox implementado por Yoga; el contrato portable de layout, verificado por el oráculo |
| Oráculo de layout | Binario host-side (`native/layout-oracle/`) que ejecuta el corpus L1 contra el mismo Yoga vendored que shipa |
| Render policy | Dial `auto`/`custom`/`native` por componente que decide qué backend materializa el nodo |
| Platform View | Vista del SO embebida en el árbol, declarada por un módulo vía `definePlatformView` |
| Host Object | Objeto nativo vivo expuesto a JS por handles ligados al epoch de sesión, sin serialización por llamada |
| Worklet | Función serializada (spec validada, capturas serializables) que corre en `MainThreadRunner` o en `UIThreadRunner` (QuickJS en el hilo UI) |
| CESM | CrossEngineSharedMemory: regiones de memoria nativa compartida entre contextos/motores, opt-in, con modos `plain` y `ring` |
| Engine Adapter | Adaptador que registra un motor concreto (QuickJS-ng, Hermes) en el core CESM |
| Envelope de evento | Forma uniforme de todo evento entregado a la app: `{v, event, origin, ts, data}` — contrato v2 |
| Módulo nativo | Paquete declarado por `defineNativeModule` con commands/hostObjects/platformViews/events/sharedMemory/types + `elur.plugin.json` |
| Handshake | Respuesta `hello` del host: `sessionId`, `platform`, `moduleAbi`, `capabilities`, `modules` |
| Sentinel | Proxy de módulo no disponible que rechaza con `unavailable` — permite feature-detection |
| Ambient resolution | Detección de módulos por scan de imports en build — `import` es toda la instalación |
| `mountApp` | Composition root único; resuelve a `mount.<plataforma>.ts` en build |
| `elur.plugin.json` | Manifiesto generado del módulo: abiVersion, capabilities, permisos completos, bindings host, exports |
| `ElurModuleRegistrar` | Clase Kotlin generada con `registerAll()` que instancia los bindings declarados |
| Sesión | Vida de un bridge montado; `sessionId` identifica llamadas; `session_reset` drena pendientes |
| Epoch / generation token | Contador de generación que invalida callbacks sobre surfaces destruidas |
| NavStatePayload | Estado de navegación serializado y versionado (NAV_STATE_VERSION 1) para restauración |
| State snapshot | Snapshot versionado del estado de app (STATE_SNAPSHOT_VERSION 1) para restore tras muerte de proceso; desde v5.4 cada entry lleva además `scroll`/`focus` aditivos (ADR-0148/0149) |
| TCK | Technology Compatibility Kit: suites por niveles T1–T6 que definen «ser Elur» |
| Wire corpus | Vectores byte-exactos congelados del transporte binario por versión de ABI |
| SDUI | Server-Driven UI: el servidor emite IR versionado y los clientes lo renderizan (Capa 8, futuro) |
| Elur Kit | `@elurjs/kit` — framework de aplicación sobre universal (repo separado): file-routes `app/` → `scanRoutes`/`scanActions`, semántica aria, acciones SSR, SSG, islands |
| A2UI | Protocolo abierto de Google (nov-2025) para UI generada por agentes: mensajes JSON declarativos + catálogo cerrado de componentes renderizados nativamente — mismo diseño que el IR (§4.7) |
| Hidratación | Suscripción de signals sobre HTML SSR existente usando `data-elur`, sin re-render |
| `composition` | Evento del vocabulario (phase start/update/end) para el ciclo IME; origen del deferral de writes |
| Evidence ledger | Registro de mediciones con fecha, entorno y artefacto — §18 |
| Golden de paridad | Baseline commiteada de rects web (`tests/e2e/golden/`) — CI compara cada PR a ±0.5 px (ADR-0143) |
| `web-divergences.json` | Fichas `{class,adr,note}` de divergencias Yoga↔CSS del corpus L1 — una divergencia nueva rompe el oráculo web (ADR-0144); contadas en el presupuesto global (ADR-0146) |
| `data-elur-scheme` | Atributo en `<html>` con el esquema resuelto por el server (cookie/`Sec-CH`) — CSS anti-flash reactivo (ADR-0142) |
| `persisted()` | Signal respaldado por el kv ambient — persiste y rehidrata sin wiring manual (ADR-0134) |
| `createTheme` | Tema tipado por signals con modos system/claro/oscuro + persistencia ambient (ADR-0132) |

## B. Referencias

- Elur y Elur Kit — documentación oficial del proyecto.
- Yoga 3.2.1 (Meta, MIT) — motor de layout Flexbox; vendored puro en `targets/android/app/src/main/cpp/yoga/`.
- Hermes (Meta, MIT) — motor JS de producción móvil; pin `hermes-android@260318099.0.2`, HBC 99.
- QuickJS-ng 0.17.0 (MIT, pin `60984dc`, ADR-0156) — dev, worklets UI, desktop D2.
- Skia (Google, BSD-3) — renderer opt-in `custom`; HarfBuzz para texto.
- Reanimated (Software Mansion) — referencia del modelo de worklets.
- GoRouter (Flutter) — referencia del router universal.
- Lynx (PrimJS) y Valdi (Snap) — referencias de runtime en hilo UI y pooling.
- Expo Router, uni-app/Taro, Compose Multiplatform, Qt/QML — comparanda de §21.
- react-strict-dom (Meta) — referencia del vocabulario HTML-semántico sobre nativo.
- Tauri (MIT/Apache-2) — empaquetado desktop D1 transitorio.

## C. Registro de decisiones: lo que cada ADR dejó construido

Los ADRs viven en `docs/adr/` (ADR-0002…0012 existen como entradas de índice de la era v4.1; <!-- docgen:adr-range -->los textos formales van de 0013 a 0177 (165 ADRs)<!-- /docgen:adr-range -->). Esta tabla registra **lo construido**, no el historial — cada ADR citado en el cuerpo es fuente normativa de la funcionalidad descrita.

| ADR(s) | Qué dejó construido |
| --- | --- |
| 0002 | Modelo transaccional render/update + semántica detach/destroy — fuente única de orden de hijos (§5.2–5.3) |
| 0003 | Reconciler único en Capa 3; backends = aplicadores puros (§6.1) |
| 0004 | Hermes prod / QuickJS-ng fallback documentado; suite en ambos motores (§12.4) |
| 0008 | Transporte binario default; JSON solo debug (§7.1) |
| 0009 | Platform Views default; Skia opt-in con promotion gate (§19.3) |
| 0010 | Spec del bridge iOS (JNI vs Obj-C++) — lista para cuando haya hardware |
| 0012 | Ops nav-push/pop/replace en el Display List (§11.1) |
| 0013 | Transiciones de navegación por stack; `TransitionSpec/Codes` (§10.4) |
| 0014 | `list.renderItem` admite factory por item — `(item)=>UIResult` con signals/handlers propios por fila (§8.1) |
| 0015 | Header versionado del wire — `abiVersion` fail-loud (§7.1) |
| 0016 | Par hermesc+runtime pineado; HBC 99 en build (§12.2) |
| 0017 | Encoder nativo del Display List (P1-ENC) |
| 0018 | Árbol Yoga único en C++ (P1-TREE) — base de la eliminación del doble árbol |
| 0019 | SSR universal: `ui`` → HTML semántico + hidratación por adopción (§13.2) |
| 0020 | `canvas`: draw-list serializable — path Skia opt-in |
| 0021 | text-input completo: keyboard/autofill/selección + evento `select` (§8.2) |
| 0022 | Deep links/App Links: `__elur_deeplink` → `router.push` (§11.1) |
| 0023 | Prop `animate`: animación declarativa serializable (§10.2) |
| 0024 | Estilos reactivos por clave + vocabulario `StyleKey` expandido |
| 0025 | Contrato de worklets definido; runner pluggable (§10.1) |
| 0026 | Runtime JS en hilo dedicado en Android |
| 0027 | `ui`` acepta arrays de hijos + scope de signals por fila |
| 0028 | Commit por frame real en el host embebido |
| 0029 | Commit latest-wins en ScreenHost |
| 0030 | Destrucción recursiva explícita + IDs monotónicos |
| 0031 | Scopes formales + pool LRU de filas |
| 0032 | Commit de navegación con estado autoritativo (DL ABI 3) <!-- docgen:skip --> |
| 0033 | Lista virtual: ventana materializada en el reconciler (IR 6) <!-- docgen:skip --> |
| 0034 | `attach-event` con clase de entrega + estilos estrictos (DL ABI 4) <!-- docgen:skip --> |
| 0035 | Pipeline acotado de imágenes remotas en Android |
| 0036 | Data por entry en navegación SPA + endpoint `/__elur-js/data` |
| 0037 | `renderItem` por id + factories en runtime (IR 7) <!-- docgen:skip --> |
| 0038 | Transforms de compositor en el vocabulario (IR 8) <!-- docgen:skip --> |
| 0039 | Destrucción postorder + ownership de handlers + `ScreenCtx.onCleanup` |
| 0040 | Lane outbound: barreras, overflow sin pérdida, acks acotados |
| 0041 | Diff keyed con treap implícito + rechazo estricto de `irVersion` |
| 0042 | Endpoint de datos endurecido + `meta.hasLoader` generado |
| 0043 | Aplicador DOM único create/adopt — base de la hidratación (§13.2) |
| 0044 | Descriptor de runtime explícito: identidad de motor + capacidades del host |
| 0045 | `NavStatePayload` versionado + restauración de scroll settle-aware (§11.3) |
| 0046 | Harness de paridad + build de assets fail-closed — base del 66/66 (§17.1) |
| 0047 | Envelope de evento normalizado web ≡ Android (§4.4) |
| 0048 | Sesión embebida con estados (`EmbeddedHost`) (§3.2) |
| 0049 | `strictStyles` valida valores + semántica `as` portable |
| 0050 | `update-style` tipado (DL ABI 5) <!-- docgen:skip --> |
| 0051 | Plugin SDK: `defineNativeModule` + `ModuleRuntime` + `ModuleRegistry` (§14.1) |
| 0052 | Harness de benchmarks reproducibles DOM-free |
| 0053 | Fling target nativo (`ty`) + pool estructural de filas |
| 0054 | Lista nativa: `renderPolicy` sobre `list` + ops 18–22 (DL ABI 6) (§8.1) <!-- docgen:skip --> |
| 0055 | CESM núcleo mínimo para worklets (§14.6, Apéndice G) |
| 0056 | Dos ejes ortogonales: `renderPolicy` (superficie) vs `list.materialization` (propietario de ventana) — IR 9 <!-- docgen:skip --> |
| 0057 | Pool estructural: firma de compatibilidad por keys + `reset-node` (DL ABI 7) <!-- docgen:skip --> |
| 0058 | Scope provisional de montaje con commit/rollback (§5.4) |
| 0059 | Traza on-device U01 + productor único de scroll por nodo |
| 0060 | `list-update` como patch preciso por campo |
| 0061 | Elegibilidad de plantilla para la lista nativa |
| 0062 | Invalidación completa del adapter de lista nativa |
| 0063 | Una autoridad por fuente de eventos: coalescencia por identidad, envelope con nodo, detach real |
| 0064 | Punto único de admisión de commits: cota dura, fallo explícito, fusión de list-update |
| 0065 | Runtime de sesión: suspend real, epochs estampados, ready/failed, teardown ordenado (§3.2) |
| 0066 | Perfil de layout declarado + style-state por nodo + safe-area/IME universal + cache de medidas |
| 0067 | Sesión robusta: init idempotente, tokens de destroy, época con dueño, procedencia de build |
| 0068 | Metodología de benchmark: correctness antes que timing, réplicas alternadas, carril verificable — la regla de medición de §18 |
| 0069 | Schema de wire cerrado + corpus común de codecs — base del wire corpus 24/24 (§7.3) |
| 0070 | Modelo público de aplicación y composition root común — base de `mountApp` (§3.1) |
| 0071 | `ImageService` extraído + TCK de plataforma on-device (§17.1 T6) |
| 0072 | Par compilador+runtime Hermes declarado y verificado (§12.2) |
| 0073 | Corpus de semántica cross-engine + frontera del lowering ES5 (§12.2, corpus 45 probes) |
| 0074 | Perfil i18n: formateo DOM-free con datos CLDR embebidos — base de `@elurjs/i18n` |
| 0075 | Back predictivo + restauración de NavState + layout adaptativo (§11.2–11.3) |
| 0076 | Contrato de módulos nativos capa 1 (ABI 3): tres primitivas + clases de evento (§14.1) |
| 0077 | Manifiesto `elur.plugin.json` + `elur plugin sync` (§14.3) |
| 0078 | Extracción de i18n a `@elurjs/i18n` — paquetes de dominio separados del core |
| 0079 | Host Objects por handles ligados al epoch de sesión (§3.2) |
| 0080 | Platform Views como primitiva de contrato (§6.5) |
| 0081 | Codegen del DSL cerrado de módulos (structs nombrados, type-strings) (§14.1) |
| 0082 | Variante web de módulos (`fallback.web`) (§14.4) |
| 0083 | Perfiles dev/release: engine declarado en el manifiesto |
| 0084 | Instrumentación base: métricas acotadas, exportables, sin log por frame (§16.3) |
| 0085 | Medición agrupada en main: collect → drain → re-dirty + respuestas ligadas |
| 0086 | Matriz de capacidades de props/eventos + modo estricto |
| 0087 | `UIThreadRunner`: segundo contexto QuickJS en el hilo de UI (§10.1) |
| 0088 | `__src`: provenance estático del src del worklet — capturas validables (§10.1) |
| 0089 | Composición de animaciones (`withSequence`) + settle post-release de drag (§10.2) |
| 0090 | Linter estático de capturas de worklet en build (§10.1) |
| 0091 | Router `@elurjs/core` vs router universal: límite de capas (§11.4) |
| 0092 | `SharedRegionDecl` normalizado a type-strings del DSL |
| 0093 | `permission.request` como comando estándar del ABI (§14.1) |
| 0094 | Dispatch `worker`/`any` + `timeoutMs` en ModuleRegistry (§14.1) |
| 0095 | Carril TCK-módulos (`elur.tck` + `runModuleTck`) (§17.1 T5) |
| 0096 | CESM `mode:"ring"`: semántica fijada (superado por 0105 que lo implementa) |
| 0097 | Tooling de plugins diferido (superado por 0104/0106 que lo implementan) |
| 0098 | `moduleAbi` declarado por el host en el handshake (§14.2) |
| 0099 | Resolución ambient de módulos — facades estilo RN (§14.3) |
| 0100 | Auto-declaración de módulos por import — `declareModule` (§14.2) |
| 0101 | Resolución por plataforma en build + `Platform` + `mountApp` (§3.1) |
| 0102 | Merge de permisos `plugin.json` → `AndroidManifest` en build (§14.3) |
| 0103 | Registrant de módulos generado + ownership híbrido del proyecto nativo (§14.3) |
| 0104 | Toolchain de release: signing, AAB, splits, keep-rules, 16 KB, motores AAR, `elur dev`, `plugin create/add` (§15) |
| 0105 | CESM `mode:"ring"` implementado: ring SPSC byte-orientado end-to-end (§14.6) |
| 0106 | Observabilidad: traza de módulos, `elur debug --trace`, codec binario `elur.binary-codec`, `dev --json` (§16, §7.3) |
| 0107 | Perfil de layout L1 + oráculo Yoga host-side + corpus 19/19 (§9.2) |
| 0108 | Semántica a11y como op dedicada `update-semantics` — DL ABI 9 (§4.3) <!-- docgen:skip --> |
| 0109 | Protocolo composition-safe de text input — EVENT_CONTRACT 2 (§8.2) <!-- docgen:skip --> |
| 0110 | Yoga vendored 2.0.1 → 3.2.1, C++20, errata explícita, corpus verde sin rebase (§9.1) |
| 0111 | `plugin sync` cruza manifest↔clases + linter de módulos completo; hot reload con snapshot de estado por `devSeq` (§14.5, §3.4) |
| 0112 | Métricas reales JsThread-confined: `nativeYogaNodeCount` y heap JS (`JS_ComputeMemoryUsage`/`getHeapInfo`) (§16.3) |
| 0113 | CESM ops extendidas: `cas`, `waitVersion`/`notify`, `buffer()` zero-copy, bytes/string/struct, `ringWait` — NATIVE_ABI 7 (§14.6) |
| 0114 | Deps androidx: `core` explícito, `activity` (back unificado), `window` (viewport eager), `tracing` (Perfetto), `profileinstaller` (§15.3) |
| 0115 | Coil 3 delegado en `ElurImageService` — fetch/disk-cache/downsampling Coil; identidad, waiters y budgets propios (§15.3) |
| 0116 | Medida de texto off-UI: `PrecomputedText`+`StaticLayout` en JsThread; 34/39 medidas fuera del hilo UI (§9.5) |
| 0117 | SEMANTICS_VERSION 2: `checked`/`selected`/`disabled`/`hint`/`focused`/`focusable` por `update-semantics` (§4.3) <!-- docgen:skip --> |
| 0118 | Features Yoga 3.2.1 en el wrapper: alignContent, aspectRatio, boxSizing, direction/RTL, edges lógicos, static, contents, baseline, border por edge (§9.3) |
| 0119 | Codecs wire generados desde `wireSchema.ts` → `dlOps.inc` + `DlOpsDecode.kt`; property tests fast-check (§7.3) |
| 0120 | Pipeline en unidades lógicas + `PointScaleFactor` — DL ABI 10; el snapping al píxel lo hace Yoga (§7.1, §9.3) <!-- docgen:skip --> |
| 0121 | Lista nativa: árbol Yoga por view-holder — elimina el mini-flex paralelo (§8.1) |
| 0122 | Delegado de layout por subárbol (`layout` StyleKey + `customMeasure`/`customLayout` post-pasada); `masonry` y `grid` built-in (§9.4) |
| 0123 | `canvas` `renderPolicy:"custom"` pinta por libelur-skia.so — primer píxel Skia; árbol completo sigue gated (§6.4, §19.3) |
| 0124 | Evaluación Taffy (PoC Rust) — grid nativo viable; adopción diferida como delegado `layout:"grid"` (§9.4) |
| 0125 | Paridad visual Android — la app de referencia se valida con capturas en ambos targets (§17.4) |
| 0126 | Documento web completo: metadata, `<head>`, enlaces, theme-color (§13.1) |
| 0127 | Backend web aplica L1 (`ELUR_BASE_CSS`) + herencia de estilos de texto + shorthand `flex` — IR 10 (§4.5, §9.2) |
| 0128 | Shell web corregido (layering push/pop, overflow-x:clip) + fragmentos disueltos + `list` display:contents (§11.1) |
| 0129 | `content-visibility` solo en filas `list`; canvas Android en unidades lógicas (§13.1) |
| 0130 | Expresiones reactivas `${() => expr}` en `ui`` — texto, props, estilo por clave, regiones dinámicas (§4.5) |
| 0131 | `stateStyle`: estilos por estado pressed/focused/disabled — serializador web + `ElurBoxDrawable`+state lists Android (§4.5) |
| 0132 | `createTheme` + `systemColorScheme` (matchMedia / uiMode + `__elur_scheme`) (§9.6) |
| 0133 | File-based routes: `gen-routes` → `routes.gen.ts` lazy, `_layout`, `generateStaticParams`, `href` auto-navega (§11.1) |
| 0134 | Hidratación + negociación ambient, timers embebidos (suspend/close), `clock()` perezoso, `persisted()` (§13.2, §9.6) |
| 0135 | Registro de fuentes: `elur.app.json` `fonts[]` → assets + `ElurFontRegistry` / `/_elur/fonts/` + `@font-face` (§9.5, §15.2) |
| 0136 | i18n: `DateOpts.zone` con tabla de zonas **generada desde tzdata IANA** (`zones.gen.ts`, transiciones reales 1970→2100; `ZONE_RULES_VERSION` 2), locale/hostInfo reactivos, `createI18nSync` SSR (§9.6) |
| 0137 | SSG universal + streaming SSR con swap de metadata `data-elur-head` (§13.3) |
| 0138 | Plantillas de fila `ui`` en listas nativas (`repeat({template})`, `row.*` → field) (§8.1) |
| 0139 | Paridad geométrica + inspector: rects por id ↔ `[rect]` ElurTrace, reloj fijado, `elur inspect` (§16.4) |
| 0140 | `lineHeight` unitless = caja CSS exacta en Android — medida `lineCount×lh×ts`, incl. filas (§9.5) |
| 0141 | Build/dev SSR autocontenido: `dist/ssr/server.js` ejecutable + watch con restart (§13.4) |
| 0142 | Esquema de color SSR por cookie/`Sec-CH-Prefers-Color-Scheme` + `data-elur-scheme` (§13.2) |
| 0143 | Paridad visual en CI: golden web por PR, nightly emulador, tolerancias por clase de nodo, `--config` (§16.4) |
| 0144 | Oráculo de layout en Chromium + manifiesto `web-divergences.json` (§9.2) |
| 0145 | Admisión de opcodes: metadata `adr`/`scope`/`justification` en `WIRE_OPS`, set cerrado de component-ops, gate en `gen-wire-codec` (§7.1) |
| 0146 | Presupuesto de divergencias web↔nativo: fichas `{class,adr,note}` en las tres fuentes + `check-divergences` en CI (§9.2, §17) |
| 0147 | `spans`: texto enriquecido inline en `text` por `update-props` — web `<span>`/`<a>`, SSR `spanTree`, Android `SpannableStringBuilder` (§9.5) |
| 0148 | Restauración de scroll tras remount: `scroll` aditivo en NavStackSnapshot, tracker `__elur_sct` por scrolleable nombrado, prop `scrollTop` por `update-props` (§3.3, §11.3) |
| 0149 | Gestión de foco: `focus` aditivo en NavStackSnapshot, tracker `__elur_foc`, restore por `update-semantics focused` en remount y pop-back, foco a11y `TYPE_VIEW_ACCESSIBILITY_FOCUSED` en Android (§3.3, §11.3) |
| 0150 | `sticky`: prop `update-props` (fuera del vocabulario Yoga — ajuste visual post-layout) que pinea hijos de scroll-view al top; web `position:sticky`, Android `translationY` por tick de scroll con clamp al containing block (§4, §9) |
| 0151 | Política de migración de snapshots: ventana `[MIN, CURRENT]` en `loadRestoreSnapshot` y `NAV_STATE`; descarte fuera de ventana CON log (caso OTA); bumps solo en ruptura — campos aditivos no bumpan; el payload de la app migra en `restore()`/`accept()` (§3.3, §7.5) |
| 0152 | Vocabulario semántico v3 (SEMANTICS_VERSION 3): `expanded`/`invalid`/`required`/rango `valueMin-Max-Now-Text`/`actions`/`checked:"mixed"` por `update-semantics`; evento universal `action` (EVENT_CONTRACT_VERSION 3) — TalkBack `performAccessibilityAction` en Android, CustomEvent `elur:action` en web; `required`/`valueText` approx en Android (stateDescription), `actions` web:no (sin API DOM) (§4.3, §4.4) <!-- docgen:skip --> |
| 0153 | Puerta doc↔código: `docs/doc-data.json` generado desde `src/` por `gen-doc-data.mjs` + bloques `<!-- docgen:* -->` reinyectados por `check-doc-sync.mjs` (`--write`/`--check`) + guard inline de versiones stale con supresión explícita `docgen:skip` (§17, §18) |
| 0154 | Matriz de paridad multi-eje (`visual-parity --matrix`): carriles vp 320/390/768 + dark + rtl + fontScale (android-only — sin equivalente CSS), diff perceptual `--perceptual`, goldens por carril en `tests/e2e/golden/matrix/` (§17.4) |
| 0155 | Dirección ambiente RTL en Yoga: `layoutDirection`/extra `rtl` → `g_direction` en todas las `CalculateLayout` (root, medida, árboles de fila); `setViewport(w,h,density,rtl)`; `force_rtl` no es clave del sistema (`force_rtl_direction` lo es pero no propaga en emuladores API 35) |
| 0156 | QuickJS-ng pineado `60984dc` (post-0.17.0, BC 28) vendored en el cmake de Android y como clone de referencia del oráculo (`QJS_BIN`) — un solo árbol para runtime y tooling (§12.2) |
| 0157 | Pipeline `.qjsc`: `gen-es5 → qjsc -b -C -s -s` (BC 28) cargado por `JS_ReadObject`+`JS_EvalFunction`; init on-device −40 %, assets −26.9 % vs hbc — misma política que hbc (fail-closed con `--require-qjsc`) (§12.2, §15) |
| 0158 | ABI de host explícita: `BRIDGE_ABI_VERSION 1` reportada en el runtime (`bridgeAbi=N`), contrato de hilos normativo (hilo JS único, apply en UI del host, medida collect→drain, `uiWorklet` única excepción, eventos serializados, `callCommand` no bloqueante), `platform` declarada por el host, binding de módulos in-process (§7, §19.4) |
| 0159 | Entrada desktop decidida: `pointer`/`contextmenu`/`key` → `EVENT_CONTRACT 4` — bump + emisores aterrizan con el primer aplicador desktop; políticas Tab=orden documento, focus ring host, scrollbars=cromo, cursor=heurística, texto no seleccionable, Alt+←=back, una ventana, `window{}` aditiva (§4.4, §19.4) |
| 0160 | Port Linux — hallazgos de plataforma: wire del host locale-invariante (`g_ascii_*` — `gtk_init` fija `LC_ALL`), alias declarada→real de las fuentes de `elur.app.json` resuelto en el host (fontconfig ignora las reglas `<alias>` inyectadas en runtime), `--trace` omite `display:none` como el colector web (§19.4) |
| 0161 | Paridad `--screens`: `--deeplink` en Linux replica el contrato Android (`path?query` → `__elur_deeplink`); alineación estructural de ids en la comparación de pantallas (§17.4, §19.4) |
| 0162 | `fontScale` en Linux con semántica sp de Android (declarado × factor en CSS y en la medida): `ELUR_FONT_SCALE` > `text-scaling-factor` de GSettings (con watch en vivo) > 1.0; el runner de paridad lo fija siempre (§9, §19.4) |
| 0163 | `overflow:hidden` en Linux: `ElurClip` (widget contenedor, medida = caja Yoga, clip `GTK_OVERFLOW_HIDDEN` — GTK4 recorta a la border-box redondeada si el clip lleva `border-radius` CSS) + aislamiento de `kv` en el runner (§9, §19.4) |
| 0164 | Transiciones nav-* en Linux: `gtk_widget_add_tick_callback` interpola `gtk_fixed_move` + overlay de saliente; easing cubic-bezier exacto por Newton/bisección (§11, §19.4) |
| 0165 | Transiciones declarativas: `TransitionDef` DOM-free + `registerTransition` + `resolveTransitionSpec` (unknown→system warnOnce); `def` viaja en el spec — wire `u8 kind` + `str32` JSON en custom → **DL_ABI 11**; web WAAPI, Android ViewPropertyAnimator, Linux frame-clock (§7.1, §10, §11, §E) |
| 0166 | IME composition en Linux: `GtkIMMulticontext` observador en paralelo al IM del entry (key-controller en fase capture que nunca traga la tecla) → fases `start`/`update`/`end`, `input` con `composing` y deferral del eco de `value` (§8, §19.4) |
| 0167 | `spans` en Linux: `PangoAttrList` (rangos UTF-16 → bytes, la medida hereda los attrs) + `href` por hit-test `pango_layout_xy_to_index` → `__elur_span_href`; paridad con web/Android (§4.3, §19.4) |
| 0168 | `stateStyle` en Linux: cada estado compila a `.elur-n<ID>:<pseudo>{…}` en el provider del nodo — pseudo-estados GTK con la prioridad del contrato (§4, §19.4) |
| 0169 | `animate`/`animate-exit` en Linux: tick propio con curvas por keyframe; `animate-exit` retiene el nodo como overlay zombie hasta completar (§10, §19.4) |
| 0170 | ImageService en Linux: libsoup-3 async con finish en el main context (single-thread ADR-0158 — sin pool) + `gdk_texture_new_from_bytes`; identidad `src`+bucket, waiters por nodo, LRU 16 MB, `data:` y archivo local (§14, §19.4) |
| 0171 | `update-semantics` → AT-SPI en Linux: roles/estados/props por instancia GTK4 (`accessible-role`, `gtk_accessible_update_state`), `accessible:false`→ROLE_NONE excluye del árbol, live-regions con `gtk_accessible_announce` gateado al nacimiento del nodo; `actions` no alcanzable (sin API por instancia) — declarado (§4.3, §19.4) |
| 0172 | Conformidad de host por terceros: ABI de host como dato normativo (`hostAbi.ts` → Apéndice I generado + test de deriva contra el backend y los dos hosts), `ElurBridge.bridgeAbi` declarado con fail-loud, carril de host en el TCK de sesión, eco hostil y cero payloads inválidos en el de módulos, `run-tck --host` con gate de versiones y reporte JSON; estándar declarado: regresión hasta que un tercero pase (§17.2, Apéndice I) |
| 0173 | Licencias: código Apache-2.0 (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`); documento CC-BY-4.0 + OWFa 1.0 del titular para implementadores; `TRADEMARKS.md` («compatible con Elur» exige reporte `run-tck` en verde); DCO 1.1; la licencia de cada fuente declarada viaja con los `.ttf` en cada artefacto (§23.4) |

## D. Especificación del IR (IR_VERSION 10)

### D.1 Definición formal

El IR es la representación intermedia de la UI: un árbol de datos serializable, versionado y multiplataforma. No es DOM, UIKit, Compose, Skia ni display list. El parser convierte `ui`` ` en un objeto tipado; cada backend decide cómo materializarlo.

```ts
type IRDocument = {
  irVersion: number;                    // == IR_VERSION (10); rechazo estricto en mismatch
  root: IRNode;
  handlers?: Record<string, HandlerDescriptor>;
};

type IRNode = {
  id?: string;
  type: string;                          // vocabulario universal — nunca tipos nativos
  props?: Record<string, unknown | Binding>;
  style?: Style;                         // solo props seteadas; el backend resuelve shorthands
  children?: IRNode[] | IRNode[][];      // arrays de hijos admitidos (ADR-0027)
  text?: string | TextBinding;
  events?: Record<string, EventBinding>;

  // Platform views (solo vía definePlatformView de un módulo)
  module?: string;
  view?: string;

  renderPolicy?: "auto" | "custom" | "native";

  // Listas (dos ejes ortogonales — ADR-0056):
  list?: {
    items: Binding;
    keyFn: string;
    renderItem: IRNode | string;         // template IR o id de factory (ADR-0037)
    materialization?: "auto" | "host" | "js";  // propietario de la ventana
  };

  semantics?: Partial<Record<SemanticKey, unknown>>;   // ADR-0108
};

type Binding = {
  kind: "signal" | "computed" | "template" | "expression";
  signal?: string;
  parts?: string[];
  expressions?: unknown[];              // ${() => expr} — regiones/props/estilos reactivos (ADR-0130)
};

type EventBinding = {
  handler: string;                        // referencia, nunca la función
  class?: "discrete" | "continuous";
};

// Prop `spans` en nodos `text` (ADR-0147): rangos UTF-16 con solapamiento
// solo por anidación; viaja por update-props (prop aditiva, sin bump de IR).
type TextSpan = {
  start: number; end: number;
  style?: Partial<Record<TextSpanStyleKey, number | string>>;
  href?: string;                          // navegación ADR-0133 vía __elur_span_href
};

type HandlerDescriptor = {
  name?: string;
  kind: "js" | "command" | "worklet";    // worklet = spec serializable validada
};
```

### D.2 Reglas de oro

El IR SÍ lleva: `irVersion` siempre; tipos universales; props universales (`as`, semántica declarativa); estilo del perfil L1; `children[]`; eventos por referencia a handler con clase opcional; bindings inline; metadatos `module`/`view` de platform views.

El IR NO lleva: funciones; nodos de plataforma (DOM/Views/Compose); comandos de renderer; coordenadas resueltas (`x,y,w,h` son del Display List); handlers reales; estado vivo; APIs de plataforma.

### D.3 Generación del IR

- **Nivel runtime (implementado)**: el template tag `ui`` ` parsea a IR con bindings en cada render.
- **Builder manual**: funciones `column()/text()/button()` producen el mismo IR — base de tests y de SDUI.
- **Compilador estático**: transformación build-time de `ui`` ` a `createIR()` — futuro, no necesario para el contrato (el IR ya es dato).

### D.4 Vocabulario de estilo (`StyleKey`)

El conjunto exacto vive en `src/ir/schema.ts` (`type StyleKey`) — cerrado, crece solo por ADR + bump de `IR_VERSION`. Por grupo semántico:

| Grupo | Claves | Ruta |
| --- | --- | --- |
| Dimensiones | `width`/`height`/`min*`/`max*`, `boxSizing` (border-box default W3C | content-box), `direction` (resuelve bordes lógicos e invierte flex) | Yoga / CSS |
| Flexbox | `flexDirection`, `flexWrap`, `alignItems/Self/Content`, `justifyContent`, `flexGrow/Shrink/Basis`, `gap`/`rowGap`/`columnGap`, `flex` (shorthand → longhands en reconciler, nunca en wire) | Yoga / CSS |
| Aspecto | `aspectRatio` | Yoga / CSS (con min/max respetuosos) |
| Spacing | `padding*`/`margin*` físicos + lógicos `Inline*`/`Block*` (resueltos por `direction`) | Yoga / CSS |
| Posición | `position` (incl. `static` sin offsets), `top/right/bottom/left`, `inset*` lógicos, `zIndex`, `display`, `overflow` | Yoga + aplicador |
| Delegado de layout | `layout` (ADR-0122: delegado por subárbol — p.ej. `masonry` — fija dims auto y sustituye rects flex de hijos; params viajan por `layoutParams`) | backend |
| Texto/color | `color`, `backgroundColor`, `fontSize/Weight/Family/Style`, `lineHeight` (unitless = caja CSS exacta, ADR-0140), `textTransform/Align/Decoration`, `letterSpacing` | aplicador |
| Visual | `opacity`, `boxShadow`, `objectFit` | aplicador |
| Bordes | `borderRadius`, `borderWidth/Color/Style` + por-edge físicos y lógicos (Yoga reserva; Android dibuja por `ElurBoxDrawable`, ADR-0131) | Yoga + aplicador |
| Transforms | `translateX/Y` (unidades lógicas), `scaleX/Y`, `rotate` (grados) — propiedades de **compositor, post-layout**: no pasan por Yoga. R6.1: un valor animado por worklet no debe escribirse por update-style (last-writer-wins; no detectado aún) | compositor |

`CanvasCmd` (vocabulario de dibujo del elemento `canvas`): §6.4.

## E. Especificación del Display List (DL_ABI_VERSION 11)

### E.1 Wire format binario

```
frame_header:  u8 'E' | u8 'L' | u8 abiVersion | u8 flags | i32 frame | i32 opCount
op:            u8 opcode + payload
str16:         u16 byteLen + UTF-8 bytes
props entry:   str16 key + u8 tag + payload tipado
attach-event:  + u8 class (0=discrete, 1=continuous)          (ADR-0034)
nav ops:       depth autoritativo + navV + stack ids base→top (ADR-0032)
semantics:     str16 key | u8 tag | payload — clave null retira (ADR-0108)
layout op:     x/y/w/h en unidades lógicas — el host convierte; PSF redondea en Yoga (ADR-0120)
transition:    u8 kind (0=system/1=none/2=custom); custom añade str32 JSON del spec
               resuelto {kind,name,duration?,def?} (ADR-0165 — bump 10→11)
```

- El decoder rechaza `abiVersion` mismatch (fail-loud).
- IDs del wire: **numéricos** — el bridge mantiene `idMap` string→number (decisión A.6 de v4.1, vigente).
- JSON sigue disponible en modo debug/tooling; nunca en runtime.

### E.2 Catálogo de ops

Generado de `WIRE_OPS` (`src/transport/wireSchema.ts`, la tabla canónica que compila los encoders y el decoder): payload de cada op tras su `u8 opcode`, en el orden del wire. `str16`/`str32` = longitud u16/i32 + bytes UTF-8; `entries` = i32 count + (str16 key · u8 tag · payload) con tag 0 f64, 1 str16, 2 null (retira), 3 bool (solo semántica); `json` = str32 con JSON. La op 17 es interna del host (§7.1).

<!-- docgen:wire-ops -->
| Opcode | Op | Payload (tras el opcode) | Scope | ADR |
| --- | --- | --- | --- | --- |
| 1 | `create-node` | i32 id · str16 type | core | ADR-0002 |
| 2 | `update-text` | i32 id · str32 value | core | ADR-0002 |
| 3 | `update-style` | i32 id · entries style | core | ADR-0050 |
| 4 | `update-props` | i32 id · str32 json changedProps | core | ADR-0002 |
| 5 | `insert-child` | i32 parentId · i32 childId · i32 index | core | ADR-0002 |
| 6 | `remove-child` | i32 parentId · i32 childId | core | ADR-0002 |
| 7 | `move-child` | i32 parentId · i32 childId · i32 index | core | ADR-0006 |
| 8 | `delete-node` | i32 id | core | ADR-0002 |
| 9 | `attach-event` | i32 id · str16 event · str16 handler · u8 class (1 = continuous) · u8 + str32? payload | core | ADR-0034 |
| 10 | `detach-event` | i32 id · str16 event | core | ADR-0034 |
| 11 | `nav-push` | str16 shellId · str16 entryId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 12 | `nav-pop` | str16 shellId · str16 entryId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 13 | `nav-replace` | str16 shellId · str16 fromId · str16 toId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 14 | `create-platform-view` | i32 id · str16 module · str16 view · str32 json props | core | ADR-0080 |
| 15 | `update-platform-view-props` | i32 id · str32 json changedProps | core | ADR-0080 |
| 16 | `set-platform-view-visible` | i32 id · u8 visible (0/1) | core | ADR-0080 |
| 17 | `layout` | i32 id · f32 x · f32 y · f32 w · f32 h | core | ADR-0018 |
| 18 | `set-list-template` | i32 id · f64 rowHeight · str32 json template | component | ADR-0056 |
| 19 | `set-list-items` | i32 id · str32 json items | component | ADR-0056 |
| 20 | `list-splice` | i32 id · i32 index · i32 removeCount · str32 json items | component | ADR-0056 |
| 21 | `list-update` | i32 id · str16 key · str32 json fields · str32 json removed | component | ADR-0060 |
| 22 | `list-move` | i32 id · i32 from · i32 to | component | ADR-0056 |
| 23 | `reset-node` | i32 id | component | ADR-0057 |
| 24 | `update-semantics` | i32 id · entries semantics (tag 3 = bool) | core | ADR-0108 |
<!-- /docgen:wire-ops -->

Admisión de ops nuevas (ADR-0145): cada entrada de `WIRE_OPS` declara `adr`/`scope`/`justification`; `gen-wire-codec` rechaza ops sin ADR resoluble, `component` sin justificación o fuera del set cerrado — la metadata es del esquema, no viaja en el wire.

### E.3 Reglas del bridge

1. Props por batch de frame — cero mensajes sueltos; el bridge chatty no se repite.
2. Solo props que cambiaron — el diff ocurre en JS.
3. Los plugins no reciben signals — reciben valores resueltos.
4. Props serializables — sin funciones ni referencias vivas.
5. Orden garantizado dentro del frame.
6. Un solo cruce por frame — `__elurFlush()` en frame boundary.
7. Punto único de admisión de commits con cota dura y fallo explícito (ADR-0064): overflow sin pérdida silenciosa.

### E.4 Convivencia con platform views

`create-platform-view` / `update-platform-view-props` / `set-platform-view-visible` posicionan vistas reales del SO dentro del árbol; el renderer propio (cuando exista) respeta su rectángulo como overlay opaco según las reglas de §6.5.

## F. Contrato de módulos nativos (NATIVE_ABI_VERSION 7)

### F.1 Piezas del contrato

| Pieza | Fuente | Rol |
| --- | --- | --- |
| `defineNativeModule(def)` | `src/native/module.ts` | Definición JS — contrato del paquete |
| `elur.plugin.json` | raíz del paquete, generado | Manifiesto verificable por `plugin sync` |
| `bindings.android.class` / `bindings.ios` | manifest (autorable) | FQN de la clase host + ctor args |
| `ElurModuleRegistrar.kt` | generado por build | `registerAll()` instancia bindings |
| `ModuleHello` | handshake | sessionId/platform/moduleAbi/capabilities/modules |
| `MODULE_CTL` | canal de control | hello/invoke/subscribe/release-all/session_reset/cesm.create |
| `resolveModule(name)` | runtime | Handle negociado o sentinel `unavailable` |

### F.2 Handshake y errores

```ts
// hello →
{ sessionId: 7, platform: "android", moduleAbi: 7,
  capabilities: ["elur.binary-codec"], modules: ["location","kv","i18n"] }

// invoke → { module, command, args, sessionId } → result | error
// error → { code: "permission_denied"|"unavailable"|"cancelled"|"timeout"|
//                  "unknown_command"|"internal"|"shared_memory_*" }
```

- `permission.request` es comando estándar del ABI (ADR-0093).
- Dispatch declarado por comando: `threading: "main"|"worker"|"any"` + `timeoutMs` (ADR-0094).
- Host Objects por handles ligados al epoch de sesión (ADR-0079): un handle de sesión muerta es inválido — fail-loud.
- La clase de evento (`discrete`/`continuous`) es parte del ABI del módulo.

### F.3 Flujo de build de un paquete

1. Autoría: `defineNativeModule` + `src/` DOM-free + `<plataforma>/` con binding host.
2. `elur plugin manifest` genera `elur.plugin.json` (exports por primitiva + `types` + permisos completos + `platforms` + `fallback.web`).
3. Consumidor: `bun add` + `import` — el scan del build auto-declara.
4. `elur build` → registrar Kotlin + sourceSets + keep rules + `<uses-permission>` mergeados.
5. Verificación: `plugin check`/`plugin sync` + TCK-módulos (`runModuleTck`, carril `elur.tck`).

### F.4 El DSL de tipos del def (`specType.ts`)

Los tipos de comandos/eventos/props se declaran en un DSL de strings cerrado — `src/native/specType.ts` lo parsea y valida fail-loud:

```
"string" | "number" | "boolean" | "bytes"      — primitivos
"\"a\"|\"b\""                                  — unión de literales
"<tipo>?"                                      — nullable
name?: <tipo>                                  — campo opcional
"<tipo>[]"                                     — array
"MiStruct"                                     — struct nombrado (types{} del def)
"@HostObject"                                  — referencia opaca a host object
```

`bytes` = payload binario (viaja por codec/CESM donde esté la capability). Los structs nombrados se resuelven contra `def.types`. De cada def se generan las proyecciones: TS tipado del lado JS, Kotlin del lado host, y la entrada `types` de `elur.plugin.json` — un solo DSL alimenta los tres.

### F.5 Paquetes de referencia

`@elurjs/i18n` (perfil i18n DOM-free con CLDR embebido, ADR-0074/0078), `@elurjs/kv`, `@elurjs/location` — viven en `packages/` y ejercitan el contrato completo incluyendo permisos y bindings Android reales.

## G. CrossEngineSharedMemory (CESM) — spec operativa

### G.1 Propósito

Fast-path zero-copy entre motores/contextos para datos binarios o numéricos de alta frecuencia/gran tamaño, con fallback serializable obligatorio. Nunca comunica UI, estado de app ni comandos.

### G.2 Arquitectura

```mermaid
flowchart LR
    JS["JS / Worklet"] --> PR["Proyección JS<br/><i>handle opaco</i>"] --> AD["Engine Adapter<br/><code>quickjs · hermes</code>"] --> CORE["CESM Core<br/><code>native/cesm/</code>"] --> MEM["Memoria nativa<br/><i>JNI en targets/android</i>"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class JS,PR,AD,CORE,MEM impl
```

El core no conoce motores; los adapters sí. Los plugins interactúan con CESM solo a través de la Capa 3.

### G.3 Modos de región

| Modo | Semántica | Uso |
| --- | --- | --- |
| `plain` | Slots f64 + seqlock | Estado numérico compartido JS↔UI (worklets) |
| `ring` | Byte ring SPSC: `ringWrite` parcial fail-on-full, `ringRead` FIFO con wraparound | Payloads binarios (codec ADR-0106), streams |

Control: `cesm.create` (ctl del canal de módulos) crea regiones bajo demanda; `attachSharedRing` (facade pública) adjunta un ring existente. Gating por declaración en `sharedMemory` del def + capability `elur.shared-memory`.

### G.4 Ciclo de vida y sincronización

create/attach por nombre → handle opaco → refcount → `dispose()` determinista. Una región nunca se libera con proyección JS viva. La sincronización es explícita: `atomicLoad/Store/Add`, `lock/unlock`, `cas` (compare-exchange), `waitVersion`/`notify` (futex sin sondeo), `buffer()` (proyección ArrayBuffer zero-copy), `bytes`/`string`/`struct` en ring y `ringWait` para consumo bloqueante acotado — sin semántica `SharedArrayBuffer`/`Atomics` estándar garantizada entre motores (ADR-0113, NATIVE_ABI 7).

### G.5 Fallbacks y comportamiento por target

| Feature con CESM | Fallback obligatorio |
| --- | --- |
| Estado de gesto para worklet | Evento continuo coalescido por bridge |
| Payload binario grande (codec) | Comando serializado JSON normal |
| Sensores/streams | Evento continuo normal |
| Animación | Display list batcheado |

| Target | Comportamiento |
| --- | --- |
| Android producción | Backing nativo + JNI en ambos bridges; opt-in con fallback |
| Web | Sin CESM por defecto; fallback serializado siempre |
| Desktop D2 | QuickJS-ng + CESM = fast-path real previsto |
| iOS (futuro) | Mismo contrato vía adapter Obj-C++ |

### G.6 Errores y reglas duras

`shared_memory_unavailable`, `shared_memory_handle_invalid`, `shared_memory_access_denied` — fail-loud. Reglas: opt-in siempre; capability obligatoria; nunca camino único; handles opacos; refcount; sincronización explícita; el Display List sigue siendo el camino de UI; CESM no aparece en el IR.

### G.7 Diferidos declarados

Multi-colas CESM y bytecode splitting dev/prod — §23.3. (CAS, `wait`/`notify`, proyección `ArrayBuffer`, strings/structs en ring y verificación on-device del ring llegaron en ADR-0113 + la corrida del 2026-10-04: 24 tests nativos host + lanes qjs + TCK en dispositivo.) Adopción del codec binario por un consumidor real — el codec generado (ADR-0119) ya cubre el frame path; falta un módulo con overhead JSON medible.

## H. Hallazgos que quedan como contrato

Reglas derivadas de bugs/medición real, con su certificación en el TCK:

1. Comportamiento declarativo en IR (`overflow:"scroll"` como dato; prohibida auto-detección) — −43 % jank medido.
2. `effect()` ejecuta síncrono al registrarse — fundamento del modelo transaccional.
3. El flush es del reconciler/backend, nunca del effect — emit ≠ flush.
4. `delete-node` limpia todos los índices auxiliares incluidos inversos — leak real corregido.
5. `eglSwapInterval(0)` obligatorio cuando el renderer está paceado por Choreographer (path Skia PoC).
6. No `yoga.dirty()` con nodos sin layout previo — SIGABRT nativo no atrapable (vigente en 3.2.1).
7. `flexGrow` no va en nodos con measure function — envolver el texto en container.
8. Hermes requiere ES5: Babel + `hermesc` HBC 99 en build; paridad dev/prod en CI obligatoria.
9. `TextEncoder` no existe en QuickJS/Hermes — encode UTF-8 manual en JS (3.6× peor caso, aceptado).
10. Logging por frame contamina benchmarks — desactivar en medición.
11. Pending jobs en QuickJS: `JS_ExecutePendingJob` tras cada `callHandler`; Hermes requiere polyfill `setImmediate`.
12. ES module inline con `export` no crea variables locales — el client router se sirve como archivo separado.
13. MIME estricto `text/javascript; charset=utf-8` para ES modules.
14. Endpoint SPA retorna el HTML completo del contenedor `#app`.
15. Una autoridad por fuente de eventos: coalescencia por identidad de nodo, envelope con `node`, detach real (ADR-0063).
16. Punto único de admisión de commits con cota dura y fallo explícito — overflow sin pérdida silenciosa (ADR-0064).
17. Posiciones siempre dentro del sistema de layout del SO — nunca traslaciones visuales.
18. Handles de módulo ligados al epoch de sesión — un handle de sesión muerta es inválido (ADR-0079).
19. El pipeline de layout corre en unidades lógicas end-to-end — `PointScaleFactor` de Yoga hace el snapping al píxel (ADR-0120, DL_ABI 10). <!-- docgen:skip -->
20. `plugin.json` lleva `PermissionDecl` completos — el build materializa permisos sin abrir el TS.
21. `applicationId` se deriva de `elur.app.json` — los runners toman `--config` para no lanzar el paquete equivocado (lección Mareas, ADR-0143).
22. Módulos ambientes: `declareModule` debe ejecutarse antes de `negotiate` — el composition root importa el estado de la app antes del mount; la carga perezosa de páginas no puede declararlos (lección Mareas, §14.5).
23. `lineHeight` unitless es caja CSS exacta (`lineCount × lh × fontSize`) — las métricas naturales de la fuente no definen altura de línea en ninguna plataforma (ADR-0140).

## I. ABI de host: superficie `ElurBridge` (BRIDGE_ABI_VERSION 1)

Lo que un host implementa para ejecutar un bundle Elur, generado de `src/backends/native/hostAbi.ts` (ADR-0158, ADR-0172). `tests/unit/test-host-abi.test.ts` ata estas tablas a la interfaz real del backend y a los canales que despachan los hosts Android y Linux: una entrada que falte, sobre o cite un ADR inexistente rompe CI. Junto con el Apéndice E (Display List) y el F (módulos) es todo lo que un tercero necesita leer — no el código de otro host.

### I.1 JS → host: miembros del objeto global `ElurBridge`

La capacidad la declara la presencia del miembro; los marcados «requerido» deben existir siempre. El backend usa el primer carril de flush presente: `flushOps` > `flushBinary` > `flush`.

<!-- docgen:host-abi-calls -->
| Miembro | Firma | Capacidad | ADR | Contrato |
| --- | --- | --- | --- | --- |
| `flush` | `flush(json: string): void` | requerido | ADR-0008 | Display List del frame como JSON `{frame, ops}` (carril de debug y mínimo obligatorio). El backend usa el primer carril presente: flushOps > flushBinary > flush. |
| `flushBinary` | `flushBinary(bytes: ArrayBuffer): void` | flushBinary | ADR-0008 | Mismo frame en el wire binario (Apéndice E); el decoder rechaza `abiVersion` ≠ DL_ABI_VERSION. |
| `flushOps` | `flushOps(frame: number, ops: DisplayOp[]): void` | flushOps | ADR-0017 | Ops como objetos JS del mismo contexto — el host codifica o aplica sin pasar por string (Android codifica en C++; Linux aplica directo). |
| `requestFrame` | `requestFrame(): void` | requestFrame | ADR-0025 | Pide UN callback de frame (vsync del host) → `__elur_frame`. Varias peticiones antes del frame cuentan como una. Sin el método el batching cae al microtask. |
| `setTimer` | `setTimer(id: number, ms: number): void` | timers | ADR-0134 | Arma (o re-arma) el timer one-shot `id` → `__elur_timer` con payload `id` tras `ms`. El backend instala `setTimeout`/`setInterval` encima. |
| `clearTimer` | `clearTimer(id: number): void` | timers | ADR-0134 | Cancela el timer `id`; un disparo ya cancelado no debe llegar. |
| `openUrl` | `openUrl(url: string): void` | openUrl | ADR-0133 | Abre una URL externa con la app del sistema. |
| `colorScheme` | `colorScheme(): "light" \| "dark"` | colorScheme | ADR-0132 | Esquema de color del SO al arrancar; los cambios en vivo llegan por `__elur_scheme`. |
| `debugNow` | `debugNow(): number` | debugNow | ADR-0139 | Reloj fijado para paridad/capturas (ms epoch); ≤ 0 = reloj real. |
| `supportsNativeList` | `supportsNativeList(): boolean` | nativeList | ADR-0054 | true = el host entiende las ops 18–23 y posee ventana, reciclaje y bind por ítem. |
| `supportsSkia` | `supportsSkia(): boolean` | skia | ADR-0123 | true = `canvas` con renderPolicy "custom" se pinta en el host; ausente, degrada a vistas con warn. |
| `callCommand` | `callCommand(callId: number, module: string, command: string, argsJson: string): void` | modules | ADR-0076 | Invoca un comando de módulo; responde exactamente una vez por `__elur_module_result`, nunca bloquea. `module = "__elur_module_ctl"` es el canal de control (handshake/subscribe/unsubscribe/release-all/cesm.*) que atiende el registry del host (Apéndice F). |
| `cancelCommand` | `cancelCommand(callId: number): void` | modules | ADR-0076 | Cancelación cooperativa; el módulo puede responder `cancelled` o ignorarla. |
| `uiWorkletStart` | `uiWorkletStart(specJson: string): void` | uiWorklet | ADR-0087 | Arranca un worklet en el contexto JS del hilo de UI; resultados por `__elur_uiwk`. |
| `uiWorkletCancel` | `uiWorkletCancel(id: string): void` | uiWorklet | ADR-0087 | Cancela el worklet `id`. |
| `uiWorkletSyncSignal` | `uiWorkletSyncSignal(name: string, v: number): void` | uiWorklet | ADR-0087 | Propaga al contexto UI un signal capturado por un worklet vivo. |
| `uiWorkletReset` | `uiWorkletReset(): void` | uiWorklet | ADR-0087 | Teardown del contexto UI de la sesión. |
| `engine` | `engine: string` | requerido | ADR-0044 | Motor DECLARADO por el host ("quickjs-ng", "hermes", …) — el runtime nunca lo infiere. |
| `platform` | `platform: string` | requerido | ADR-0044 | Plataforma declarada ("android" \| "ios" \| "linux" \| "windows" \| "desktop"); alimenta `Platform.OS` sin define. Ausente = "android" (legado). |
| `bridgeAbi` | `bridgeAbi: number` | requerido | ADR-0172 | Versión de esta superficie que el host implementa. ≠ BRIDGE_ABI_VERSION del bundle → la sesión no arranca (fail-loud); ausente = host previo a la declaración. |
<!-- /docgen:host-abi-calls -->

### I.2 Host → JS: canales

El host entrega cada canal llamando `__elurCallHandler(nombre)` o `__elurCallHandlerWithString(nombre, payload)`.

<!-- docgen:host-abi-channels -->
| Canal | Payload | Cuándo | ADR |
| --- | --- | --- | --- |
| `__elur_frame` | — | Una vez por cada requestFrame atendido (callback de vsync). | ADR-0025 |
| `__elur_timer` | id del timer (decimal) | Vence un timer armado con setTimer y no cancelado. | ADR-0134 |
| `__elur_commit_ack` | frame aplicado (decimal) | Tras aplicar el commit N en el árbol nativo. Acumulativo; habilita el backpressure (MAX_IN_FLIGHT): un host que nunca ackea nunca difiere. | ADR-0064 |
| `__elur_scheme` | "light" \| "dark" | Cambia el esquema de color del SO en vivo. | ADR-0132 |
| `__elur_suspend` | — | La superficie pasa a background (sin equivalente en desktop, ADR-0159). | ADR-0048 |
| `__elur_resume` | — | La superficie vuelve a foreground. | ADR-0048 |
| `__elur_close` | — | Teardown de la sesión; trabajo tardío posterior se descarta y se cuenta. | ADR-0048 |
| `__elur_module_result` | JSON `{callId, ok, data \| error:{code,message}}` | Respuesta única a un callCommand. | ADR-0076 |
| `__elur_module_event` | JSON `{module, event, sessionId, data}` | Evento de módulo con suscripción viva en el epoch actual; un evento emitido durante onCommand sale antes que su reply. | ADR-0076 |
| `__elur_uiwk` | JSON del resultado del worklet | Un worklet de UI termina o se cancela. | ADR-0087 |
| `__elur_back` | — | Back del sistema (botón, gesto o Alt+← en desktop). | ADR-0022 |
| `__elur_deeplink` | `path?query` (scheme y host descartados) | Arranque o reapertura por enlace, tras evaluar el bundle y drenar jobs. | ADR-0022 |
| `__elur_swipe_begin` | — | Empieza un edge-swipe de back (≤ 24 px del borde) — el JS monta el preview de forma síncrona. | ADR-0013 |
| `__elur_swipe_commit` | — | Se suelta con progreso ≥ 33 % o flick ≥ 0.3 px/ms. | ADR-0013 |
| `__elur_swipe_cancel` | — | Se suelta por debajo de los umbrales. | ADR-0013 |
| `__elur_tab:<id>` | — | Selección de una pestaña de la barra nativa del shell; `<id>` = id de la tab (el ScreenHost registra un handler por tab). | ADR-0022 |
| `__elur_span_href` | url del span | Activación de un `href` de `spans` (el JS decide interna/externa). | ADR-0147 |
| `onScroll` | desplazamiento en px físicos (decimal) | Canal escalar heredado: scroll del contenedor raíz. | ADR-0055 |
| `onDensity` | densidad del display (decimal) | Canal escalar heredado: una vez al primer layout. | ADR-0055 |
| `onViewportResize` | alto del viewport (decimal) | Canal escalar heredado: cambia el alto del viewport. | ADR-0055 |
| `<handler de attach-event>` | envelope JSON `{v, event, origin, ts, data}` (§4.4); un payload que no es envelope llega crudo | Evento de un nodo con el `handler` que asignó la op `attach-event`. Incluye los handlers internos del reconciler (`__elur_sct:*`, `__elur_foc:*`, `__elur_vscroll:*`) — el host no los distingue. | ADR-0047 |
<!-- /docgen:host-abi-channels -->

### I.3 Globals que registra el bundle

<!-- docgen:host-abi-globals -->
| Global | Firma | Contrato |
| --- | --- | --- |
| `__elurCallHandler` | `__elurCallHandler(name: string): void` | Despacha un canal o handler sin payload. |
| `__elurCallHandlerWithString` | `__elurCallHandlerWithString(name: string, payload: string): void` | Despacha un canal o handler con payload string (UTF-8 → string JS sin pérdida, astral incluido). |
| `__elurFlush` | `__elurFlush(): void` | Pull: el host pide el commit de las ops pendientes (misma admisión que el frame). |
<!-- /docgen:host-abi-globals -->

### I.4 Obligaciones de orden y entorno

<!-- docgen:host-abi-obligations -->
1. Un hilo JS es dueño único del runtime; toda llamada al bundle (eval, `__elurCallHandler*`, `__elurFlush`) ocurre en él. El apply de cada flush corre en el hilo de UI del host, en orden de frame (ADR-0158).
2. Antes del bundle: instalar `ElurBridge` (con `engine`, `platform`, `bridgeAbi`) y `console.log/warn/error` hacia el log del host. No instalar `setTimeout`: lo pone el backend sobre `setTimer`.
3. Evaluar el bundle de signals y después el de la app, y drenar la cola de jobs (Promises) tras cada entrada al runtime antes de volver al loop del host.
4. Strings del wire en UTF-8 sin pérdida en ambas direcciones; números del wire con formato y parseo independientes del locale (ADR-0160). JSON emitido por el host conforme a RFC 8259 (controles escapados).
5. Cada callCommand recibe exactamente una respuesta; ninguna llamada JS→host bloquea esperando al hilo de UI salvo la medida de texto, que sigue el patrón collect→drain.
6. Tras `__elur_close` nada más se despacha a la sesión; una sesión nueva sobre el mismo contexto vuelve a registrar sus globals.
<!-- /docgen:host-abi-obligations -->

### I.5 Declarar conformidad

1. Implementar I.1–I.4, el Apéndice E (decoder si se usa `flushBinary`, o los objetos de `flushOps`/`flush`) y el registry de módulos del Apéndice F, más el módulo de contrato `elur.tck` (§18) registrado solo para bundles `elurTck*`.
2. Hacer que el host acepte un directorio de bundles y el nombre del bundle de app, y que vuelque `console.log` a su salida.
3. Correr `bun cli/run-tck.mjs --host "<comando con {dir} y {name}>" --report reporte.json`. El runner regenera los bundles TCK, rechaza un runtime cuyas versiones no coincidan con las del contrato vigente y escribe el reporte: contrato, runtime declarado (motor, plataforma, `bridgeAbi`, capacidades), checks por carril, commit y fecha.
4. Publicar el reporte. Un host es conforme al nivel que su reporte demuestra; mientras ningún tercero lo haya hecho, el TCK es regresión del contrato (§17.2).
