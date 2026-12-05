# Pendientes — checklist de auditoría documental y deuda

> **Nota 2026-12-05 (`0.4.0` — ADR-0239):** reemplazado Meta Yoga por
> **Taffy 0.14** detrás de la C-ABI agnóstica `native/layout/elur_layout.h`
> en todos los hosts nativos (Linux GTK4, Android JNI QuickJS+Hermes,
> Windows WinUI 3), con soporte nativo **CSS Grid Level 1/2** extremo a
> extremo (IR, catálogo, `sdui_schema`, Web, SSR, SDUI, `eject`/`promote`
> y hosts) y oráculo **`layout_oracle.wasm`** (~422 KB sin WASI, 0.00 px
> paridad CLI↔WASM, 38/38 corpus + 31/31 diferencial Yoga↔Taffy + 7/7
> CSS Grid certificados en Chromium con 0 divergencias). `native/yoga/`
> queda solo en el repo como fallback temporal excluido de paquetes npm.
>
> **Nota 2026-12-04 (`0.3.0` / `0.3.4`):** cerrados los 4 bloques del
> estándar SDUI/A2UI v2 AI-Native (ADR-0227..0238): criptografía v2
> (RFC 8785 JCS, domain separation, context binding, UCAN/Keyset,
> `SignedEpochReset`, PoP/WYSIWYS, HPKE RFC 9180, PQC híbrido
> `ed25519+ml-dsa-65`, Merkle batch), separación Control/Data Plane
> (RFC 9421 / Bearer / JWT), SDKs multi-lenguaje (`@elurjs/sdui-server`
> con stores SQLite/PG/Redis/File + AWS/GCP/Vault KMS + MCP Streamable
> HTTP + AG-UI/A2A y `server-sdks/go` certificado), Server TCK
> (`elur sdui tck-server`), `yoga_oracle.wasm` con paridad 0.0 px,
> cierre de todos los diferidos A2UI v1.0 (`@index`, `Slider.step` en
> los 4 aplicadores, `ValidationResult.{code,severity}`,
> `allowedParents`/`allowedChildren`, `CatalogRegistry` firmado, RPC
> `/rpc/agent`), `<surface-slot>`, `realtime` SSE + `crypto` v1.1 en
> hosts nativos (Android, Linux y Windows), `elur sdui eject`/`promote`,
> OTel y especificación independiente en `spec/elur-sdui-spec/`.
> Además, **Windows nativo (WinUI 3)** quedó implementado (ADR-0220) y
> distribuido con binario precompilado en `@elurjs/windows-x64`.
>
> **Nota 2026-11-13:** este checklist es un snapshot de 2026-10-01/17.
> El estado vigente está en `docs/ESTADO.md`; la auditoría SOTA y el
> progreso P0 están en `docs/AUDITORIA-STATE-OF-THE-ART-2026-11.md`.
> Cerrados el 2026-11-13: `gen-bundle` subpaths, matriz honesta
> (ADR-0196), A2UI Image/label/variantes, CSPRNG host-backed
> (ADR-0198), `elur.app.json` en los 25 ejemplos, entorno reactivo
> (ADR-0197), arnés de tests DOM-free (ADR-0199), overlays/back/inert/
> foco (ADR-0200), paridad nativa fase 1 de texto/input (ADR-0201),
> `NodeRef.measureInWindow` web (ADR-0202), primitivas headless fase
> 1+2 (ADR-0203/0205), `load`/`error`/`fallbackSrc` de imagen
> (ADR-0204), catálogo A2UI Tabs/Modal/ChoicePicker/Icon (ADR-0206),
> superficie A2UI viva (ADR-0207), `checks` de validación (ADR-0208),
> `loadData` nativo por defecto (ADR-0209), primitivas de navegación
> (ADR-0210), formato A2UI (ADR-0211) y los gates doc↔código. Red/
> offline fuera del core (ADR-0212), dev-fast/auto-routes (ADR-0213) y
> servidor web con reload (ADR-0214). Paridad 114/114 y unit 1.268.

Resultado de la lectura completa del corpus (planes, propuestas, ADRs
0013–0110, ESTADO, deuda, benchmarks, READMEs) cruzado contra el código.
Fecha de la auditoría: 2026-10-01.

Marcar `[x]` al cerrar cada ítem. Cuando un ítem se resuelva, actualizar
también el documento afectado en el mismo commit.

## 0. Pendientes abiertos — vista por bloqueo

### Bloqueado por hardware/acceso

- [ ] **Spike iOS** — plan fase 0 acordado (2026-10-07): QuickJS-ng
  vendoreado, ObjC++ thin bridge, UIKit. Ejecutable sin Mac hasta
  T1–T5 vía runner `macos-*` de CI (los minutos macOS facturan ×10).
  Detalle: §5, item «Spike iOS».
- [x] **Windows nativo** — implementado (ADR-0220, WinUI 3 + QuickJS-ng
  + `realtime` SSE + `crypto` v1.1 + `Slider.step`) y publicado con
  binario precompilado en `@elurjs/windows-x64` (`0.3.x`, compilado en
  CI `windows-latest` con MSBuild/WinUI 3). Detalle histórico: §5.

### Pendiente por decisión/esfuerzo (viabilidad real)

- [ ] **`semantics.actions` en Linux** — el único gap con spike
  viable: `AtspiObject`/`GtkAccessible` custom por nodo implementando
  la interfaz Action de AT-SPI. Esfuerzo sustancial; hoy certificado
  como `no` + TCK-GAP. Detalle: §5, item «Spike semantics.actions».
- [~] **Skia renderer completo** — `canvas custom` ya pinta por
  libelur-skia.so (verificado píxel-equivalente on-device); abierto el
  renderer del árbol entero (hit testing, foco, IME, a11y, shaping,
  GPU). Detalle: §5.
- [ ] **macOS / ChromeOS desktop** — declarados pendientes en
  ADR-0180 (tras Windows).
- [x] **Endurecimiento SDUI post-0185** — los seis frentes de la
  revisión (2026-10-15) quedaron implementados bajo ADR-0188: egreso por
  salto, `lastSeq` durable, grant `worklets` + AST aritmético, oráculo
  doble del form-check, lockdown de intrínsecos, cuota CPU en Linux.
  Detalle: §13 + propuesta interna «sdui-seguridad-hardening».
- [x] **Tensión SDUI ↔ rechazo estricto** (§7.5) — resuelta por la
  política implementada (ADR-0182): el cliente conserva rechazo
  estricto fail-closed; la compatibilidad se negocia en el gateway
  por `SduiProfile` (live/static/downlevel/4xx). Detalle: §11.

### Bloqueado por el autor (gobernanza, no técnico)

- [x] **Repositorio público** — resuelto. La fuente del documento
  (`v6-src/`) sigue interna por decisión (ADR-0178). Detalle: §12.
- [ ] **Firma OWFa + proceso RFC + registro de reportes `run-tck`**
  de terceros. Detalle: §12. *(npm resuelto 2026-11:
  `@elurjs/universal` público en registry.npmjs.org — el scaffold
  `elur create` funciona desde el tarball.)*
- [ ] **Un tercero real** implementando un **host** desde el documento —
  el estándar de conformidad está listo (TCK gate de versiones +
  reporte JSON), falta el host de terceros. Detalle: §12. *(El carril
  consumidor sí quedó falsado: PetRutine, primera app de terceros desde
  npm en web+Android+Windows — 2026-11-20.)*

## 1. Contradicciones documentales a corregir

**Detectadas 2026-10-06** (construcción de `examples/mareas` —
propuesta interna «dx-y-paridad» §7):

- [x] Documento maestro v5.0 §13.1 y `IMPLEMENTACION-NATIVA-v5.md` D03:
  declaran SSG implementado — no existe para páginas `ui` (solo el
  `build()` de kit para `html```). Corregir al cerrar §8 (SSG) o
  rebajar a "pendiente". → SSG universal implementado (ADR-0137,
  `generateStaticParams` + `staticSite`); el documento maestro refleja
  la realidad en v5.1.
- [x] Documento maestro v5.0 §13.3: streaming SSR como "futuro" — ya
  existe (`loading.ts` + boundary en `adapters/kit-ssr.ts`). →
  documentado como implementado en v5.1 (ADR-0137).
- [x] ADR-0107: `flex` en el vocabulario L1 certificado — ausente de
  `StyleKey` (strict lo elimina). → resuelto por ADR-0127: el reconciler
  expande el shorthand `flex` a grow/shrink/basis antes del style —
  `StyleKey` conserva las claves atómicas.
- [x] ADR-0107 presenta la divergencia L1/CSS como propiedad del motor;
  el backend web no aplica L1 (ver §8 fase A). → resuelto por ADR-0127:
  el backend web aplica `ELUR_BASE_CSS` + el perfil L1 completo; las
  divergencias Yoga↔CSS restantes están certificadas en
  `web-divergences.json` (ADR-0144).

**Resueltas 2026-10-01** — todos los documentos sincronizados:

- [x] propuesta interna «modulos-nativos» §16.1 (~línea 839): dice que
  `mode:"ring"` está "declarado y diferido formalmente (ADR-0096)" —
  implementado por ADR-0105 (NATIVE_ABI 6). §16.2 dice que CESM "no es <!-- docgen:skip -->
  para payloads/binarios grandes" — el codec binario (ADR-0106) viaja
  por ring CESM.
- [x] propuesta interna «modulos-nativos» §14.2 (~línea 778):
  "`create`/`add`/debugger quedan diferidos formalmente (ADR-0097)" y
  "el codec binario opcional sigue diferido" — superado por ADR-0104
  (`create`/`add`) y ADR-0106 (debugger + codec).
- [x] propuesta interna «toolchain-y-distribucion» §10 (~línea 261):
  "`elur dev` (pendiente ADR-0097)" — implementado en ADR-0104.
- [x] propuesta interna «toolchain-y-distribucion» T-8 (~línea 296):
  "logs estructurados diferidos" — implementados en ADR-0106
  (`elur dev --json` NDJSON).
- [x] propuesta interna «toolchain-y-distribucion» §11 (~líneas
  276–277): tabla stale — Display List ABI 8 → 9; Módulos nativos 5 → 6.
- [x] `docs/adr/0102` (~línea 34): cabecera "implementado" pero el
  cuerpo dice "Pendiente de implementación en `cli/elur.mjs`" —
  `gen-host-integration.mjs` ya mergea permisos (llamado desde
  `elur.mjs`). Actualizar consecuencias del ADR.
- [x] `planes/REVISION-ARQUITECTURA-Y-DEFINICIONES-PENDIENTES.md`:
  §9 (~línea 885) declara D01–D16 "adoptadas como decisiones
  normativas" pero §13 (~línea 1137) conserva los checkboxes `[ ]` sin
  marcar y §14.4 (~líneas 1342, 1474) sigue diciendo "propuestas, no
  aprobadas" / "sin aprobación de D01–D16". Sincronizar el checklist y
  los textos de §14.
- [x] `planes/DECISIONES-DE-STACK.md` tabla resumen (línea 15): "Yoga
  2.0.1 sin cambios → actualizar a 3.2.x" — el §1 ya marca implementado
  (ADR-0110); actualizar la fila y separar lo que sigue pendiente
  (mini-flex, PointScaleFactor).
- [x] `native/cesm/README.md`: sección "Diferido explícitamente" lista
  `ring` (implementado ADR-0105); dice `NATIVE_ABI_VERSION` 2 (hoy 6);
  "runner de worklets consumidor" diferido (UIThreadRunner consume CESM,
  ADR-0087).
- [x] `native/cesm/tests/README.md`: "15 tests" → 24; la tabla describe
  "ring no implementado" (ya implementado); "canal CESM sin consumidor
  de producción" (el worklet UI lo consume); "paridad 34/34" → 66/66.
- [x] `framework/README.md`: obsoleto completo — "scaffold inicial",
  lista `src/engine/` (no existe), no lista `adapters/`/`animations/`/
  `app/`/`ssr/` (`animations/` dice "vacío por diseño" y contiene el
  sistema de worklets), "hermesc HBC 96" → 99, "ADR-0002 … ADR-0013" →
  0013–0110, y no documenta `dev`/`doctor`/`create`/`plugin`/`engines`/
  `debug`/`mountApp`/paquetes.
- [x] propuesta interna «i18n-libreria-separada»: dice "la app lo registra
  explícitamente en su composition root" — superado por
  `ElurModuleRegistrar.kt` generado (ADR-0103).
- [x] `planes/PLAN-DE-TRABAJO.md`: ~línea 361 "captura validada en build
  pendiente" (implementado ADR-0090); ~línea 383 "pendiente verificación
  en dispositivo" del swipe-back (verificado 2026-09-29); ~línea 393
  "destino del router legacy (decisión pendiente)" (ADR-0091).

## 2. Evidencia on-device pendiente del batch 2026-10-01

El TCK de plataforma (`docs/benchmarks/tck-platform-2026-09-25/`) es anterior
a DL_ABI 9 / ring / codec / composition. Correr on-device y archivar el <!-- docgen:skip -->
reporte nuevo:

- [x] Ring CESM vía JNI en device (hoy: 24 tests host x86 + qjs) —
  verificado 2026-10-04 en físico (Xiaomi charoite API 36):
  `TCK-END passed=16` incluye "codec binario: echo viajó por {$bin}
  marker" — los args viajan por el ring `tck.bin` (CesmIo →
  `cesmRing*ByName` JNI → Ring.h).
- [x] `update-semantics` ABI 9 end-to-end — verificado 2026-10-04 en
  físico: TCK sesión `passed=28` (T4: abi vigente, opcode 24 en
  stream, v2 materializa on-device) + `ElurSemanticsTest` (probe
  `examples/a11ysem`): label→contentDescription, role→extra
  `AccessibilityNodeInfo.roleDescription`, live→accessibilityLiveRegion,
  checked/selected/disabled/hint/accessible=false materializados en el
  nodeInfo real.
