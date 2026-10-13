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

Los ADRs viven en `docs/adr/` (ADR-0002…0012 existen como entradas de índice de la era v4.1; <!-- docgen:adr-range -->los textos formales van de 0013 a 0179 (167 ADRs)<!-- /docgen:adr-range -->). Esta tabla registra **lo construido**, no el historial — cada ADR citado en el cuerpo es fuente normativa de la funcionalidad descrita.

<!-- docgen:adr-registry -->
| ADR | Decisión |
| --- | --- |
| 0013 | Transiciones de navegación (stack) |
| 0014 | `list.renderItem` admite factory por item |
| 0015 | Header versionado en el Display List binario (ABI v2) |
| 0016 | Runtime Hermes V1 en Android: artifacts y jsi |
| 0017 | Encoder nativo del Display List (P1-ENC) |
| 0018 | Árbol Yoga único en C++ (P1-TREE) |
| 0019 | SSR universal: `ui`` → HTML semántico + hidratación por adopción |
| 0020 | canvas — draw-list serializable (Skia opt-in) |
| 0021 | text-input completo — keyboard/autofill/selección + evento `select` |
| 0022 | deep links / App Links — `__elur_deeplink` → router.push |
| 0023 | Prop `animate`: animación declarativa serializable |
| 0024 | Estilos reactivos por clave + vocabulario `StyleKey` expandido |
| 0025 | Worklets: contrato ahora, runner pluggable |
| 0026 | Modelo de threading Android — runtime JS en hilo dedicado |
| 0027 | ui`` acepta arrays de hijos + scope de signals por fila |
| 0028 | Commit por frame en el host embebido (batching real) |
| 0029 | Commit de render latest-wins en ScreenHost |
| 0030 | Destrucción recursiva explícita e IDs monotónicos |
| 0031 | Modelo de scopes formales y pool LRU de filas |
| 0032 | Commit de navegación con estado autoritativo (DL_ABI v3) |
| 0033 | Lista virtual: ventana materializada en el reconciler (IR v6) |
| 0034 | `attach-event` con clase de entrega + estilos estrictos (DL_ABI v4, R4.6) |
| 0035 | Pipeline acotado de imágenes remotas en Android (R5.5) |
| 0036 | Data por entry en navegación SPA + endpoint `/__elur-js/data` (R3.6) |
| 0037 | IR serializable: `renderItem` por id, factories en runtime (IR v7, F12) |
| 0038 | Vocabulario de transforms de compositor (IR v8, R6.1) |
| 0039 | Destrucción postorder, ownership de handlers y `ScreenCtx.onCleanup` |
| 0040 | Lane outbound embebido: barreras, overflow sin pérdida y acks acotados |
| 0041 | Diff keyed con treap implícito + rechazo estricto de `irVersion` |
| 0042 | Endpoint `/__elur-js/data` endurecido + `meta.hasLoader` generado (V08) |
| 0043 | Aplicador DOM único con estrategia create/adopt (V09) |
| 0044 | Descriptor de runtime explícito: identidad de motor y capacidades declaradas por el host |
| 0045 | NavStatePayload versionado y restauración de scroll settle-aware |
| 0046 | Harness de paridad y build de assets fail-closed |
| 0047 | Envelope de evento normalizado (web ≡ Android) |
| 0048 | Sesión embebida con estados (EmbeddedHost) |
| 0049 | strictStyles valida valores + semántica `as` portable |
| 0050 | update-style tipado en el Display List (ABI v5) |
| 0051 | Plugin SDK: defineNativeModule + ModuleRuntime + ModuleRegistry |
| 0052 | Harness de benchmarks reproducibles (capa DOM-free) |
| 0053 | Fling target nativo (`ty`) y pool estructural de filas |
| 0054 | Lista nativa: `renderPolicy` sobre el nodo `list` (ABI v6) |
| 0055 | CESM: CrossEngineSharedMemory, núcleo mínimo para worklets |
| 0056 | Lista: dos ejes ortogonales — `renderPolicy` (superficie) vs `list.materialization` (propietario de ventana) — IR v9 |
| 0057 | Pool estructural: firma de compatibilidad por keys aplicadas + op `reset-node` — DL ABI v7 |
| 0058 | Scope provisional de montaje con commit/rollback (U10) |
| 0059 | Traza on-device U01 y productor único de scroll por nodo |
| 0060 | `list-update` como patch preciso por campo (U05) |
| 0061 | Elegibilidad de plantilla para la lista nativa (U06) |
| 0062 | Invalidación completa del adapter de lista nativa |
| 0063 | Una autoridad por fuente de eventos: coalescencia por identidad, envelope con nodo, detach real |
| 0064 | Punto único de admisión de commits: cota dura, fallo explícito y fusión de list-update |
| 0065 | Runtime de sesión: suspend real, epochs estampados, ready/failed y teardown ordenado (U11) |
| 0066 | Perfil de layout declarado, style-state por nodo, safe-area/IME universal y cache de medidas (U12) |
| 0067 | Sesión robusta: init idempotente, tokens de destroy, época con dueño y procedencia de build (U13) |
| 0068 | Metodología de benchmark: correctness antes que timing, réplicas alternadas y carril verificable (U14) |
| 0069 | Schema de wire cerrado y corpus común de codecs (U15) |
| 0070 | Modelo público de aplicación y composition root común (U16) |
| 0071 | ImageService extraído + TCK de plataforma on-device |
| 0072 | Par compilador+runtime Hermes declarado y verificado |
| 0073 | Corpus de semántica cross-engine y frontera del lowering ES5 |
| 0074 | Perfil i18n: formateo DOM-free con datos CLDR embebidos |
| 0075 | Back predictivo, restauración de NavState y layout adaptativo |
| 0076 | Contrato de módulos nativos, capa 1 (ABI v3) |
| 0077 | Manifiesto de plugin `elur.plugin.json` y `elur plugin sync` |
| 0078 | Extracción de i18n a `@elurjs/i18n` |
| 0079 | Host Objects por handles ligados al epoch de sesión |
| 0080 | Platform Views como primitiva de contrato |
| 0081 | Codegen del DSL cerrado de módulos (capa 4) |
| 0082 | Variante web de módulos nativos (`fallback.web`) |
| 0083 | Perfiles dev/release: engine declarado en el manifiesto |
| 0084 | Instrumentación base: métricas acotadas, exportables, sin log por frame |
| 0085 | Medición agrupada en main: collect → drain → re-dirty + respuestas ligadas |
| 0086 | Matriz de capacidades de props y eventos + modo estricto |
| 0087 | UIThreadRunner: segundo contexto QuickJS en el hilo de UI |
| 0088 | `__src`: provenance estático del src del worklet |
| 0089 | Composición de animaciones (`kind:"seq"`) y settle post-release de drag |
| 0090 | Linter estático de capturas de worklet (Capa 7) |
| 0091 | Router de `@elurjs/core` vs router universal: límite de capas |
| 0092 | `SharedRegionDecl` normalizado a type-strings del DSL |
| 0093 | `permission.request` como comando estándar del ABI |
| 0094 | Dispatch `worker`/`any` y `timeoutMs` en ModuleRegistry |
| 0095 | Carril TCK-módulos (`elur.tck` + `runModuleTck`) |
| 0096 | CESM `mode: "ring"`: deferral con semántica fijada |
| 0097 | Tooling de plugins diferido: `create`, `add`, debugger, codec binario |
| 0098 | `moduleAbi` declarado por el host en el handshake |
| 0099 | Resolución ambient de módulos (facades estilo RN) |
| 0100 | Auto-declaración de módulos por import (`declareModule`) |
| 0101 | Resolución por plataforma en build + `Platform` constante + `mountApp` |
| 0102 | Merge de permisos `plugin.json` → `AndroidManifest` en build |
| 0103 | Registrant de módulos generado + ownership híbrido del proyecto nativo |
| 0104 | Toolchain de release: signing, AAB, splits, keep-rules, 16 KB, motores AAR, `elur dev`, `plugin create/add` |
| 0105 | CESM `mode:"ring"`: ring buffer byte-orientado SPSC |
| 0106 | Observabilidad de módulos: traza, `elur debug`, codec binario, `dev --json` |
| 0107 | Perfil de layout L1 + oráculo Yoga host-side |
| 0108 | Semántica (a11y) como op dedicada del Display List |
| 0109 | Protocolo composition-safe de text input |
| 0110 | Yoga vendored 2.0.1 → 3.2.1 |
| 0111 | Hot reload con preservación de estado + linter de módulos completo |
| 0112 | Métricas nativas reales: conteo de nodos Yoga + heap JS |
| 0113 | CESM: proyección ampliada (CAS, wait/notify, bytes crudos, strings, structs) |
| 0114 | Dependencias androidx: adopción real, no decorativa |
| 0115 | Coil 3 como engine de fetch+decode remoto de imágenes |
| 0116 | Medida de texto off-UI con PrecomputedTextCompat |
| 0117 | Semántica v2: state estructurado, hint y foco |
| 0118 | Vocabulario Yoga 3.2.1: bordes lógicos, boxSizing, static, contents, baseline |
| 0119 | Codecs wire generados desde esquema canónico |
| 0120 | Pipeline de layout en unidades lógicas + PointScaleFactor |
| 0121 | Árboles Yoga por view-holder en ElurListView |
| 0122 | Delegado de layout por subárbol |
| 0123 | `canvas` con `renderPolicy:"custom"` sobre Skia raster |
| 0124 | Evaluación Taffy como motor de CSS Grid nativo |
| 0125 | Paridad visual Android: botones, padding de hojas y barras del sistema |
| 0126 | Documento web: metadata por página, `<head>` configurable y enlaces reales |
| 0127 | Perfil L1 en ambos motores, shorthand `flex` y herencia de estilos de texto |
| 0128 | Pantallas que llenan el shell, scroll sin receta y fragmentos transparentes |
| 0129 | `content-visibility` solo en filas de `list` y `canvas` Android en unidades lógicas |
| 0130 | `${() => expr}` en `ui```: expresiones reactivas y regiones dinámicas |
| 0131 | `stateStyle`: estados visuales declarativos (pressed/hovered/focused/selected/disabled) |
| 0132 | `createTheme`: modos nombrados, esquema del SO y persistencia |
| 0133 | Navegación: `app/` como fuente única de rutas, `href` que navega y tabs con chrome propio |
| 0134 | Servicios de plataforma ambient: `whenModule`, hidratación con negociación, timers, `clock()` y `persisted()` |
| 0135 | Registro de fuentes: `elur.app.json` → assets Android + `@font-face` web |
| 0136 | i18n: zonas nombradas con DST, locale reactivo y `createI18nSync` |
| 0137 | SSG universal: `buildUniversalStatic`, `generateStaticParams` y `elur build --target web --ssg` |
| 0138 | Plantillas de fila `ui``` con `row.*` para la lista nativa |
| 0139 | Paridad geométrica automatizada, inspector y avisos strict |
| 0140 | Medida de `lineHeight` unitless como caja CSS exacta en Android |
| 0141 | Build SSR autocontenido (`--ssr` en `elur build`/`dev --target web`) |
| 0142 | Esquema de color en SSR por cookie / `Sec-CH-Prefers-Color-Scheme` |
| 0143 | Paridad geométrica automatizada en CI |
| 0144 | Oráculo de layout certificado contra Chromium |
| 0145 | Regla de admisión del vocabulario de opcodes |
| 0146 | Presupuesto de divergencias semánticas web↔nativo |
| 0147 | `spans`: texto enriquecido inline en nodos `text` |
| 0148 | Restauración de scroll tras remount (muerte de proceso) |
| 0149 | Gestión de foco: memoria por entry, restore y foco de accesibilidad |
| 0150 | `sticky`: pin de hijos de scroll-view al borde superior |
| 0151 | Política de migración de snapshots: ventana restaurable y drop con log |
| 0152 | Vocabulario semántico v3: estados de formulario, rango y acciones a11y |
| 0153 | Puerta doc↔código: bloques `docgen` + `doc-data.json` |
| 0154 | Matriz de paridad multi-eje (visual-parity --matrix) |
| 0155 | Dirección ambiente RTL en el árbol Yoga nativo |
| 0156 | Bump QuickJS-ng vendored: v0.16.2 → 0.17.0@60984dc |
| 0157 | Bytecode `.qjsc` en el host Android (lane QuickJS) |
| 0158 | ABI de host explícita: `BRIDGE_ABI_VERSION`, contrato de hilos y plataforma declarada |
| 0159 | Entrada de puntero y teclado: vocabulario desktop (EVENT_CONTRACT 4) |
| 0160 | Port Linux: wire locale-invariante, alias de fuentes en host y semántica del `--trace` |
| 0161 | Paridad `--screens`: deeplink nativo y alineación estructural de ids |
| 0162 | fontScale en Linux: fuente del factor y watch en vivo |
| 0163 | overflow:hidden en Linux: ElurClip + aislamiento de kv en el runner |
| 0164 | Transiciones nav-* en Linux: tick-callback + overlay de saliente |
| 0165 | Transiciones nav declarativas |
| 0166 | IME composition en Linux: GtkIMContext observador en paralelo |
| 0167 | `spans` en Linux: PangoAttrList + hit-test de href |
| 0168 | `stateStyle` en Linux: pseudo-estados GTK en el provider del nodo |
| 0169 | `animate` en Linux: curvas por keyframe sobre tick + overlay zombie para exit |
| 0170 | ImageService en Linux: libsoup async + misma identidad de request |
| 0171 | update-semantics → AT-SPI en Linux (GTK4 a11y por instancia) |
| 0172 | Conformidad de host por terceros: ABI normativa como dato, carriles TCK que certifican al host y reporte de conformidad |
| 0173 | Licencias: Apache-2.0 para el código, CC-BY-4.0 + OWFa 1.0 para la especificación, política de marca y DCO |
| 0174 | Tabla estilo→Yoga compartida en `native/layout` |
| 0175 | Easings con nombre normativos (cubic-bezier CSS exacta) |
| 0176 | Harness de plataforma Linux (T6) + bug de locale decimal |
| 0177 | Gaps Linux alcanzables — `dir`, `as` (heading) y NavState persistente |
| 0178 | Linux entra en la matriz normativa + todas las tablas del documento se generan |
| 0179 | Eventos de gesto y teclado — longPress, pan, submit, shortcut (EVENT_CONTRACT 5) |
<!-- /docgen:adr-registry -->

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

<!-- docgen:style-keys -->
| Grupo | Claves | Ruta | Nota |
| --- | --- | --- | --- |
| Dimensiones | `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `boxSizing`, `direction` | Yoga / CSS | `boxSizing` border-box por defecto (W3C); `direction` resuelve bordes lógicos e invierte el flex (ADR-0118) |
| Flexbox | `flexDirection`, `flexWrap`, `alignItems`, `alignSelf`, `justifyContent`, `alignContent`, `flexGrow`, `flexShrink`, `flexBasis`, `gap`, `rowGap`, `columnGap`, `flex` | Yoga / CSS | `flex` es shorthand: el reconciler lo expande a longhands, nunca viaja al wire (ADR-0127) |
| Aspecto | `aspectRatio` | Yoga / CSS | con min/max respetuosos (ADR-0118) |
| Spacing | `padding`, `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`, `paddingInline`, `paddingInlineStart`, `paddingInlineEnd`, `paddingBlock`, `paddingBlockStart`, `paddingBlockEnd`, `margin`, `marginTop`, `marginRight`, `marginBottom`, `marginLeft`, `marginInline`, `marginInlineStart`, `marginInlineEnd`, `marginBlock`, `marginBlockStart`, `marginBlockEnd` | Yoga / CSS | físicos + lógicos `Inline*`/`Block*` resueltos por `direction` |
| Posición | `position`, `top`, `right`, `bottom`, `left`, `zIndex`, `inset`, `insetInlineStart`, `insetInlineEnd`, `insetBlockStart`, `insetBlockEnd`, `display`, `overflow` | Yoga + aplicador | `position:static` = en flujo sin offsets |
| Delegado de layout | `layout` | backend | delegado por subárbol (p.ej. `masonry`): fija dims auto y sustituye los rects de los hijos; parámetros por la prop `layoutParams` (ADR-0122) |
| Texto/color | `color`, `backgroundColor`, `fontSize`, `fontWeight`, `lineHeight`, `fontFamily`, `fontStyle`, `textTransform`, `textAlign`, `textDecoration`, `letterSpacing` | aplicador | `lineHeight` unitless = caja CSS exacta (ADR-0140) |
| Visual | `opacity`, `boxShadow`, `objectFit` | aplicador | · |
| Bordes | `borderRadius`, `borderWidth`, `borderColor`, `borderStyle`, `borderTopWidth`, `borderRightWidth`, `borderBottomWidth`, `borderLeftWidth`, `borderInlineStartWidth`, `borderInlineEndWidth`, `borderBlockStartWidth`, `borderBlockEndWidth` | Yoga + aplicador | Yoga reserva el ancho por lado; Android dibuja con `ElurBoxDrawable` (ADR-0131) |
| Transforms | `translateX`, `translateY`, `scaleX`, `scaleY`, `rotate` | compositor | post-layout, no pasan por Yoga; `translateX/Y` en unidades lógicas, `rotate` en grados. R6.1: un valor animado por worklet no debe escribirse también por update-style (último escritor gana; no detectado aún) |
<!-- /docgen:style-keys -->