- [x] Protocolo `composition` con IME real en device — verificado
  2026-10-04 en físico: `ElurImeTest` (probe `examples/imecomp`)
  conduce un InputConnection real — `setComposingText` abre tramo
  SPAN_COMPOSING → el eco `value` programático se DIFIERE (el tramo
  provisional no se pisa), las fases start/update/end llegan al JS y
  `commitText` aplica el valor diferido.
- [x] Codec binario `elur.binary-codec` en device → verificado
  2026-10-02: `tckModuleDef` declara `binaryCodec` (región `tck.bin`);
  `TCK-END passed=16` on-device incluye el check "$bin marker" — args y
  replies reales por rings CESM. `CesmIo` wired en ElurRenderer; bug fix:
  `codecInvoke().cancel()` temprano ya no se pierde (gate `early`).

## 3. Gaps de tooling/contrato verificados en código

**Abiertos — A2UI v1.0 (ADR-0222, 2026-11-24):**

- [ ] **`@index` sin scope de índice de fila** — la directiva v1.0 se
  rechaza con `sdui.a2ui.directive`/`sdui.a2ui.index` porque el
  contrato `list{items,fields,renderItem}` no expone el índice en el
  scope de fila. Cerrarlo = contrato nuevo del dialecto en
  `src/sdui/lower.ts` (campo reservado tipo `$index` en el scope de
  `renderItem`), ADR + parity; **no** toca los cuatro aplicadores (la
  expansión es lowering-side).
- [ ] **`Slider.steps` sin prop `step`** — v1.0 la trae; el dialecto
  `slider` solo tiene `min`/`max`/`value` → diagnóstico
  `sdui.a2ui.component` + continuo. Cerrarlo = prop `step` en el
  vocabulario + los cuatro aplicadores (`<input step>` web,
  `SeekBar.incrementProgressBy` Android, `GtkAdjustment` step Linux,
  `Slider.StepFrequency` MUXC Windows) + catálogo IR + TCK.
- [ ] **`ValidationResult.{code,severity}`** de checks v1.0 no se
  propagan — hoy `valid`+`message` llegan al `invalid` semántico;
  `severity` (error/warning/info) debería teñir el mensaje y `code`
  exponerse al host. Requiere extender el contrato semántico del
  mensaje de checks.
- [ ] **`allowedParents`/`allowedChildren` sin enforcement** — el
  catálogo básico no los declara; cuando un catálogo externo los traiga
  hay que validarlos en `nodeFor` (rechazo `sdui.a2ui.composition`).
- [ ] **Catálogos no-básicos sin registry** — `@catalogId`/
  `createSurface.catalogId` solo aceptan los dos básicos conocidos;
  un catálogo externo exige fetch + validación del schema (hoy cae a
  fallback declarativo con `sdui.a2ui.catalog`, que es lo honesto pero
  no renderiza el componente).
- [ ] **RPC outbound sin wiring al gateway** — `takeOutbound()`/
  `onOutbound` existen a nivel renderer; `mountA2uiSurface` aún no
  plombea la cola al canal `sdui_actions` para que
  `callAgentFunction`/`rendererFunctionResponse` cierren el ciclo
  contra un agente real por MCP/gateway.

**Resueltos 2026-10-02 (ADR-0111):**

- [x] `elur plugin sync` no verifica registro (P8 de §17.2): la spec dice
  "verifica `elur.plugin.json` ↔ clases registradas" pero la
  implementación solo validaba shape del manifest y regenera del def —
  no cruzaba contra `ElurModuleRegistrar` ni contra las clases Kotlin del
  paquete. → `sync` ahora exige que `bindings.<p>.class` tenga fichero
  que la declare (`<Simple>.kt`/`.swift` bajo `<p>/`), defs exportadas
  sin manifest y `declareModule` sin manifest son error.
- [x] Linter de módulos incompleto (§14.2 de `modulos-nativos.md`):
  `plugin check` validaba forma; faltaba el linter completo (nombres de
  módulo, capabilities duplicadas, eventos sin clase, props no válidas,
  target no soportado, módulos declarados-no-registrados). →
  `lintModuleName` + `lintNativeModuleDef` (defineNativeModule completo)
  corren en `check` y `sync`.
- [x] Hot reload con preservación de estado (propuesta v5): `elur dev`
  hacía watch→rebuild→push de assets pero no preservaba estado entre
  rebuilds — y el mismo `appAsset` ni siquiera relanzaba. → `devSeq`
  por rebuild + snapshot sembrado vía holder de proceso (Android) /
  sessionStorage (web, módulo `state` + restore gate en mountWebApp).
  Verificado on-device: `getRestore has=true` tras relaunch.

## 4. Diferidos con consumidor pendiente (decisión tomada, no deuda)

- [x] CESM: `waitForSignal`/`notify`/CAS expuestos, proyección
  `ArrayBuffer` cruda, strings/struct complejos. → implementado
  (ADR-0113, NATIVE_ABI 7): `cas` por bits f64, `waitVersion`/`notify`
  por condition_variable, `buffer()` ArrayBuffer zero-copy,
  `writeBytes`/`readBytes`, `writeString`/`readString` `[u32][utf8]`,
  `writeStruct`/`readStruct` con layout declarativo, `ringWait` en ring.
  35/35 tests host + qjs-side; manifests regenerados.
- [x] Codec binario: consumidor real = `elur.tck` on-device +
  harness `tests/parity/binary-codec.js` (host simulado, ambos engines).
  Medición: bin=102B vs json=81B en payload pequeño — el codec evita el
  doble serialize/parse, no encoge el wire. Backpressure → fallback JSON
  ejercitado en parity.
- [x] `getYogaCount` métrica nativa real — comentario en
  `ElurRenderer.kt` (~línea 924) documenta el data race; implementación
  honesta requiere post generation-guarded al JsThread. → implementado
  (ADR-0112): `nativeYogaNodeCount` JNI en ambos bridges lee
  `g_nodes.size()` en el JsThread vía `postStamped` + generation guard;
  aterriza en `ElurMetrics.yogaNodeCount` por callback main. Muestreo en
  commit #1 y cada `REPORT_EVERY`. Verificado on-device: `"nodes":15`.
- [x] Heap JS en métricas — sin API de engine (ausencia aceptada). →
  implementado (ADR-0112): QuickJS `JS_ComputeMemoryUsage`
  (`memory_used_size`) y Hermes `instrumentation().getHeapInfo(false)`
  (`hermes_allocatedBytes`/`hermes_heapSize`), misma disciplina
  JsThread-confined; `ElurMetrics.jsHeapBytes` → `mem.jsBytes` del dump.
  Verificado on-device: `"jsBytes":2136310` (~2.1 MB, QuickJS).

## 5. Workstreams abiertos de stack

- [x] Mini-flex de `ElurListView` → Yoga por view-holder (ADR-0121):
  un árbol por holder compartiendo `g_config` (lógico + PSF);
  `YogaRowScope` posiciona por rects, hojas con `measureLeaf` enrutado
  a `ElurRowYoga.measureRowNode` (contexto marcado, thread UI),
  binds de layout parchean el nodo (`null` → reset). Dirección por
  tipo (`"row"`/`"column"`) igual que el árbol principal — bug
  encontrado y corregido en verificación. On-device (Pixel_7, 2026-10-03):
  geometría exacta (gap/align/flexGrow/medida intrínseca), recycling,
  toggle switch, Coil, 56 fps 600 items. TCK 28/28 ambos engines.
- [x] `PointScaleFactor` — pipeline migrado a unidades lógicas
  (ADR-0120, `DL_ABI_VERSION` 9→10): viewport ÷density, estilos sin
  escalar, `YGConfigSetPointScaleFactor(ρ)` redondea bordes absolutos
  al grid de px, op `layout` viaja lógico y `applyLayout` convierte.
  Verificado on-device (API 35, ρ=2.625): cada coord emitida es
  múltiplo exacto de 1/ρ (ej. x=329.5238 → 865px).
- [x] Features Yoga 3.2.1 en el wrapper (ADR-0118): `alignContent`,
  `aspectRatio` (unitless — sin ×density), `boxSizing`, `direction`,
  edges lógicos Inline/Block en padding/margin/inset/border,
  `position:static`, `display:contents` (Android: bounds=bbox de hijas,
  View transparente — aproximación documentada), baseline callback
  (`baselineLeaf` → `baselineNode` StaticLayout off-UI) y
  `border*Width` por edge (reserva Yoga; stroke visual uniforme).
  Vocabulario en `StyleKey`/ENUMS/dims/`STRICT_FLEXBOX_KEYS`; web lo
  recibe vía camelCase→CSS. Corpus yoga-3-2-features.json 7 casos +
  aspect-ratio — 28/28 oráculo. On-device (emulator-5554, 2026-10-02):
  RTL+logical padding, contents con hijas dibujadas (121×431), static
  vs relative, baselineNode→67.0, aspectRatio 105×53 y 26×53.
- [x] Layout fuera de L1 — certificación honesta (2026-10-03):
  - **grid**: `GridDelegate` built-in sobre el mecanismo ADR-0122
    (`columns`/`gap` en `layoutParams`; fila al máximo de sus hijos).
    JVM test + on-device emulator-5554: 3 cols × 321px + gap 16px,
    fila 1 en y=173 (=max60dp+gap), tail bajo el box. Prueba que el
    mecanismo de delegados generaliza, no solo masonry.
  - **aspectRatio×min/max**: corpus flex-advanced 31/31 — regla Yoga
    3.2.1 verificada: el main axis explícito es base; el cross deriva
    por ratio y luego se clampea por dim SIN back-propagación al main
    (w=100 h=30 ratio2 minW=70 → h=30, w=70).
  - **sticky**: implementado (ADR-0150) — prop `update-props`, ajuste
    visual post-layout (web `position:sticky`; Android `translationY`
    por tick de scroll en ElurScrollView). El canal scroll→layout
    nunca hizo falta: sticky no mueve siblings.
  - **inline**: excluido del modelo de cajas — requiere motor de
    texto con line-breaking (Skia/Paragraph o TextLayout), no es
    extensión de Yoga.
- [x] a11y (ADR-0117, SEMANTICS_VERSION 2) <!-- docgen:skip -->: `checked`/`selected`/
  `disabled`/`hint`/`focused`/`focusable` viajan por update-semantics y
  materializan widget+nodeInfo; foco tolerante al orden de ops. 14/14
  tests jsdom; TCK on-device 28/28 con trazas de materialización.
- [~] Skia renderer propio (ADR-0123) — **canvas `custom` existe**:
  `renderPolicy:"custom"` en `canvas` pinta por libelur-skia.so raster
  (flat-pool JNI, draw-list ADR-0020 completo, cap `skia` por presencia,
  degradación a views con warn). Verificado on-device: output
  píxel-equivalente al backend views. **Abierto**: renderer del árbol
  completo (hit testing, foco, IME, a11y, texto shaping, GPU) — gate de
  ~10 condiciones (§19.3 v6.1) sin el cual `custom` no puede ser
  default. **Análisis completo de integración**:
  propuesta interna «skia-renderer-arbol» (arquitectura
  `native/skia-tree` C++ compartido sobre el mismo DL ABI, subsistemas
  uno a uno, mapeo contra el gate, fases 0–4 con criterios medibles).
  **Fases 0-1 implementadas en Linux (ADR-0193)**: `SkiaTree` +
  `SkiaApplicator` + `GtkDrawingArea` raster, `--renderer skia`/
  `ELUR_RENDERER` con cap por presencia de `skia-libs/libskia.a`
  (warn+fallback a views — el default Platform Views intacto),
  `--shot` compartido. Fase 1: scroll gestual host-side (drag+fling+
  rueda con clamp al extent), longPress/pan por hit-test con umbral
  del SO, `switch`/`slider` pintados e interactivos, `image` local
  vía loaders GTK4, `scrollTop`/`scrollLeft` programáticos.
  TCK 42/42 bajo skia; Mareas pinta pixel-parity visual salvo wrap
  de titular por ausencia de SkShaper (fase 3). Siguiente: fases 2–4
  (AT-SPI virtual por la vía del muxer GAction, foco+IME, SkShaper,
  GPU) y carril Android para la medida del gate.
- [x] PoC Taffy (ADR-0124) — evaluación externa completada (taffy
  0.14.0, harness Rust en tests/layout/taffy-poc): paridad con
  GridDelegate verificada; gap real = fr units, spans, tracks mixtos,
  auto-placement (~188µs/1000 celdas). Adopción diferida — encaje como
  delegado built-in tras `layout:"grid"` si un consumidor exige CSS Grid
  completo; Yoga sigue siendo el motor del árbol principal.
- [x] Delegado de layout por subárbol (ADR-0122): `layout` StyleKey
  marca el nodo (canal update-style — el árbol es JsThread-confined);
  Yoga 3.2.1 prohíbe measure func con hijos, así que el delegado corre
  post-pasada: `customMeasure` fija dims auto (SetWidth/Height+recalc)
  y `customLayout` sustituye rects de hijos vía `g_customRects`.
  `layoutParams` prop portable (web la ignora). `masonry` de referencia
  (greedy por columna) verificado on-device — greedy item a item, box
  auto=columna más alta, tail bajo el box; 3/3 tests JVM + 14/14
  paridad + 28/28 test-ir.
- [x] `PrecomputedText` fuera del hilo UI (ADR-0116): las hojas
  TextView/Button se miden en el hilo JS con PrecomputedTextCompat +
  StaticLayout; EditText/imagen/controles quedan en el latch. On-device:
  34/39 medidas off-UI, 0 timeouts (feedstress, emulator-5554).
- [x] Coil 3 para imágenes (ADR-0115): adopción por delegación — Coil
  provee `fetchRemoteDecoded` (disk cache + okhttp + downsampling al
  bucket destino); `ElurImageService` conserva identidad de request,
  waiters, budgets y purga (16/16 tests JVM). data:/assets quedan en el
  path propio. Verificado on-device con feedstress (thumbnails reales).
- [x] Codecs wire generados desde esquema (ADR-0119):
  `src/transport/wireSchema.ts` es la tabla canónica op→campos; el
  encoder TS la interpreta en runtime (`writeField`), y
  `cli/gen-wire-codec.mjs` compila `dlOps.inc` (emit compartido por los
  encoders qjs/jsi sobre adaptadores `Obj`) + `DlOpsDecode.kt`
  (`readOp` del decoder, readers en `DlReader`). Verificado byte-exact:
  corpus vitest 4/4 + DlDecoderTest JVM + `ENC-PARITY PASS` 1006B/30ops
  en QuickJS y Hermes on-device.
- [x] Deps androidx (ADR-0114): `core` declarado explícito (ya se usaba
  transitivo), `activity` migra el back a `ComponentActivity` +
  `OnBackPressedCallback` unificado (elimina el dual-path <33/33+/34+),
  `window` da viewport eager vía `WindowMetricsCalculator`, `tracing`
  instrumenta los loops de apply para Perfetto, `profileinstaller`
  reporta el estado del baseline profile en dev. Verificado on-device
  API 35: `TCK-END passed=16`, back en raíz cierra.
- [x] Tooling de tests: fast-check (property tests del wire —
  arbitrarios derivados de `wireSchema`, decoder espejo, P1-P4;
  detectó overflow silencioso en `str16`/navState → fail-fast en los
  3 encoders), axe-core (vitest+jsdom sobre el backend web: pantalla
  a11y completa 0 violaciones, pantalla rota detecta `image-alt`),
  androidx.test on-device (`connectedDebugAndroidTest` 4/4 tanto en
  emulador como en físico — Xiaomi charoite API 36: UIAutomator
  cold-launch + ATF vía `AccessibilityChecks` sobre la jerarquía
  real), Macrobenchmark (módulo `:benchmark`, `profileable` en
  manifest; métricas `StartupTimingMetric` en `Assume` skip donde el
  entorno no emite los slices requeridos — TCG sin UI/RT, MIUI sin
  `launching` de system_server; los traces son válidos:
  `android_startups` extrae cold 991/966/955ms y warm 402/350/274ms
  en físico; fallback `am start -W`: 762/766/767ms físico,
  465/436/443ms emulador).
- [x] Destino del router legacy de `@elurjs/core` — resuelto por
  ADR-0091: el router de core pertenece a otra superficie (SPA web),
  nada en universal lo importa; no aplica retirada dentro de este repo.

## 6. Excluidos por scope (no deuda — documentado)

- iOS completo (ADR-0010, requiere Mac; spec lista en
  `toolchain-y-distribucion.md` §9/T-7).
- Desktop nativo — Linux (GTK4) y Windows (WinUI 3, ADR-0220)
  implementados; macOS y ChromeOS pendientes (ADR-0180 — Tauri
  descartado).
- ~~Publicación npm pública de `@elurjs/*`~~ — resuelto 2026-11
  (`@elurjs/universal` público, `elur create` verificado desde el
  tarball).
- SPM/xcframework (depende de iOS).
- Firma real de release (plumbing implementado, keystore del publisher).
- Maven Central/Sonatype real (repo remoto por env ya soportado).
- Infra externa: device farm, CI multi-host, OTA+SBOM, app de producto
  real fuera del repo, gobernanza RFC.
- SDUI y 120 Hz — fuera de scope explícito.

## 7. Organización documental menor

**Resueltas 2026-10-01:**

- [x] `docs/bench/` y `docs/benchmarks/` coexisten con propósitos
  solapados — unificar o documentar el criterio. → `docs/bench/`
  eliminado; el TCK platform report vive ahora en
  `docs/benchmarks/tck-platform-2026-09-25/` (referencia actualizada en
  ADR-0071).
- [x] Índice de ADRs lista ADR-0002…0012 sin archivos (los textos
  formales "se redactan en Phase 1" nunca se escribieron) — crear stubs
  con la decisión o anotar que el registro formal empieza en 0013. →
  nota añadida en `docs/adr/README.md` aclarando que el registro formal
  con archivo comienza en ADR-0013.

## 8. DX y paridad web/Android — lecciones de Mareas (2026-10-06)

Análisis completo, alternativas y encaje con la arquitectura en
propuesta interna «dx-y-paridad». Cada ítem aceptado se abre con su ADR
antes de implementar. Criterio de cierre de cada fase: reescribir
`examples/mareas` sin el parche correspondiente y pasar el runner
geométrico web↔Android.

**Ya corregido**: paridad visual Android (ADR-0125) y documento web —
metadata, `<head>`, enlaces (ADR-0126).

**Fase A — base de paridad** *(implementada 2026-10-06)*

- [x] §3.1 Backend web aplica el perfil L1 + shorthand `flex` expandido
  en el reconciler — **ADR-0127** (`ELUR_BASE_CSS` con
  `min-width/height:0`, `box-sizing`, `border:0 solid`). Corpus del
  oráculo certificado en Chromium real — **ADR-0144**
  (`cli/layout-oracle-web.mjs` + manifiesto `web-divergences.json`).
- [x] §3.2 Hoja base del documento web — **ADR-0127**: `ELUR_BASE_CSS`
  inyectada por SSR, SPA e hidratación (reset UA, `hN` solo semántica,
  placeholder, foco, `color-scheme`).
- [x] §3.3 Shell `position:relative; overflow-x:clip` + layering de
  transición corregido (entrante arriba en push, saliente arriba en pop)
  — **bug del router web resuelto** —; defaults `screenRoot` y
  `scroll-view` (`flexShrink:1`, `minHeight:0`) — **ADR-0128**.
- [x] §3.15 `content-visibility` solo en filas de `list`; `canvas`
  Android en unidades lógicas — **ADR-0129**.
- [x] §3.16 Paridad geométrica + inspector + avisos strict —
  **ADR-0139**: `elur visual-parity` (rects web por `data-elur-id` ↔
  volcado `[rect]` de `ElurTrace` en Android, tolerancia ±1dp, texto con
  margen en w), reloj determinista (`?__now=`/`-e now`/`setDebugNow`),
  overlay `?__inspect=1` (web) / `-e inspect true` (Android) vía
  `elur inspect`, avisos strict en reconciler (basis sin shrink bajo
  row+wrap, texto largo en row) y host (scroll-view sin contenido que
  desplazar). Enganche a CI — **ADR-0143**: job `visual-parity-web` por
  PR (oráculo Chromium + golden commiteado 168 nodos) y workflow
  `android-parity.yml` nightly/manual con emulador KVM.

**Fase B — autoría** *(implementada 2026-10-06)*

- [x] §3.4 `${() => expr}` en `ui` — **ADR-0130** (texto, props,
  estilo por clave, regiones dinámicas `() => cond ? ui : null`).
- [x] §3.5 Fragmentos disueltos y `list` no virtual `display:contents` —
  **ADR-0128**. `repeat` tipa `ReadonlySignal`.
- [x] §3.6 Herencia de estilos de texto en el reconciler — **ADR-0127**
  (`IR_VERSION` 9 → 10; fixtures de paridad regenerados).
- [x] §3.8 `stateStyle` — **ADR-0131** (web + SSR con serializador
  compartido; Android con `ElurBoxDrawable` + state lists).

**Fase C — estructura de app** *(implementada 2026-10-06)*

- [x] §3.10 `elur gen-routes` → `routes.gen.ts` (lazy, layouts en orden
  SSR, loaders server-only excluidos); `href` navega sin `@press`
  (router/`openUrl`); `kind:"tabs", chrome:"none"` — **ADR-0133**.
  Flag SSR — **ADR-0141**: `build --target web --ssr` emite `dist/ssr/`
  autocontenido; `dev --target web --ssr` reconstruye y reinicia.
- [x] §3.11 Hidratación con negociación de módulos + `onReady`; timers
  embebidos (`setTimer`/`__elur_timer`, pausa en suspended, cancel en
  close); `clock()` perezoso; `persisted()` en `@elurjs/kv` —
  **ADR-0134**.
- [x] §3.7 `createTheme` + `systemColorScheme` (matchMedia web /
  `uiMode` Android, `__elur_scheme` en config change) — **ADR-0132**.
  SSR sin destello — **ADR-0142**: `schemeCookie` + client-hint
  `Sec-CH-Prefers-Color-Scheme` (`Accept-CH`/`Critical-CH`/`Vary`),
  `setSystemColorScheme` por request, `data-elur-scheme` en `<html>` y
  sink de cookie en el backend web (`createTheme({cookie})`).

**Fase D — capacidades** *(implementadas)*

- [x] §3.9 Registro de fuentes — **ADR-0135**: `elur.app.json` `fonts[]`
  (+ plugins) → `assets/fonts/` + `fonts.json` + `ElurFontRegistry`
  (stack CSS × peso × cursiva por vista); web `/_elur/fonts/` +
  `@font-face` en SSR.
- [x] §3.12 i18n — **ADR-0136**: `DateOpts.zone` con tabla DST mínima
  (UE/EEUU/fijas) en `zones.ts`, precedencia `tzOffsetMinutes` > `zone`
  > host; locale/hostInfo reactivos por signals; `createI18nSync` para
  SSR determinista.
- [x] §3.13 Lista nativa con plantillas `ui` — **ADR-0138**
  (`repeat({template})`, `row.*` → `kind:"field"`).
- [x] §3.14 SSG universal — **ADR-0137**: `buildUniversalStatic` +
  `generateStaticParams` + `elur build --target web --ssg` +
  `staticSite` (document nav sin endpoint) + sitemap + fuentes/public.
- [x] §3.15 Bordes por lado en Android — `ElurBoxDrawable` (ADR-0131).
  Metadata en streaming SSR resuelta: el chunk resuelto swapea los tags
  `data-elur-head` del shell inicial (ADR-0137).

**Mareas reescrita y paridad cerrada** *(2026-10-06)*

- [x] Reescritura completa: rutas `app/` file-based (lazy + layouts +
  `generateStaticParams` en `/puerto/[id]`), `href` sin `@press`,
  `createTheme` (`system`/`day`/`night`, `persist:"mareas.theme"`),
  `persisted()` en favoritos/locale/unidades, `clock()`, zonas i18n con
  DST, fuentes registradas (`fonts[]` → DejaVu Serif/Mono en ambos
  targets), screens plegadas en las páginas. Cero parches por plataforma.
- [x] Persistencia Android verificada en el paquete correcto
  (`com.elur.mareas.dev` — el dev host instala con el `applicationId`
  del `elur.app.json`): `mareas.theme:"night"` sobrevive `force-stop` +
  reinicio; `elur_kv.xml` guarda las 5 claves.
- [x] Medida `lineHeight` = caja CSS exacta — **ADR-0140**
  (`lineCount × lh × fontSize`, `measureKey` con tipografía, `EditText`
  en el path off-UI). `measureRowNode` (filas de lista nativa) usa la
  misma matemática para `TextView` — el residual ±0.8dp desaparece.
  Paridad geométrica: **168 comunes, 0 divergentes** — el residual de
  shaping del id=5 queda absorbido por la tolerancia de contenedores
  text-only del runner (ADR-0143); los deltas de viewport (barra de
  estado) cuentan como `flex-fill`/`viewportΔ`, no como divergencias.
- [x] Runner enganchado a CI — **ADR-0143** (ver §3.16 arriba).

**Estado del carril `android-parity` (nightly/manual)** *(2026-10-16)*

- [x] Disco del runner — el AVD `google_apis` API 34 pedía ~7.4 GB de
  userdata y `ubuntu-latest` llegaba con ~3 GB: `FATAL | Not enough
  space to create userdata partition` y timeout de boot (runs del
  10-14/15/16 — el carril nunca había estado verde). Resuelto: paso de
  liberación (dotnet/ghc/swift/ndk ≈15 GB) + `disk-size: 3072M` +
  `cores: 4` + `emulator-boot-timeout: 1200`. Verificado por
  `workflow_dispatch`: el AVD crea, bootea, `adb install`/`push` OK.