`CanvasCmd` (vocabulario de dibujo del elemento `canvas`): §6.4.

## E. Especificación del Display List (DL_ABI_VERSION 11)

### E.1 Wire format binario

```text
frame_header:  u8 'E' | u8 'L' | u8 abiVersion | u8 flags | i32 frame | i32 opCount
op:            u8 opcode + payload
str16:         u16 byteLen + UTF-8 bytes
props entry:   str16 key + u8 tag + payload tipado
attach-event:  + u8 class                                     (ADR-0034)
nav ops:       depth autoritativo + navV + stack ids base→top (ADR-0032)
semantics:     str16 key | u8 tag | payload — clave null retira (ADR-0108)
layout op:     x/y/w/h en unidades lógicas — el host convierte; PSF redondea en Yoga (ADR-0120)
transition:    u8 kind; custom añade str32 JSON del spec
               resuelto {kind,name,duration?,def?} (ADR-0165 — bump 10→11)
```

Códigos enumerados — la tabla se genera de las mismas constantes que escribe el encoder (`src/transport/format.ts`; la fuente de E.1 tras la errata de v5.8, ADR-0178):

<!-- docgen:wire-enums -->
| Campo | Código | Valor | Fuente |
| --- | --- | --- | --- |
| `transition` (u8 kind) | 0 | `system` | `TransitionCode` — ADR-0165 |
| `transition` (u8 kind) | 1 | `none` | `TransitionCode` — ADR-0165 |
| `transition` (u8 kind) | 2 | `custom` | `TransitionCode` — ADR-0165 |
| `attach-event` (u8 class) | 0 | `discrete` | `EVENT_CLASS_CODE` — ADR-0034 |
| `attach-event` (u8 class) | 1 | `continuous` | `EVENT_CLASS_CODE` — ADR-0034 |
| entrada tipada (u8 tag) | 0 | `f64` | `ENTRY_TAG` — ADR-0050/0108 |
| entrada tipada (u8 tag) | 1 | `str16` | `ENTRY_TAG` — ADR-0050/0108 |
| entrada tipada (u8 tag) | 2 | `null` | `ENTRY_TAG` — ADR-0050/0108 |
| entrada tipada (u8 tag) | 3 | `bool` | `ENTRY_TAG` — ADR-0050/0108 |
<!-- /docgen:wire-enums -->

- El decoder rechaza `abiVersion` mismatch (fail-loud).
- IDs del wire: **numéricos** — el bridge mantiene `idMap` string→number (decisión A.6 de v4.1, vigente).
- JSON sigue disponible en modo debug/tooling; nunca en runtime.

### E.2 Catálogo de ops

Generado de `WIRE_OPS` (`src/transport/wireSchema.ts`, la tabla canónica que compila los encoders y el decoder): payload de cada op tras su `u8 opcode`, en el orden del wire. `str16`/`str32` = longitud u16/i32 + bytes UTF-8; `entries` = i32 count + (str16 key · u8 tag · payload) — los tags en la tabla E.1; `json` = str32 con JSON. La op 17 es interna del host (§7.1).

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

```text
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