- [x] **`[rect]`/medidas en el emulador CI — VERDE** (run 38971668912,
  2026-10-16: `divergentes=0` en 11m26s, primera vez del carril).
  Cadena de causas intervenidas:
  - `[rect] no apareció en logcat`: la ventana era ~9 s tras `am start`
    — el cold start del emulador la supera. Resuelto: 20 releídas ≈40 s,
    `am start` ya no falla en silencio (output chequeado) y el error
    lleva cola de logcat. Verificado: el bloque emitió y la comparación
    corrió.
  - **119/168 divergentes — TODOS los `text` a 0×0/h=0 en Android** con
    el mismo APK que da `divergentes=0` en el Pixel_7 local (API 35).
    Cadena causal refinada (run 38958781815, 2026-10-16):
    1. `buildOffUiTextLayout` podía devolver `null` en masa:
       `params.textDirection` llega `@Nullable` (warning de build en
       ElurRenderer.kt:958) — NPE dentro de `runCatching` → todo texto
       cae al path de latch en vez de medir off-UI sin main.
    2. `drainMeasureBatch` tenía un único latch de 500 ms para TODO el
       lote — ~60 `TextView.measure` (StaticLayout por hoja) en un
       emulador en churn post-boot exceden ese presupuesto aunque main
       responda → timeout → fallback por hoja que también expira → 0.
    3. `pendingZero` reintentaba solo 4 rondas, quemadas en segundos
       mientras el sistema seguía saturado → ceros permanentes.
    Fixes aplicados (renderer): guard nullable en `setTextDirection`,
    latch del drain escalado `500+40·N` ms (cap 5 s) y reintentos
    `pendingZero` 4→8. Fixes aplicados (lane): `degenerateRatio` cuenta
    cualquier dimensión a 0 (la firma dominante es h=0 en textos de
    ancho fijado — el 0×0 estricto era ~24% < 30% del umbral) y el poll
    ya no se queda con el primer bloque ≥10 nodos: sigue leyendo hasta
    un bloque sano (<30% degenerado) o 5 releídas sin mejora, porque
    las rondas de re-medida emiten `[rect]` sucesivos que convergen —
    confirmado en el run 38964236267, cuya cola de logcat mostró el
    bloque post-remeasure con medidas sanas. Más 2 warm restarts con
    settle 20 s si el arranque no converge solo. Verificado local:
    `divergentes=0` con el renderer modificado.
  - **Verificado en CI**: `divergentes=0` en tres runs seguidos
    (38966674214, 38969733530 y el run verde completo 38971668912 en
    11m26s) — la medida converge en el emulador API 34. Los fallos
    restantes eran del script YAML, no de paridad: la action ejecuta
    cada línea del `script:` como `sh -c` independiente (la
    continuación `\` partía el comando → exit 2; `SSR_PID` no
    persistía entre líneas) y `pkill -f` se auto-matcheaba en la línea
    compuesta (exit code null — mató a su propio shell tras una
    paridad verde). Además el teardown interno del action tras
    `emu kill` quemaba ~10 min por run — resuelto matando el emulador
    dentro del propio script (`adb emu kill`, preservando el exit
    code). El carril sigue sin gatear PRs — la paridad geométrica web
    la cubre `visual-parity-web` en ci.yml.

## 9. Riesgos de auditoría externa — solucionar cuanto antes (2026-10-07)

Revisión externa del documento de arquitectura. Dos afirmaciones del
revisor estaban desactualizadas (U02 y U09 — ambas cerradas con gate
permanente, texto v5.2 corregido); estas tres son válidas y requieren
acción, no solo documentación.

- [x] **Texto inline / rich text excluido del modelo de cajas.** →
  ADR-0147. Resuelto con prop `spans` serializable en nodos `text`
  (rangos UTF-16 `{start,end,style,href}`, solapamiento solo por
  anidación) via `update-props` — sin cambio de ABI ni de IR_VERSION.
  Web materializa `<span>`/`<a>` inline, SSR serializa el mismo árbol
  (`spanTree` compartido), Android aplica `SpannableStringBuilder`
  (StyleSpan/AbsoluteSizeSpan/TypefaceSpan/ClickableSpan→
  `__elur_span_href`) con medida off-UI inalterada (`measureKey` incluye
  los spans). `text-input` la ignora por conflicto con composición IME.
  Validación `validateTextSpans` en el reconciler (descarta formas
  inválidas con warn). El diagnóstico del pendiente (delegado
  `layout:"richtext"` + Skia Paragraph) se descartó: un delegado
  posiciona cajas hijas y un span inline no es una caja.
  **Diferido (documentado, no implementado)**: contenido mixto inline
  (chips/imágenes en el flujo) y superficie `custom` con shaping
  completo — fase 2, ver "Límites" en ADR-0147.
- [x] **Presupuesto de divergencias semánticas web↔nativo.** →
  ADR-0146. Las tres fuentes llevan ficha `{class, adr, note}`:
  `web-divergences.json` (geométricas), `divergence` en
  `CapabilityEntry` (props/eventos `approx`/`no`) y sección
  `structural` de `tests/divergences/manifest.json`. Clases:
  normativa | aproximacion | bug-aceptado. `cli/check-divergences.mjs`
  cuenta por clase y falla si se supera el presupuesto
  (`aproximacion: 21`, `bug-aceptado: 0`, normativa sin tope) — corre
  en el job `core` de CI y como `--report` en android-parity nightly.
  Conteo actual: 24 (3 normativas, 21 aproximaciones).
- [x] **Guard-rail de vocabulario de opcodes.** → ADR-0145. `WireOpDef`
  lleva `adr`/`scope`/`justification`; las 24 ops retrofit: 18 core,
  6 `component` (18–23, justificadas). `gen-wire-codec` rechaza op sin
  ADR resoluble, `component` sin justificación y component-ops fuera
  del set cerrado — metadata del esquema, wire byte-idéntico (sin
  bump DL_ABI). Regla op-vs-prop documentada: op dedicada solo cuando
  el host actúa estructuralmente; configuración por nodo va por
  `update-props`.

## 10. Grupo A — corrección y completitud (2026-10-07)

Tres ítems de deuda atacados en bloque (prioridad por corrección visible
→ completitud de contrato → medición). Todos cerrados.

- [x] **Scroll restoration en listas virtualizadas tras restore** →
  **ADR-0148**. `NavStackSnapshot.stack[i]` gana `scroll` aditivo
  ({id de autoría → y lógica}); `RouteEntry.scrollPositions` es a la vez
  mapa vivo y mapa de restore (la pantalla lo escribe al hacer scroll y
  lo consume al remontar). Tracker `__elur_sct` por scrolleable nombrado
  (scroll-view + lista js-mode y host-materializada) — posee el attach
  `scroll` y reenvía al handler de la app; prop `scrollTop` viaja por
  `update-props` (web: rAF-retry hasta que el elemento exista y mida;
  Android: `scrollTo` en `ElurScrollView`, `scrollToPositionWithOffset`
  en `ElurListView`, unidades lógicas). `repeat()` gana `id` para que
  las listas sean direccionables. Sin cambio de ABI ni de
  `STATE_SNAPSHOT_VERSION` (campo aditivo).
- [x] **a11y — vocabulario completo de focus management** →
  **ADR-0149**. `focused`/`focusable` ya viajaban (SEMANTICS v2,
  ADR-0117); lo que faltaba era gestión: `NavStackSnapshot.stack[i]`
  gana `focus` aditivo (id de autoría del último nodo enfocado);
  tracker `__elur_foc` por nodo enfocable nombrado (interactivos,
  `focusable`/`focused` declarado, o handlers `focus`/`blur` de la app);
  restore por `update-semantics {focused:true}` al remount y
  `restoreFocus()` del ScreenHost al re-attach en pop-back. En Android
  `focused:true` ahora mueve también el foco de accesibilidad
  (`TYPE_VIEW_ACCESSIBILITY_FOCUSED`) — TalkBack anuncia el elemento.
  Sin bump de `SEMANTICS_VERSION` (el vocabulario no cambió).
- [x] **Métrica % compartido sobre Mareas** → `cli/measure-shared.mjs`
  (reproducible: `bun cli/measure-shared.mjs [appDir] [--json]`).
  Resultado 2026-10-07 (bun 24.3.0): **90.7 % de líneas / 91.4 % de
  código compartido** — 14 archivos shared, 3 web-only (superficie SSR:
  `serve.ts`, `head.ts`, `services.web.ts`), **0 archivos exclusivos
  Android**. Supera el claim 70–80 %: la única superficie no compartida
  es la que no existe en nativo por diseño (HTML head + servidor SSR).

## 11. Deuda de la revisión externa del documento v5.4 (2026-10-07)

Revisión externa del Documento Maestro: veredicto favorable sobre la
disciplina (contratos que fallan en voz alta, TCK, corpus byte-exacto,
ledger fechado); la preocupación central: *la evidencia es más estrecha
que las afirmaciones* y el alcance es enorme para un solo autor. Los
fixes de documento ya aplicados (focus restoration stale en §4.3/§8.4,
§4.7 duplicado, "cuatro contratos" en §7.5, claim de react-native-web
en §20, calificador del 168/168 en §1.4, justificación de la regla de
traslaciones visuales, numeración de
listas + ancho de columnas + fecha de creación en `md2docx.py`). Lo que
sigue abierto:

- [x] **Target Linux nativo (GTK4) — antes del spike iOS**: un segundo
  host nativo falsificó la pregunta central («¿el `ElurBridge` + ops
  18–23 son Android disfrazado?») — `targets/linux/` existe, el harness
  T6 corre 36/36 sobre X real y el CI ubuntu builda + smoke bajo `xvfb`.
  Spec completa: propuesta interna «targets-nativos-nuevos»
  (inventario del host pieza por pieza + gaps + riesgos).

  **Plan acordado (2026-10-07, se ejecuta antes que iOS):**

  - ~~*Fase 0 — compartido*~~ **hecho (2026-10-08)**: Yoga movido a
    `native/yoga` (el cmake de Android consume `ELUR_NATIVE_DIR`;
    `layout-oracle` apunta al path nuevo; `assembleDebug` verde);
    ABI de host explícita — `BRIDGE_ABI_VERSION` reportada en el
    handshake + contrato de hilos normativo + `platform` declarada
    por el host (ADR-0158, spec en la propuesta §2/§2.4); eventos
    desktop decididos — `pointer`/`contextmenu`/`key` → EVENT_CONTRACT
    4 con bump+emitters aterrizando con el aplicador (ADR-0159);
    claves `linux`/`windows` en `PLATFORM_FILE_ORDER`
    (`.<plat>. → .native.`); `elur build --target linux|ios|windows`
    (bundle + es5 + qjsc). Checklist granular: propuesta §7.
  - *Fase 1 — `targets/linux/` (C/GTK4)*: QuickJS-ng embebido
    in-process vía C API (más simple que Android — `flush` recibe el
    string sin marshalling JNI); aplicador GTK4 con rects de Yoga
    (`GtkFixed`/layout absoluto — Yoga ya resolvió, el aplicador solo
    posiciona); medida síncrona con Pango (`pango_layout_get_pixel_size`
    — in-process, trivial vs el dispatch a main de Android);
    `gtk_widget_add_tick_callback` como frame source, `g_timeout_add`
    como timers; `GtkListView` signal-factory para `supportsNativeList`
    (o cap ausente → path JS). **Sin Skia**: `canvas` con
    `renderPolicy:"custom"` degrada por cap `supportsSkia` ausente —
    documentar el fallback como exclusión del target. Advertencia
    ADR-0125 transferida: GTK trae cromo de tema (Adwaita) — neutralizar
    por widget desde el día 1 o se repite el bug del Material button.
    La divergencia real vive en la medida (Pango ≠ Paint Android ≠
    TextKit) — la cubre el harness `ElurTrace` + el presupuesto §9.2.
  - *Fase 2 — empaquetado e integración* **(hecho,
    2026-10-15)**: `cli/package-linux.mjs --format
    appimage|deb|rpm|flatpak|all` produce sobre el mismo AppDir
    autocontenido (77 libs ldd menos glibc, loaders gdk-pixbuf con
    `loaders.cache` regenerado en runtime, 4 módulos gio +deps, bundle
    \+ signals + fonts, `.desktop` + icono + metainfo AppStream):
    - AppImage/tarball + `install.sh` (ADR-0177, 2026-10-13 —
      verificado en ventana real X11).
    - `.deb` real vía `dpkg-deb --build --root-owner-group`:
      `/opt/<name>/` + wrapper `usr/bin/<name>` + `.desktop`/icono/
      metainfo + `postinst` (desktop-db + icon-cache). Verificado sin
      root: `-I`/`-c` correctos y el `AppRun` extraído arranca el host
      GTK4 con las libs empaquetadas (Xorg :0, Mint 22.3).
    - `.rpm` — spec + tarball de staging generados; `rpmbuild`
      ausente en el entorno → receta con su comando documentado
      (`rpmbuild -ba --define "_sourcedir dist"`).
    - Flatpak — `com.elur.<Title>.json` + metainfo generados;
      `flatpak-builder` ausente → receta con su comando documentado.
      El AppDir entra entero a `/app/<name>/` (AppRun exige su propio
      dir; no se re-raíza a `/app/bin`).
    - Pendiente residual (no bloquea el target): módulos nativos como
      `.so`/in-process (la misma superficie TCK de 23 checks es la
      conformidad).
- [ ] **Spike iOS (tras Linux)**: una sola
  implementación nativa no valida la abstracción — las ops 18–23 son
  forma de RecyclerView, `stateStyle` sigue el orden de
  `StateListDrawable`, `layoutParams` y `lineHeight` están calibrados
  contra TextView. No hace falta hardware propio: runner macOS de CI
  (GitHub `macos-*` — Apple Silicon con Xcode+Simulator) basta para
  T1–T5 y la paridad geométrica en simulador; caveat: los minutos
  macOS facturan ×10 y el ciclo push→CI es lento. Linux ya llegó
  primero con `native/Yoga` extraído y el ABI `ElurBridge`
  especificado y ejercido por dos hosts.

  **Plan acordado (2026-10-07, se ejecuta después):**

  - *Fase 0 — sin Mac, verificable en Linux*: ADR-0010 completo
    (ObjC++ thin bridge + aplicador Swift, SPM binaryTarget, UIKit,
    iOS 16+); **motor del spike: QuickJS-ng** — C puro vendoreado
    compila a iOS arm64 sin binarios externos y los `.qjsc` son
    arch-independientes (Hermes llega después vía `hermes-ios`
    xcframework con la misma selección simétrica); ~~backend JS
    `src/backends/ios/`~~ **hecho (2026-10-07)**: el backend JS ya es
    compartido — `src/backends/android/` renombrado a
    `src/backends/native/` (no tenía nada Android-específico: toda la
    divergencia entra por métodos opcionales de `ElurBridge` o por
    archivo `X.<plat>.ts`) y `mount.android.ts` → `mount.native.ts`,
    que el resolver de ADR-0101 sirve a todo target embebido. Queda
    documentar los ~15 métodos del host object como ABI a implementar;
    lift de Yoga a `native/` (hoy dentro del cmake de Android) —
    en iOS es C++ directo vía ObjC++; el Swift que no toca UIKit
    (codec, registry, JSON) compila/testea en Linux — solo el
    aplicador queda tras el gate de CI.
  - *Fase 1 — CI macOS*: workflow `ios.yml` (`macos-15`,
    `xcodebuild` simulator); `targets/ios/`: Xcode project +
    `Package.swift` + `ElurCore`. Lo que el spike viene a falsar
    (puede devolver ajuste de abstracción, no solo de aplicador):
    ops 18–23 → `UICollectionView`; `stateStyle` → `UIControlState`;
    `lineHeight`/`layoutParams` → `UILabel`/TextKit; medida síncrona
    JS→host = `dispatch_sync` a main con timeout+drain (mismo patrón
    que Android); frame source `CADisplayLink`. Paridad por el
    harness de rects `ElurTrace` ya existente.
  - *Fase 2 — endurecer*: módulos nativos Swift (el TCK de 23 checks
    es la conformidad), plist merge (T-3), `elur create --template
    ios`, pinning xcframework (T-5). Simulador valida corrección y
    geometría — el ledger de perf exige device real.

  **Faltantes detectados al especificar el programa (2026-10-08,
  detalle en propuesta interna «targets-nativos-nuevos» §3.2):**
  `UITextInput` es más pesado que `InputConnection` — usar
  `UITextField`/`UITextView` reales que lo traen gratis (escribirlo a
  mano sobre un `UIView` es el pozo a evitar); safe-area → padding del
  root host-side (mismo patrón Android, cero contrato); Dynamic Type →
  mapear al mecanismo fontScale→re-medida; ATS → image service
  declara https-only (opt-out exige justificación en App Review);
  universal links exigen entitlement + AASA server-side (fase 1: solo
  URL scheme); **veto JIT** — iOS prohíbe JIT de terceros, qjs/Hermes
  interpretados OK pero el tier WASM de §20 queda vetado si depende
  de JIT; lifecycle single-scene declarado; LaunchScreen obligatorio;
  keyboard notifications → mismo path de insets que `ime.bottom`.
- [x] **Gaps del contrato que exponen los targets desktop** —
  RESUELTO como decisión (2026-10-08, ADR-0159): `pointer`/
  `contextmenu`/`key` entran al vocabulario con bump EVENT_CONTRACT
  3→4 + emitters web en el mismo commit que el aplicador Linux (bump
  prematuro rompería el parse fail-closed); políticas declaradas —
  scrollbars=cromo host, cursor=heurística, `text` no seleccionable,
  `Alt+←`=`__elur_back`, suspend/resume n/a desktop, multi-ventana=
  exclusión v1, Tab=orden de documento, `window{}` aditiva en
  `elur.app.json`. Tabla completa: propuesta §4.
- [ ] **Target Windows nativo (`targets/windows/`)** — **implementado
  y verificado en vivo** (ADR-0220, WinUI 3 + QuickJS-ng + Yoga/CESM
  compartidos; MSVC 14.44 / SDK 10.0.26100 / WASDK 2.7) en VM
  Windows 11 Pro 26H2 retail limpia 26300.9457: botones, toggles,
  slider, spans/href, scroll, imagen+fallback, medición y eventos
  funcionan; pipeline MSIX (signed + dev-register) operativo.
  **`text-input` RESUELTO (2026-11-19)**: el crash `0x80004005`
  era el requisito `IXamlMetadataProvider` de apps code-only —
  resuelto con el provider en `ApplicationT` + merge de
  `XamlControlsResources` en `OnLaunched` + `Initialize()`.
  Verificado en vivo: Win10 22H2 unpackaged (`TextBox` en UIA,
  typing real, `input`/`focus` llegan al JS) y Win11 empaquetado
  (`resources merged`, `value: win11`). Deploy:
  `WindowsAppSdkUndockedRegFreeWinRTInitialize=false` (el
  auto-init crasheaba en combase bajo identidad), bootstrap
  explícito `MddBootstrapInitialize2` unpackaged +
  `PackageDependency` packaged. **A11y diverge por OS**: en Win10
  22H2 el árbol UIA se expone completo y `label`/`hint`/`role`/
  `required` están verificados en vivo (op `update-semantics`
  implementada en el host); en 26H2 UIA no expone el subárbol
  Xaml en absoluto — segundo defecto, específico de esa build.
  También pendiente: Hermes-windows, firma Authenticode real,
  deep links por protocol activation del manifest.
  (Cerrado 2026-11-19: transiciones `nav-*` animadas — retención de
  salientes + Storyboard/SplineDoubleKeyFrame, ver abajo §14.)
  **TCK-UIA medido en las dos VMs (2026-11-20)**: Win11 → 25/1 y
  **Win10 22H2 (19045.6456) → 25/1**, mismo único fail
  (`TCK-EV-PAN`, gap documentado de input inyectado). Reporte
  Win10: `docs/benchmarks/tck-platform-windows10-2026-11-20-report.txt`.
  Nota de entorno Win10: tras el feature update el guest quedó en
  bridged (no NAT) y Defender bloquea patrones LOLBin
  (`iex(irm …)`, `certutil -urlcache`) — no los binarios; el agente
  se inyectó por shared folder `\\vboxsvr` + `-file` y el deploy por
  `Expand-Archive` (vcruntime app-local en fdtest).
- [x] **Eventos ADR-0179 on-device Android** — CERRADO 2026-10-13.
  `ElurEventsTckTest` (UiDevice + `dumpWindowHierarchy`, canal de
  instrumentación — `adb shell input` quedó descartado: MIUI filtra
  swipes/holds y solo deja pasar taps) corrió los 10 carriles TCK-EV en
  el Xiaomi físico (`com.elur.mareas.dev`, QuickJS-ng, API 36,
  charoite_global): long-press real (`lp:110,35` con `press` suprimido),
  tap posterior `press:1`, pan con 76 moves (`dx=57dp`), `submit:hola`,
  `sc:ctrl+k` con y sin foco de edición, combo exacto (K sola no
  re-dispara), nombres DOM (`key:Backspace/Enter/A+shift/ArrowLeft`) y
  `password="true"` del dump. Harness `cli/tck-events-android.mjs`,
  reporte `docs/benchmarks/tck-events-android-2026-10-13/`. Hallazgos
  del camino: el paquete vigente es `com.elur.mareas.dev` — el histórico
  `com.elur.universal.dev` (APK stale del 3-oct) sigue instalado en el
  equipo y los harness apuntaban a él; y los textos de estado al pie se
  salen del viewport con el IME abierto (`adjustResize`), por eso
  `key:`/`sc:`/`key-box` van al tope en `events.ts`.
- [ ] **Spike `semantics.actions` en Linux** — único gap certificado
  con viabilidad real: `GtkAccessible` genérico no expone acciones por
  instancia, pero un `AtspiObject`/`GtkAccessible` custom por nodo
  podría implementar la interfaz Action de AT-SPI (paridad
  `addAction` Android). Esfuerzo sustancial — hoy `warnOnce` +
  TCK-GAP-ACTIONS (ADR-0181).
- [x] **Re-medición Hermes vs QuickJS-ng con bytecode** — RESUELTO en
  host (`cli/measure-engines.mjs`, 2026-10-07, linux-x64, qjs 0.16.2,
  clone hermes consistente ADR-0072). Resultado mixto, no de eliminación:
  Hermes sigue ganando en **eval** (init payload 2.6 ms vs 6.6 ms del
  ejecutable qjsc; stress native-list 37 vs 46 ms ≈ 24 %), pero qjsc
  gana en **tamaño** (app .qjsc 195 KB vs .hbc 273 KB; módulos 468 vs
  610 KB ≈ −25 %) y **RSS de proceso** (5.6 MB vs 14.5 MB — caveat:
  baseline de proceso distinto). Lo que sí quedó medido: el impuesto de
  parse de QuickJS es real (~80 ms → ~7 ms con bytecode, −91 %) y la
  fuente ES5 parsea más rápido que la moderna en qjs (53 vs 80 ms).
  **Resuelto**: `.qjsc` adoptado en el host Android (ADR-0157,
  2026-10-07) — `JS_ReadObject` + `JS_EvalFunction` en el JNI con
  fallback a source en dev, selección simétrica a `.hbc`. Medido
  on-device (API 35): init 72.5→43.5 ms (−40 %), asset −27 % vs hbc.
  Optimización abierta documentada: compilar el bundle ES2020+ directo
  en qjsc y soltar gen:es5 en esta lane (requiere medir semántica de
  lowering antes). Datos en ledger §18.1.
- [x] **Política de migración de snapshots** — RESUELTO (ADR-0151,
  2026-10-07): ventana `[STATE_SNAPSHOT_MIN_VERSION, CURRENT]` en el
  reader; fuera de ella (v más nueva = downgrade, v < piso = formato
  ilegible, payload malformado) el snapshot se descarta CON LOG por
  `console.log` — nunca más en silencio. Regla codificada: campos
  aditivos no bumpan `v`; el bump marca ruptura y sube `MIN` a la
  última versión ilegible + 1. Misma ventana para `NAV_STATE_VERSION`
  (hydrate + `parseNavPayload`). Payload de la app: `state.restore()`/
  `accept()` de `persisted()` son el punto de migración; lo no
  perible vive en kv (durable entre upgrades, distinto del snapshot
  que es "último estado del proceso"). Unit (6 asserts) + paridad
  (26 asserts en `state.js` — qjs/Hermes loguean la razón).
- [x] **Gate de permisos en plugin add** (CI, 2026-10-13):
  `gen-host-integration.mjs --check` — modo drift-gate: regenera en
  memoria manifest/registrar/sourceSets/proguard/fonts y falla (exit 1
  \+ lista de ficheros) si difieren de lo commiteado. Un `bun add` con
  permisos sin `gen-host-integration`+commit revienta el job
  `assembleDebug` de CI. Verificado: permiso inyectado → DRIFT en
  AndroidManifest.xml, sin escritura.
- [x] **Matriz de paridad, no punto** → ADR-0154/0155 (2026-10-07):
  `visual-parity.mjs --matrix` corre carriles por eje — viewports
  320/390/768, `dark` (emulateMedia / `cmd uimode night`), `rtl`
  (`dir` post-goto en web / extra `rtl` del intent + `force_rtl_direction`
  en adb — el flag del dev no propaga a la config en API 35),
  `font-1.3/2.0` como carriles **android-only** (sin equivalente CSS;
  el gate ahí es respuesta del host, no paridad). Diff perceptual con
  `--perceptual` (canvas+ImageData dentro de Chromium, sin deps PNG)
  informativo o gate con `--perceptual-tol`. Goldens por carril en
  `tests/e2e/golden/matrix/` (web verificado ±0.5px entre corridas).
  **Verificado en emulador** (emulator-5554, API 35, 21 corridas):
  home converge 0 divergentes en todos los carriles no-viewport;
  ajustes ~10 (8 labels de `button` plegados en el widget nativo —
  normativa); puerto ~20 (`list` no-virtual `display:contents` web vs
  `ElurListView` — ADR-0128); fontScale reacciona 118/168·36/39·66/98
  nodos. Tres hallazgos reales corregidos: hidratación SSR sin
  `matchMedia`/cookies de tema (`installWebThemeEnvironment`),
  dirección ambiente nunca llegaba a Yoga (`YGDirectionLTR` fijo →
  `g_direction` por `setViewport(…,rtl)` — ADR-0155), y `wm density
  reset` restauraba densidad física contaminando carriles (ahora
  restaura el override previo). Sin device los carriles Android hacen
  SKIP explícito (`adb get-state` + timeout 30 s).
- [x] **`zones.ts` con tabla DST propia envejece mal** — RESUELTO
  (2026-10-07): `cli/gen-zones.mjs` parsea la TZif v2 de
  `/usr/share/zoneinfo` (transiciones reales, no reglas) y extiende con
  el footer POSIX hasta 2100 → `zones.gen.ts` con 2544 transiciones de
  tzdata 2026c, `ZONE_TZDATA_VERSION` expone la versión de la base.
  `zoneOffsetMinutes` es ahora búsqueda binaria sobre transiciones
  reales — la historia pre-regla-actual también es correcta (test:
  NY nov-2006 en estándar, Madrid 1940). `ZONE_RULES_VERSION` bump a 2.
  `bun run gen:zones` regenera; `--check` detecta drift.
- [~] **Huecos de producción a documentar/cubrir**: ~~matriz de API
  Android soportada~~ RESUELTO (2026-10-07, tabla docgen §15.3);
  ~~source maps/símbolos para stacks sobre HBC~~ RESUELTO
  (2026-10-17, ADR-0192 — `.es5.js.map` + `.hbc.map` por bundle,
  `qjsc -s` conserva líneas, `cli/symbolicate.mjs` resuelve la
  cadena hbc→es5→fuente; debugger JS queda como spike honesto —
  CDP/DAP real exige protocolo sobre el bridge, no solo símbolos);
  ~~reporte de crashes/ANR/errores de bridge~~ RESUELTO (2026-10-17,
  ADR-0191 — `ElurBridge.reportError` cap en ambos bridges JNI +
  Linux, ring `ElurMetrics.errors`, watchdog `js-stall`, `prev-exit`
  por ApplicationExitInfo; verificado E2E en Linux, carril Android
  on-device pendiente de hardware);
  ~~dispositivo gama baja~~ RESUELTO (2026-10-17,
  `android-parity-lowend.yml` — carril manual workflow_dispatch,
  pixel_3a API 30 / 2 cores / 2 GB; receta local equivalente en el
  propio workflow);
  ~~arranque en frío sin fases~~ PARCIAL (2026-10-17, ADR-0191
  §arranque — stamps `[boot]` de proceso→first-content en logcat;
  falta la medida real sobre dispositivo + traza Perfetto +
  Baseline Profile: receta abajo).
  Receta cold-start (cuando haya dispositivo):
  `adb shell am force-stop <pkg>` → arranque →
  `adb logcat -s ElurBridge | grep '\[boot\]'` da la descomposición
  por fase; para scheduling/I/O/binder:
  `adb shell perfetto -o /data/misc/perfetto-traces/trace.pftrace -t 10s \
    sched freq idle am rs` durante el arranque;
  Baseline Profile = módulo `baselineprofile` de Gradle
  (Macrobenchmark) sobre `MainActivity` cold start — `ProfileVerifier`
  ya reporta `profileInstallResultCode` en dev (línea
  `baseline-profile compile=…` en logcat).
- [x] **Vocabulario semántico para formularios reales** → ADR-0152
  (2026-10-07): `SEMANTICS_VERSION` 2→3 con `expanded`, `invalid`,
  `required`, rango `valueMin/valueMax/valueNow`/`valueText`, acciones
  custom `actions` (CSV `id|Label`) y `checked:"mixed"`; evento
  universal `action` nuevo (EVENT_CONTRACT_VERSION 3) despachado desde <!-- docgen:skip -->
  `performAccessibilityAction` en Android (con caída a `press`) y
  CustomEvent `elur:action` en web. Android materializa por nodeInfo
  (`isContentInvalid`, `RangeInfoCompat`, `ACTION_EXPAND/COLLAPSE`,
  `addAction` + strings `elur_a11y_*` para stateDescription). Web y SSR
  emiten los aria-* equivalentes. Tope `aproximacion` 21→23
  (required/valueText) + `actions` web:no (normativa — sin API DOM de
  acciones SR). Tests: +6 unit, parity `semantics.js` 15 asserts,
  TCK T4 actualizado.
- [x] **Métrica de % compartido más honesta** — RESUELTO
  (2026-10-07): `cli/measure-shared.mjs` ahora cuenta el **host code
  escrito por el dev** (`*.kt`/`*.java`/`*.swift` propios del example —
  lo generado por `elur build`/`gen-host-integration` aterriza en
  `build/`, ya excluido) y desglosa por feature. Resultado honesto de
  Mareas: 90.7 % de líneas compartidas y
  **0 líneas de Kotlin/Swift propias** — el framework cubrió el 100 %
  del host de una app con navegación+i18n+kv; la cifra cambiará cuando
  una app escriba su primer módulo nativo custom (ese es el uso
  documentado, no una afirmación universal).
- [x] **Tensión SDUI ↔ rechazo estricto de contratos**: §7.5 rechaza
  cualquier mismatch — correcto para bundles dentro del APK, pero la
  Capa 8 (servidor emitiendo IR a clientes de distintas versiones)
  necesita evolución aditiva + negociación por capabilities.
  **Política adoptada (ADR-0182, ejecutable)**: el cliente conserva
  el rechazo estricto íntegro y fail-closed — envelope malformado,
  firma inválida/ausente con `requireSig`, `sdui`/IR sin soporte →
  rechazo, nunca degradación silenciosa en dispositivo. La
  compatibilidad se resuelve **en el servidor**: `POST /serve
  {doc,profile}` negocia por `SduiProfile` ({platform, ir, sdui?,
  manifest}) → `live` (perfil vigente) | `static` + downlevel por
  escalones (`ir` menor) | 409 negociación | 400 política. Nunca
  evolución por postura del cliente. Estado del análisis (qué ya está
  preparado en el diseño y el espacio de opciones, visión
  agente-compilador ajustada): `SDUI.md` en la raíz del workspace —
  interno, fuera del repo como `v6-src/`. **Núcleo implementado
  (ADR-0182, 2026-10-14)**:
  envelope `SDUI_VERSION` 1, expression-AST total, `when`/`switch` →
  display por computed, intents `module`/`set`/`emit`/`nav`, lowering
  DOM-free compartido + `elur sdui catalog/validate/lower`.
  **Manifiestos + lowering estático (mismo ADR)**: `SduiManifest`
  generado desde `NativeModuleDef` (signaturas `CommandSpec` reusadas,
  args verificados por `parseSpecType`), intents `module`/`emit`/`nav`
  autorizados antes de publicar (`intent-auth`), `validate` contra la
  matriz de capabilities de un `platform`, y `lower --static` como
  camino del gateway (evalúa una vez, IR plano sin derivadas).
  **Gateway como función pura (mismo ADR)**: `serveEnvelope(env,
  profile)` negocia `live`/`static`/rechazo por `SduiProfile`
  (`{platform, ir, sdui?}`) — `do`-blocks no serializan a IR plano
  (rechazo `sdui.gateway.intents`, el wire exige dialecto o handlers
  por nombre), `fallback` por nodo sustituye types sin materialización,
  `manifestDigest` (FNV-1a canónico) para el handshake. **Firma del
  envelope (mismo ADR)**: `sig:{alg:"ed25519",key,sig}` sobre
  `canonicalJson(env−sig)`, verificación inyectada (`VerifyFn` —
  node:crypto en CLI vía `keygen|sign`+`--require-sig`; en embebidos
  va el comando de módulo host — `cryptoModuleDef` +
  `moduleVerifier(entry)` + `verifyEnvelopeViaModule(env)`
  (camino seguro en una llamada: resolveModule ambient →
  moduleVerifier → verify; sin negociación → `sdui.sig.unavailable`,
  fail-closed); el def se **auto-declara por import** (ADR-0100).
  Bindings nativos en targets/ hechos (abajo).
  **Handshake de perfil (mismo ADR)**: `versions()` reporta
  `platform` (ADR-0101/Platform.OS) y `sdui` (`opts.sdui` del
  composition root — patrón `engine`); `SduiProfile.manifest` lleva
  el digest de la superficie negociada, `profileFromRuntime` convierte
  descriptor→perfil (plataforma sin columna → `sdui.profile.platform`),
  digest ≠ manifiesto de autorización → warn `sdui.gateway.manifest`.
  **Bindings `crypto.verify` host (mismo ADR)**: `ElurCryptoModule.kt`
  (Android) y `elur_crypto_module.cpp` (Linux — OpenSSL EVP
  Ed25519, `ELUR_HAVE_CRYPTO` por pkg-config; sin libcrypto el módulo
  no se registra). Lógica EVP verificada con firma real node:crypto
  (válida→true, sig/payload alterados→false).
  **Divergencia medida on-device (2026-10-14)**: la capacidad Ed25519
  depende del **build de Conscrypt** (módulo Mainline/APEX), no del
  nivel de API — el emulador sdk_gphone API 35 no tiene EdDSA en
  NINGÚN provider (`AndroidOpenSSL` → NoSuchAlgorithmException;
  `AndroidKeyStore` → InvalidKeySpecException en X509), mientras el
  Xiaomi API 36 verifica. El registro usa el probe real
  `ElurCryptoModule.isSupported()` (ruta X509+initVerify+verify sobre
  la clave RFC 8032 TEST 1): sin provider que la complete, el hello no
  lista `crypto` → negotiate devuelve sentinel `capability` — nunca
  un módulo anunciado que siempre dice ok:false.
  **`crypto.verify` certificado on-device (2026-10-14)**:
  `tests/tck/crypto.ts` corre `verifyEnvelopeSignature` contra el
  binding nativo por el bridge real — **8/8 QuickJS + 8/8 Hermes**
  (Xiaomi 25100RA69G, API 36): negotiate required, ambient resolve,
  `moduleVerifier`, invoke directo `{ok:true}`, envelope válido y
  tres alteraciones → `sdui.sig.invalid`. **Rama fail-closed
  certificada**: **4/4 QuickJS + 4/4 Hermes** (emulador API 35):
  negotiate→sentinel capability, ambient→misma entrada,
  moduleVerifier→null, `verifyEnvelopeViaModule`→`sdui.sig.unavailable`.
  **Fallback eddsa implementado (2026-10-15)**: `net.i2p.crypto:eddsa`
  registrado tras los providers del sistema (`EdDSA`/`NONEwithEdDSA`,
  probe real de la ruta completa) — cubre API<33 y Conscrypt sin
  EdDSA; el emulador API 35 verifica firmas reales por esta vía y el
  fail-closed con envelope alterado → `sdui.sig.invalid` (doc de
  error montado, nunca el rechazado).
  **Downlevelers (mismo ADR)**: `downlevelDocument` baja el IR por
  escalones `STEPS[to]` — 10→9 hornéa herencia tipográfica + shorthand
  `flex` (ADR-0127, fuente única `src/style/textInherit.ts`); binding
  heredado se copia como valor propio (exacto), factory id → warn,
  escalón ausente/`ir` futuro/`ir<1` → rechazo. **Cadena completa
  hasta ir=1** (2026-10-15): los escalones 9→8…2→1 se reconstruyeron
  de los ADRs del bump (materialization/transforms/factory/virtual/
  poolSize/vocab-estilo-v4/props-text-input/renderItem) — cada uno
  transforma o diagnostica (`sdui.downlevel.*`), nunca silencia.
  `serveEnvelope`: `sdui`+`ir` vigente → live; `ir` menor →
  static+downlevel. **Caché etag/ttl (mismo ADR, 2026-10-15)**:
  `envelope.etag` = validador opaco (cubierto por la firma); el
  gateway responde `304` cuando `req.etag` coincide → cliente
  `notModified` (la copia es del consumidor — `materializeServed`
  rechaza montarla sin payload). `envelope.ttl` = segundos de
  frescura desde el fetch (`envelopeFresh`); ausente/0 → revalidar
  siempre. Verificado on-device: revalidación → `notModified`.
  **Oráculo + carriles P2 (mismo ADR)**: `src/sdui/oracle.ts` —
  `irToOracleInput` convierte el IRDocument bajado a la entrada del
  `yoga_oracle` host-side (mismo Yoga vendored + `applyStyleProp`,
  extendido con `measure=` intrínseco estimado para texto — rects
  `est:true`, no certificación); bindings resueltos al valor vigente,
  `display:none` fiel al contrato. Reglas `layout`/`a11y`: overflow
  (error), overlap, zero-size, touch-target<44, label (texto
  descendiente da nombre), legibility<12. CLI:
  `sdui render|inspect|trace|parity` + **`mcp`** — servidor MCP stdio
  (JSON-RPC 2.0, protocolo 2024-11-05, sin deps) con tools
  `sdui_catalog|validate|lower|render|inspect`. **Gateway como
  proceso**: `sdui gateway --port` — `POST /serve {doc|envelope,
  profile}` sobre la función pura; con `--dir` el servidor posee el
  documento (verificado: `ir=9` → `mode:static` con `irVersion:9` por
  la ruta HTTP real; sin perfil → 400). **Consumidor de referencia
  (mismo ADR, 2026-10-15)**: `examples/sdui-demo` — embedded host →
  negotiate `http`+`crypto` → `profileFromRuntime(versions())` →
  POST al gateway → `verifyEnvelopeViaModule` → `mountEnvelope` →
  reconciler nativo; error → documento de error visible. Certificado
  on-device en QuickJS y Hermes (emulador API 35): servido `live`,
  intents `set`/`when`/`module`/`emit` ejercitados, firma verificada
  por eddsa, tamper → `sdui.sig.invalid`. **Fix de host que destapó**:
  el mirror Yoga (`elurYoga.cpp`) trataba el primer nodo como `g_root`
  y `insert-child(parentId:0)` era no-op — el swap de documento dejaba
  la raíz nueva fuera del árbol de layout. Ahora `parentId:0` es un
  container persistente (multi-root real) y `ElurRenderer` lo resuelve
  al container Kotlin; `prev.destroy()` destruye el árbol anterior
  postorder. Módulo `http` host nuevo (`src/sdui/httpModule.ts` +
  `ElurHttpModule.kt`, async por `callCommand`). **Listas en el
  dialecto** (misma fecha): `list.{items,fields,renderItem}` en la
  dialecto rico — `renderItem` baja recursivo con contexto de campos de
  fila (`{expr:{ref:"campo"}}` → binding `signal:"campo"` contra
  `fields` del item, nunca refs del envelope); `when`/`switch` dentro
  de fila → `sdui.template.wrapper` (cómputo por fila no serializable —
  usar campo `visible` del registro); factory `"f<N>"` se conserva para
  lookup runtime. `each` queda descartado: este es el mecanismo
  serializable del contrato (ADR-0138). Verificado on-device (API 35):
  `set-list-template`/`set-list-items` → RecyclerView nativo, filas
  Yoga por holder con texto literal y binds de campo; intent `set`
  sobre la signal → `list-update` (rebind parcial por campo) y
  `list-splice` (alta en vivo). **Segundo fix de host destapado**: la
  altura de fila siempre se escribía al nodo raíz del árbol de fila —
  con `rowHeight=0` (lista no virtual, nunca ejercitada antes) el
  height:0 explícito colapsaba a las hijas por `alignItems:stretch`
  (filas presentes, contenido 0×h). Ahora solo se fija con
  `rowHeightLogical>0` (ElurListView.kt). Paridad real
  dispositivo sigue en `visual-parity.mjs`. **Worklets + transiciones
  como dato** (ADR-0165/0182, misma fecha): `doc.worklets` lleva el
  spec serializable `{src,capture,cesm?,release?}` — el cliente
  materializa a Worklet evaluando `src` con las capturas ligadas a las
  signals del envelope (mismo contrato que el contexto UI); marcadores
  `scrollFx`/`rowFx`/`dragFx` por nombre, unknown →
  `sdui.worklet.unknown`. `doc.transitions` registra TransitionDefs en
  el router al montar y el intent `nav` los referencia con
  `transition:"nombre"`. Verificado on-device (API 35): scrollFx
  materializado → spec `kind:"scroll"` en el contexto UI → feed
  `__scroll_<id>` → `opacity` de franja conduce el scroll (pixel
  verificado) + `transition=slide` registrada; etag `home@4`→304.
  **Statecharts planos** (misma fecha): `doc.machines` materializa una
  signal homónima por máquina (`switch`/`when`/`{ref}` la leen) y el
  intent `{send:{machine,event}}` aplica la transición del estado
  vigente — `cond` Expr como guarda, `do` encadena intents (cota 16).
  Fail-closed: `sdui.machine.{initial,target,collision,event,do}`,
  `sdui.intent.send`, `manifest.machines` opcional. On-device:
  `observando→midiendo→publicado` con `do` escribiendo otra signal.
  **Adaptador A2UI v0.9** (2026-10-15): `src/sdui/a2ui.ts` traduce el
  stream del agente (createSurface/updateComponents/updateDataModel/
  deleteSurface) a envelopes del mismo pipeline; data model → signals
  por JSON Pointer, ChildList→`list.{items,fields,renderItem}`,
  `action.event`→emit `a2ui.action` con contexto resuelto, inputs con
  two-way binding. Subconjunto del catálogo básico declarado en el
  JSDoc; sin mapeo → `sdui.a2ui.{component,function}` (fail-loud, no
  silencio). On-device API 35: surface agente + press → a2ui.action
  `{"name":"confirmar","surface":"agente","cid":"a-42"}`.
  **Update (ADR-0222)**: adaptador v1.0 completo — dialecto por
  superficie (`@`-directivas/mixins, `{path}` literal + escape `@@`,
  `null`-delete, catálogos mezclados estrictos), RPC bidireccional
  (`callRendererFunction`/`callAgentFunction` con `callId`, sin eval),
  `createSurface` inline, `userMessage` — paridad qjs + 25 tests.
  **Modelo de seguridad (ADR-0185, 2026-10-15)** — los cuatro huecos
  de la auditoría cerrados: la política vive en el cliente
  (`SduiPolicy` — keyring `trustedSigners` por `kid`, `lastSeq`,
  `nowMs`, `grants`), rechazo por defecto ante stripping/downgrade
  (`mode:"static"` bajo política → rechazado); anti-replay firmado
  (`seq` monótono + `notAfter`); mínimo privilegio por firmante
  (`grants` por clase de intent + `httpTransport` allowlist); cuotas
  de worklet — `SDUI_WORKLET_MAX_SRC` 8 KiB, **forma literal**
  (`isWorkletSrcLiteral` — una IIFE ejecutaría en el materializador
  sin presupuesto; medido on-device), globals ensombrecidos, y en el
  contexto UI nativo interrupt-handler + heap 8 MiB + pila 256 KiB.
  El presupuesto se mide en polls del intérprete (~10k saltos — la
  primera medición los contó como ops y el tope real quedó en 4×10⁹,
  ANR a los 5 s medido; corregido a `UIWK_POLLS_PER_CALL`/`_FN` y
  verificado: `while(true)` → `InternalError: interrupted`, worklet
  removido, app al ~3% CPU). Límites honestos: sin sandbox real
  (prototipos expuestos); el runner JS main-thread no tiene cuota CPU;
  keyring local sin CRL/OCSP.
- [x] **Gate doc↔código** → ADR-0153 (2026-10-07): `cli/gen-doc-data.mjs`
  genera `docs/doc-data.json` desde el código (versiones de contrato
  importadas de `src/`, `WIRE_OPS`, capabilities, conteos, divergencias
  por clase, matriz de API Android de `build.gradle.kts`);
  `cli/check-doc-sync.mjs` reinyecta/verifica bloques `<!-- docgen:* -->`
  en los .md vivos (8 archivos, 35 tipos de bloque tras ADR-0178: tablas
  normativas §4.x, E.1, D.4, §15.1, Ap. C) + guard inline que
  detecta `SEMANTICS_VERSION 2` stale en prosa (cazó 3 referencias — <!-- docgen:skip -->
  las históricas legítimas quedan con `<!-- docgen:skip -->` visible).
  `bun run check:doc-sync` corre en CI por PR junto a
  `gen-doc-data --check --run-tests` (mide la suite real — cazó la
  deriva 935→942). Lo normativo vs ledger sigue
  conviviendo en el PDF — separación documentada, no eliminada.
- [x] **Corpus/oráculo para `sticky`** — RESUELTO (2026-10-07): caso
  `sticky` en el corpus wire (12 casos, 24/24 exactos) y nuevo directorio
  `tests/layout/corpus-web/` con 4 casos Chromium de paso de scroll
  fijado (`scrollY` en el caso; el oráculo hace scroll real antes de
  medir) — pin-threshold 0/antes/24 + clamp al containing block.
  El oráculo aprendió a materializar `props` a CSS (`position:sticky`,
  `top`, flexShrink unitless — bug real cazado: `0px` invalidaba la
  declaración entera). Resultado: 29 ok / 0 fail; `aspect-ratio` quedó
  realmente aplicado (antes `2px` inválido lo descartaba) →
  `aspect-ratio-from-width` **convergió** y salió del manifiesto
  (28 divergencias: 6 normativas, 22 aproximación).
- [x] **Divergencia `hermes-source` en app pesada — RESUELTA**
  (2026-10-14, emulador API 35; ADR-0183): no era mount ni paint —
  Hermes trata `let`/`const` como `var` sin `ES6BlockScoping`
  (upstream facebook/hermes#575/#707/#1550), así que los closures de
  `createTheme` sobre `for (const k of Object.keys(base))` capturaban
  la última clave → todos los tokens colapsaban a un color → texto =
  fondo → pantalla "en blanco" con jerarquía y bounds idénticos a
  QuickJS (uiautomator lee props, no píxeles). Fix: flag de runtime
  `withES6BlockScoping(true)` en `elurBridgeHermes.cpp` — solo afecta a
  source-eval (dev); los `.hbc` traen sus propios compileFlags.
  Verificado: `elurMareas.js` moderno renderiza con histograma
  idéntico a QuickJS; `.hbc` sin regresión; TCK crypto 4/4.

## 12. Estándar de conformidad por terceros (revisión externa, 2026-10-12)

*«El TCK no lo ha pasado ningún tercero. Una suite de conformidad
demuestra que la spec es implementable cuando alguien distinto del
autor escribe un host y la pasa. Hasta entonces es una buena suite de
regresión.»* Adoptado como estándar propio (ADR-0172).

- [x] **ABI de host como dato normativo**: `src/backends/native/hostAbi.ts`
  → Apéndice I del documento generado; `test-host-abi.test.ts` la ata a
  `NativeBridge`, a los globals y a los canales de Android y Linux.
- [x] **TCK que certifica al host**: carril de host en la sesión
  (identidad, frame real, timers, ack), eco hostil y cero payloads
  inválidos en módulos; `run-tck --host` con bundles regenerados, gate de
  versiones y reporte JSON; carriles TCK en CI (qjs, hermes, host Linux
  bajo xvfb con el reporte como artefacto).
- [x] **`ElurBridge.bridgeAbi`** declarado por Android y Linux con
  fail-loud en `createEmbeddedHost`.
- [ ] **Un tercero real** implementa un **host** desde el documento y
  publica su reporte `run-tck`. Nada en el repo lo sustituye.
- [x] **Primera app de terceros** (2026-11-20): **PetRutine** (`mi-demo`)
  — app consumidora construida por un desarrollador externo únicamente
  con los paquetes npm públicos (`elur create --template sdui` sobre
  `@elurjs/universal@0.1.13`, sin acceso al repo); el mismo `src/app.ts`
  corre en web (`targets/web/dist`), Android (`targets/android` Gradle)
  y Windows nativo (`elur-windows.exe` WinUI 3 lanzado — `elur-run.log`
  con `hostInit ok`/`eval app 1`). Falsifica el carril
  `create → install → dev → build` en manos ajenas; no sustituye el
  host de terceros del ítem anterior (usa los hosts publicados).
- [x] **Licencia** (ADR-0173) — código bajo Apache-2.0 (`LICENSE`,
  `NOTICE`, `THIRD_PARTY_NOTICES.md`, `license` en los `package.json`);
  especificación bajo CC-BY-4.0 + OWFa 1.0 (`LICENSE-SPEC.md`,
  `OWFA-1.0-Elur-Universal.md`); `TRADEMARKS.md`; DCO 1.1 en
  `CONTRIBUTING.md`; OWFa 1.0 suscrito por el titular
  (`OWFA-1.0-Elur-Universal.md`, `/s/` + 2026-10-12). **Resuelto:**
  publicación del repo — el repositorio es público y la licencia es
  visible para terceros.
- [x] **Avisos OSS dentro del APK** (2026-10-13): `THIRD_PARTY_NOTICES.md`
  → `assets/oss-notices.txt` (gen-host-integration, cubierto por el gate
  `--check`) + `ElurLicensesActivity` nativa. Deep link reservado
  `scheme://app/_licenses` — MainActivity lo intercepta antes del router
  JS (nativa, sin sesión). Verificado en Xiaomi: `am start -a VIEW -d
  "mareas://app/_licenses"` → pantalla con el texto completo.
- [x] **Repositorio público** (resuelto). La fuente del documento
  maestro (`v6-src/`) es interna y vive fuera del repo por decisión —
  el gate `check:doc-sync` corre local y en CI sobre `docs/*.md`;
  el build reproducible es `bun run build:spec` (ADR-0178).
- [ ] **Gobernanza**: proceso de RFC para cambios de contrato, política
  de versiones publicada, registro de reportes de conformidad.
- [ ] **Publicación y firma**: ~~npm `@elurjs/*`~~ (resuelto
  2026-11 — público en registry, exports a `.ts`), AAR en Maven,
  provenance; **device farm** para T6.
- [x] **Mapeo estilo→Yoga en `native/layout`** (ADR-0174,
  2026-10-13): tabla única en `native/layout/elur_layout_style.{h,cpp}`
  — Android, Linux y el oráculo la compilan y llaman (corpus 31/31,
  TCK verde en ambos hosts). Fixes de convergencia en el ADR.
- [x] **Harness de plataforma Linux** (ADR-0176/0177, 2026-10-13):
  `cli/tck-platform-linux.mjs` + probe pyatspi — **36/36** sobre sesión
  X real (BOOT, A11Y×3, IMG×6, RTL, FONT, I18N, IME, SCROLL con wheel
  XTest, MEM, GEOM, LIFECYCLE, STATE + EV×9: LONGPRESS, PRESS-AFTER-LP,
  PAN, SUBMIT, SHORTCUT-EDITING, KEYBOARD-PASSWORD, KEY-DOM, SHORTCUT,
  \+ PV×5: CREATE/MISSING/EVENT/PROPS/TEARDOWN + GAP×3: ACTIONS/SHELL/
  ENTERKEY — ADR-0181,
  SHORTCUT-EXACT — ADR-0179). Cazó bug real: `snprintf("%.4f")`
  con locale es_ES emitía JSON con coma decimal en `scroll`/`pointer` →
  `scrollFeed` congelado (fix `g_ascii_dtostr`). ADR-0177 cerró `dir`
  (direction + justify start-align), `as` h1–h6 (role heading AT-SPI) y
  NavState persistente (write-through a disco, TCK-STATE); fix bonus
  `color:#111` en BASE_CSS (tema oscuro Mint-Y-Dark dejaba el texto
  invisible). Gaps clasificados honestos (ADR-0181): `enterkey`
  inalcanzable por plataforma (sin API de hint de acción en GTK4);
  `label`@text por modelo de AT-SPI (GtkLabel = su propio name);
  `semantics.actions` spike viable pendiente (el `GtkAccessible`
  genérico no expone acciones — un `AtspiObject` custom podría);
  `shell`/`scrollbars` decisión (cromo móvil / cromo que GTK ya dibuja).
  Pendiente: variante Xvfb para CI.
- [x] **Android on-device** (2026-10-13, Xiaomi charoite): `run-tck
  --host "sh cli/tck-android.sh {dir} {name}"` → sesión **35/35**,
  módulos **18/18** por el bridge real (identidad, frame, timers, ack,
  eco hostil por JNI). Hallazgo del ejercicio: el primer intento
  certificaba un APK residual de 10 días (`com.elur.universal.dev`,
  lastUpdate 10-03) — el paquete correcto es `com.elur.mareas.dev`
  (ELUR_PKG lo sobreescribe). Dev además lee `elurSignals.js` de
  /data/local/tmp (MainActivity) para que las signals no queden atrás
  del bundle.
- [x] **Easings con nombre normativos** (ADR-0175, 2026-10-13):
  `src/animations/easing.ts` con la tabla CSS Easing L1 + `spring`
  ADR-0165 — mismo solver exacto en runner JS, `animEase` Linux y
  `navInterpolator` Android (PathInterpolator). Unit 7 tests + 4
  aserciones en paridad (82/82).
- [x] **Helpers Babel aislados por bundle** (2026-10-14, encontrado por
  el carril Hermes): `gen-es5` inyectaba `var _excluded`,
  `_objectWithoutProperties`, `_regenerator` a nivel top del archivo
  — fuera del IIFE del bundle. En el carril de paridad concatenado el
  último módulo pisaba `_excluded` del resto (Sdui `["sig"]` vs el
  `["flex"]` del reconciler — el `style`-rest excluía la clave
  equivocada). `gen-es5.mjs` envuelve la salida en `(function(){})()`:
  helpers por bundle, exposes `globalThis.*` intactos. qjs no lo veía
  (los `.js` modernos sí llevan IIFE desde gen-bundle) — el bug solo
  existía en el path ES5→HBC.
- [ ] **Vocabulario normativo RFC 2119/8174 en la spec** — propuesta en
  propuesta interna «palabras-clave-normativas»: cada exigencia del
  documento lleva MUST/SHOULD/MAY + ID (`I.4-R4`) para que spec y TCK
  se citen mutuamente (MUST = test que falla, SHOULD = advertencia
  registrada, MAY = no se prueba). Barrido acotado: Apéndice I
  (`hostAbi.ts`) y §J.6 primero; no reescribir las 132 páginas.

## 13. Endurecimiento SDUI post-ADR-0185 (revisión 2026-10-15)

Análisis completo, propuestas y criterios de verificación en
propuesta interna «sdui-seguridad-hardening». **Los seis frentes quedaron
implementados bajo ADR-0188** (2026-10-15) — incluidos dos bugs que solo
la medición cazó:

- [x] **Egreso por salto** — `ElurHttpModule.kt`: redirects manuales
  (`setInstanceFollowRedirects(false)` + bucle ≤5) que re-verifican cada
  `Location` contra la allowlist que el transporte JS baja en el comando
  (`allow`); rangos reservados default-deny en todos los saltos salvo
  `allowPrivate` explícito; `finalUrl` en output. **ADR-0189 cerró el
  rebinding**: `pinHop` resuelve una vez por salto y pinea la conexión
  a la IP validada (Host header + SNI + verify con el hostname
  original; coste declarado: sin fallback multi-IP).
  JVM `ElurHttpModuleTest` 11/11 con `ServerSocket` real.
- [x] **`lastSeq` durable** — `src/sdui/seqStore.ts` (`SeqStore` async,
  `kvSeqStore`/`createMemorySeqStore`/`wipeSeqStore`): el cliente hace
  `await` de la persistencia **antes** de aceptar (fallo →
  `sdui.env.seq.persist`), piso `max(policy.lastSeq, stored)` y solo
  firmados mueven el durable. Regla restore/wipe documentada en SDUI.md;
  `examples/sdui-demo` persiste vía `@elurjs/kv`.
- [x] **Grant `worklets` + AST aritmético** — `SignerGrants.worklets`
  (default-deny cuando hay `grants`; `sdui.grant.worklet` estático) +
  `Expr` gana `min`/`max`/`abs`/`clamp`/`lerp`/`interpolate` (estrictas,
  dentro de `EXPR_MAX_*`).
- [x] **Oráculo doble del form-check** —
  `tests/unit/test-sdui-worklet-form.test.ts` vs `@babel/parser` + fuzz
  fast-check (~40k casos): cazó 3 bypass reales (cola coma tras arrow,
  keyword-boundary `functionx`, tail-operador `x => {} + f()`).
  Corpus congelado en `tests/parity/sdui-security.js`.
- [x] **Lockdown de intrínsecos** — `elurUiWorklet.cpp`: prelude IIFE +
  compilación nativa `__uiwkCompile` (sin `eval` JS), `"use strict"` en
  el wrapper, `call(void 0)` en todos los call sites (main+UI),
  intrínsecos congelados, ctors de Function/Async/Generator envenenados,
  globales retirados. `tests/parity/sdui-uiwk-lockdown.js`: **78
  probes** verdes (escapes `.constructor`×4, eval indirecto, mutación de
  intrínsecos, sabotaje del registro, vedado por nombre de la
  superficie DOM/egreso de ADR-0189 — y los legítimos siguen).
- [x] **Cuota CPU en Linux/desktop** — cap `workletQuota`
  (`ElurBridge.workletArm/Disarm`) + `JS_SetMemoryLimit(64MB)` +
  `JS_SetMaxStackSize(2MB)` en el runtime principal y en `g_pctx`.
  **Hallazgo de diseño**: el interrupt de QuickJS es *uncatchable*
  (`JS_SetUncatchableError` — ni catch ni finally corren): el handler se
  auto-desarma al disparar y el host invoca `__elurInterruptRecovery`
  (instalado por el runner) para expulsar la animación in-flight. TCK
  `quotaLane`: 42/42 en perfil S y perfil D con el bucle infinito
  cortado y la hermana resuelta.
- [x] **Registro ADR sincronizado** — `adr/README.md` lista
  0184–0188; `docs/doc-data.json` regenerado; `check-doc-sync` verde.

Límites que siguen declarados (§J.6.5/§J.6.6): sin sandbox real en el
realm principal del consumidor (la frontera es firma+grant+form-check+
cuota), sin CRL/OCSP. **ADR-0189 cerró los dos residuales**: worklets
web corren en `Worker` dedicado con watchdog (`workerRunner.ts`, caída
declarada al main-thread sin Worker) y el egreso pinea DNS por salto
(`pinHop` — la IP conectada es la validada; sin TOCTOU). En web el
egreso del propio worker queda a CSP `script-src`/`worker-src` del
host — recomendación normativa, no enforcement.

Nota TCK-CLI sobre `quotaLane` (veredicto, no pendiente): el carril
solo corre donde la cap existe — el host Linux real (42/42 S+D). En
los motores CLI (qjs/hermes stock) no hay API JS alcanzable para armar
un presupuesto CPU (`JS_SetInterruptHandler` es C-API-only; Hermes no
expone budget) y un `workletArm` simulado no puede cortar un bucle
infinito real — colgaría el motor. El skip por capability es el
comportamiento correcto; instalar la cap en un harness modificado sería
probar un motor distinto del que se distribuye.

## 14. Paridad restante — plan concreto (2026-11-19, commit ef6102e)

Lo hecho en esta ola: linux `sticky` (GtkFixed+adjustment, ADR-0150),
`multiline`/`rows` (swap GtkEntry→GtkScrolledWindow+GtkTextView con
paths duales), `maxlength` UTF-16 (entry+buffer), android `pinch`
(ScaleGestureDetector — primer emisor del vocabulario). TCK linux
38/38 verde. Lo que falta, ordenado por bloqueo:

- [x] **Windows `AutomationPeer` custom** — CERRADO 2026-11-19
  (commit dcd9932). `ElurPeer : FrameworkElementAutomationPeerT` +
  `ElurHost : ContentControlT` wrapper por nodo; expone
  SelectionItem/ExpandCollapse/Value patterns según las props
  declaradas. Verificado UIA Win10 22H2: `IsSelected=True`,
  `Expand()`→evento `action`, `Value='cuarenta y dos por ciento'`,
  `accessible=false` retira nodo+subárbol (Raw en host + poda
  `GetChildrenCore`). `actions` con nombre sigue `no` — UIA no
  tiene patrón de acciones arbitrarias (solo las derivadas de
  `expanded` entran).
- [x] **Windows transiciones `nav-*`** — CERRADO 2026-11-19.
  Retención del saliente (`detachedEl_` en remove-child de shell) +
  Storyboard con `SplineDoubleKeyFrame` (KeySpline = la misma
  cubic-bezier que resuelve `bezierY` en linux, control points
  directos) sobre `Canvas.Left/Top`+`Opacity`+CompositeTransform
  escala; descriptor `def` custom con capas incoming/outgoing
  (ADR-0165). Verificado navdemo on-device: `inbox.x` se movió
  170→180 en muestras UIA consecutivas (cola del easing), saliente
  deslizó y se eliminó al completar. Pitfall: `Canvas.Left` son
  dependent animations → `EnableDependentAnimation(true)`.
- [x] **Windows sesión de medición gestual + props** — CERRADO
  2026-11-19 (Win11, mouse_event/SendKeys+UIA, probe dedicado
  `examples/uiprops`). Gestos: `longPress`→`exact` (DispatcherTimer
  500ms — `Holding` no dispara con ratón — + `lpFired` suprime el
  press del release), `hover`/`blur`/`contextMenu`/`pointer`/`key`
  →`exact`. `pan`/`pinch` siguen `approx`: el recognizer de
  Manipulation lo posee el elemento más profundo (deltas no
  burbujean) y el **input inyectado no produce deltas** — wiring
  correcto en `gestureEl()` (Tx|Ty|Scale, slop 8px, consumeGesture,
  gate pinch 2-contactos), pendiente hardware real. Props medidas
  →`exact`: `dir` (fix doble-volteo Yoga+FlowDirection — solo hojas),
  `shortcut` (fix modificadores — InputKeyboardSource, CoreWindow es
  null en desktop), `scrollTop`/`scrollLeft` (ChangeView→scrollbar
  nativo 120/150 por RangeValuePattern), `src`+`load` (data: URI por
  InMemoryRandomAccessStream — UriSource no lo acepta y `.get()`
  congela el UI thread), `focused` (fallback DispatcherQueue Low —
  Focus() antes del insert/Loaded es no-op), `readOnly`
  (ValuePattern.IsReadOnly=True). Detalle en ADR-0220 §Props.
- [x] **TCK-UIA runner** — CERRADO 2026-11-19. Port completo:
  `cli/tck-platform-windows.mjs` (orquestador bun, misma lista de
  checks que linux) + `cli/tck-windows-uia.ps1` (probe UIA in-guest:
  dump/focus/type/click/wheel/shot/px/raise/at/drag/longpress) +
  transporte `cli/vm-job-server.py`+`cli/vm-agent.ps1` sobre la VM
  VirtualBox. Resultado medido Win11: **25/1** — el único FAIL es
  `TCK-EV-PAN` (el input inyectado no materializa `PointerMoved` en la
  isla XAML — gap de herramienta, ADR-0220; el path de ratón real por
  PointerMoved sí está implementado). Hallazgos del camino que ya son
  contrato del harness: la app es subsystem console y Windows 11
  hospeda su consola en una ventana de WindowsTerminal que tapa la
  app — `raise` la oculta antes de medir píxeles; la ventana se sube
  TOPMOST y se ancla dentro de la pantalla (los nodos a
  x>ScreenWidth no existen en el framebuffer: px=negro); el kill del
  runner cierra `CloseMainWindow` antes de `Stop-Process` (el swapchain
  de un WinUI matado a la fuerza deja la presentación del siguiente
  launch en blanco hasta reiniciar el adaptador/VM).
- [x] **`shell` prop (normativa)** — CERRADO 2026-11-19 (ADR-0221):
  `no` permanente en linux+windows — el chrome de tabs inferior es
  idioma móvil; la vía es `chrome:"none"` + barra propia de la app
  (misma decisión que ADR-0177 en linux). El *tipo* shell y el modelo
  router/tabs funcionan en los 3 nativos.
- [x] **Web/linux/windows `pinch`** — CERRADO 2026-11-19: emitido en
  los 4 backends (web PointerEvents×2, android ScaleGestureDetector,
  linux GtkGestureZoom, windows ManipulationDelta·Scale). Gestión
  gestual real no medible con input inyectado — mismo gap que `pan`
  (ADR-0220), pendiente hardware real.
- [x] **Linux multiline — verificación GTK** — CERRADO 2026-11-19
  (ver §"Actualización 2026-11-19 noche" — AT-SPI medido).
- [x] **`accessible=false` windows** — CERRADO 2026-11-19 con el
  AutomationPeer: `Raw` en el host + `GetChildrenCore`→vacío; el
  nodo+subárbol sale de ControlView (medido).
- [ ] **`label` en `text` linux** — GTK4: accessible-name de un label
  es su propio texto; workaround posible: contenedor accesible
  envolvente (cambia árbol visual — decidir).

### Actualización 2026-11-19 — AutomationPeer + nav-* windows

- `ElurPeer`/`ElurHost` (elur_uia_host.h): selected/expanded/valueText
  `no→exact` verificado UIA; `accessible=false` resuelto; `actions`
  derivadas de `expanded` llegan al JS como `action` (paridad GTK).
- `nav-*` windows: retención+Storyboard/SplineDoubleKeyFrame —
  `inbox.x` midió 170→180 animando en UIA real (navdemo pop).
- Build verde tras normalización de macros Win32 (FindText/
  GetClassName/GetCurrentTime → undef en elur_host_win.h antes de la
  cadena de headers generados).

### Actualización 2026-11-19 noche (commit 13bfa9a)

- `pinch` emitido en los 4 backends: web (PointerEvents×2, distancia
  relativa+foco medio), android (ScaleGestureDetector), linux
  (GtkGestureZoom), windows (ManipulationDelta·Scale OR con pan).
  **windows pinch compilado en fuente pero SIN build en VM ni gesto
  real** — verificar al recompilar el host.
- linux `multiline` verificado AT-SPI (input con \n llega al JS, swap
  Entry→TextView sin crash, maxlength buffer enforce 50→40 exacto).
- `maxlength` → exact×4 (UTF-16 enforce medido en linux multiline;
  ficha divergence retirada).
- TCK linux 38/38 ×2 corridas del día.
- Resto del bloque §14 sigue pendiente: AutomationPeer (cierra
  selected/expanded/valueText/actions + accessible=false), nav-*
  windows, TCK-UIA runner, shell normativa, sesión gestual UIA.

### Actualización 2026-11-19 — TCK-UIA runner + paridad eventos windows

- `cli/tck-platform-windows.mjs` + `tck-windows-uia.ps1` + job server
  vm-agent: **25/1** en Win11 (único FAIL `TCK-EV-PAN`, gap de input
  inyectado documentado). Reporte:
  `docs/benchmarks/tck-platform-windows-2026-11-20/`.
- Fixes del host que el runner sacó a la luz (todos verificados por
  check): `parseColor` acepta `#rgb`/`#rgba` shorthand (sin ello el
  Border quedaba sin fondo → sin hit-test → sin eventos); `submit`
  emite `{"text":…}` (era `value` — bug de paridad); `press`/
  `longPress` habilitan `IsTapEnabled`/`IsHoldingEnabled` en el host y
  el Border; `key` gana foco programático diferido tras
  `PointerReleased` + fallback de `KeyDown` en la raíz (en XAML
  islands el foco de entrada queda en la raíz aunque el foco lógico
  esté en el nodo); `pan` añade path de ratón por `PointerMoved`;
  `src` de imagen lee paths relativos a stream (UriSource no soporta
  `file://` unpackaged) y asigna `Source` diferido al UI thread tras
  el decode; `label` también nombra el control interno
  (AutomationProperties.Name del Edit — TCK-IME); nav restore ya no
  crashea (`layW/layH=-1`→Width E_INVALIDARG; elemento re-insertado
  estando aún en `Children`→0x800f1000, `Parent` null aunque siga en
  la colección).
- El `relayout` ahora dimensiona `inner`/`border` de contenedores con
  el rect de Yoga — sin ello el peer UIA reportaba bounds nulos
  (Canvas vacío colapsa a 0×0 → `IsOffscreen`).
