## 5. Reactividad, ownership y transacciones (Capa 1)

### 5.1 Modelo de signals — Implementado, paridad verificada

El runtime reactivo es el núcleo DOM-free (`@elurjs/core`): `signal`, `computed`, `effect`, `batch`, `untracked`. Sin VDOM: un cambio de signal emite directamente las ops de los nodos afectados — **O(afectados), no O(árbol)**. Medido: 1–2 ops por cambio de signal; 169 ops en 109 interacciones de estrés.

```ts
const count = signal(0);
const double = computed(() => count.value * 2);

effect(() => {
  // corre síncrono al registrarse, luego en cada cambio de dependencia
  title.value = `Total: ${double.value}`;
});

batch(() => {           // un solo flush aunque muten N signals
  a.value = 1;
  b.value = 2;
});
```

Contratos verificados en QuickJS-ng, Hermes y V8 (<!-- docgen:parity-runs -->82/82<!-- /docgen:parity-runs --> lanes de paridad):

- `effect()` ejecuta síncrono al registrarse — fundamento del modelo transaccional (§5.2).
- `batch()` agrupa notificaciones; los effects disparan una sola vez.
- Los signals son la única reactividad que cruza a los plugins: los plugins nunca reciben signals, reciben valores resueltos — la reactividad muere en el reconciler.

### 5.2 Modelo transaccional: render pass vs update pass — Implementado (ADR-0002)

El Display List opera bajo dos fases con contratos distintos; su ausencia produjo tres de los cuatro bugs estructurales de la Fase 0.5.

- **Render pass (transaccional)**: durante la construcción inicial, los effects se registran pero NO flushean. Todo el árbol (`create-node`, `update-style`, `insert-child`, `attach-event`) se emite como un único frame. Ninguna op de update puede intercalarse.
- **Update pass**: terminado el render, todo cambio de signal emite ops acumuladas que cruzan el bridge una sola vez por frame (`__elurFlush()` en frame boundary).
- **Emit ≠ flush**: el control del flush es responsabilidad exclusiva del reconciler, nunca del effect. Validado: render inicial = 1 flush con 31 ops (1 cruce JNI).

### 5.3 Detach vs destroy — Implementado (ADR-0002)

El Display List distingue explícitamente:

- `remove-child` (opcode 6) = **detach**: el nodo y su estado sobreviven; un `insert-child` posterior lo re-adjunta. Base de show/hide y del reciclaje de listas.
- `delete-node` (opcode 8) = **destroy**: el nodo y sus recursos se liberan; re-insertar exige un `create-node` nuevo. Al procesar `delete-node` se limpian **todos** los índices auxiliares, incluidos los inversos (`yogaToNodeId`) — regla derivada de un leak real, verificada: 2 rondas de 10K interacciones con creación/destrucción real → baseline estable.

Ningún emisor puede crear un nodo que ya existe; ningún backend puede asumir que `remove-child` libera.

### 5.4 Ownership y recursos — Implementado

- Todo handle nativo (host objects, regiones CESM, runners de worklets, handles de animación) pertenece a un scope; `dispose`/`release` libera de forma determinista.
- El teardown completo (`unmount`, `session_reset`, `release-all`) está implementado y cubierto por tests de lifecycle.
- Concurrencia estructurada en medición: commands con `timeoutMs` declarado el host rechaza con `timeout`; la cancelación estructurada total (AbortSignal propagado a commands) es **diferido con trigger** — anotado en `docs/PENDIENTES.md`.

## 6. Reconciliación, identidad y reciclaje

### 6.1 El Reconciler único — Implementado (ADR-0003)

`src/reconciler/` es la fuente única en TypeScript: recorre el IR, suscribe los bindings a signals y emite ops del Display List. Web lo importa directamente; Android lo transpila vía `gen-reconciler.mjs` (bun build + imports a `globalThis`). Los backends son aplicadores puros de ops — portar a una plataforma nueva = implementar los ~24 aplicadores de opcode, nunca re-implementar la reactividad.

Reglas:

1. Un solo reconciler para todos los backends — los bugs de reconciliación se arreglan una vez.
2. El Reconciler es DOM-free — corre en QuickJS-ng, Hermes y V8 sin modificación (paridad verificada).
3. El árbol del Reconciler es la única fuente de verdad del orden de hijos; el árbol de vistas del SO es un espejo derivado.
4. Las posiciones calculadas por Yoga se aplican **dentro** del sistema de layout del SO (márgenes/frames de layout), nunca como traslaciones visuales — `translationX/Y` sobreviven a `layout()` pero se desincronizan del rect que Yoga recalcula en la siguiente pasada: el desplazamiento seguiría aplicado sobre una caja que ya no significa lo mismo. La excepción declarada es el ajuste post-layout conducido por el host — `sticky` (ADR-0150) y `transform` (ADR-0038) son traslaciones *visuales* deliberadas sobre rects correctos, no posiciones de layout.
5. El Reconciler no conoce plataformas — solo emite ops.

### 6.2 Keyed diff — Implementado

Listas keyed con `keyFn` + `renderItem` template. El diff usa índices relativos y LIS para permutaciones: add/remove/shuffle con ops mínimas sobre 1000 items (52 tests vitest + parity).

**Incidente U02 cerrado con gate permanente** (auditoría): el reorder nativo emitía índices inválidos (73/300 permutaciones de stress en orden erróneo, 2025-09). Corregido con `set-list-template`/`list-splice`/`list-move`/`reset-node` (ADR-0054/0057/0060/0062) y **verificación permanente**: `tests/unit/test-native-list.test.ts` corre 500 permutaciones seeded LCG (mismo corpus en los 3 motores) y `tests/bench/bench.js` aplica cada op emitida a un shadow del orden del modelo — divergencia → `BENCH-FAIL`, la corrida no produce muestra. No es deuda abierta: es un gate que corre en cada CI.

### 6.3 Reciclaje — Implementado

- **Web**: diff keyed sobre DOM real.
- **Android nativo**: dos caminos — (a) vistas del SO para nodos normales, con pooling; (b) `ElurListView` con RecyclerView para listas nativas host-side: plantilla de fila declarada una vez (`set-list-template`, opcode 18), datos como `{key, fields}` (`set-list-items`/`list-splice`/`list-update`/`list-move`, opcodes 19–22), `reset-node` (opcode 23) resetea estado efímero en rebind del pool.
- Virtualización medida: 21 views máximo para 1000 items lógicos; 0.02 % jank en ARM real.

### 6.4 El dial de render policy — Implementado

Cada componente declara `renderPolicy`:

| Política | Comportamiento |
| --- | --- |
| `auto` (default) | El backend decide: vistas del SO para componentes con integración nativa crítica (input, scroll, listas); el resto por el camino más eficiente. Registra el motivo de la elección. |
| `custom` | Fuerza el renderer propio (camino Skia): máxima consistencia visual y paridad de píxeles. **Estado**: `canvas` con `renderPolicy:"custom"` pinta por `libelur-skia.so` raster (ADR-0123) — flat-pool JNI del draw-list completo, capability `skia` por presencia, degradación a views con warn; verificado píxel-equivalente on-device. El renderer Skia del **árbol completo** sigue sin existir — la promoción exige el gate de §19.3. |
| `native` | Fuerza vista del SO: máxima integración (autofill, IME, accesibilidad, a11y de plataforma). |

El dial se aplica a todos los nodos; `custom` nunca significa «el camino JS» — ese es el fallback interno de `auto`/`native`.

**Vocabulario `canvas` (`CanvasCmd`, ADR-0020)**: el elemento `canvas` recibe una lista serializable de comandos por `update-props` (JSON — no requiere cambio de ABI) con replay 1:1 en `CanvasRenderingContext2D` (web), `android.graphics.Canvas` (vistas) y Skia (opt-in). Contrato: cada comando lleva su pintura (`fill`/`stroke`/`lineWidth`) — sin estado ambiente entre comandos, replay determinista; `save`/`restore` y transforms sí mutan el contexto (son la forma de componer transformaciones sin exponer matrices):

`clear` (fondo) · `rect` (+`radius`) · `circle` · `line` · `path` (`d` = SVG path data) · `text` (+`font`/`align`) · `save`/`restore` · `translate` · `rotate` (grados) · `scale`.

### 6.5 Platform views como composición — Implementado

Los `platform-view` son nodos del IR creados solo vía `definePlatformView` de un módulo (regla: el IR no crece con el ecosistema — el vocabulario de Capa 0 permanece cerrado). El backend resuelve la vista vía `NativeRegistry.getViewFactory(module, view)`; los backends no conocen plugins.

Reglas de props por frame: cero mensajes sueltos; solo props que cambiaron (el diff ocurre en JS); props serializables (sin funciones — para eso están los Host Objects); orden garantizado dentro del frame.

**Restricciones de composición** (cuando convivan con el renderer propio): sin rotaciones ni skew sobre vistas del SO, sin clip no-rectangular, z-order simple siempre sobre la superficie de su región, opacidad completa sobre contenido Skia. Cubren la práctica totalidad de usos reales.

## 7. Protocolo de host: Display List, transporte, eventos y capacidades

### 7.1 El Display List — Implementado (DL_ABI_VERSION 11)

El Display List es el lote de comandos de mutación de UI que se acumula durante un frame y cruza el bridge una sola vez. Es imperativo, efímero y backend-agnostic — el «CÓMO» frente al «QUÉ» declarativo del IR.

**Formato binario** (default desde ADR-0008; JSON queda solo como formato de debug/tooling):

```text
header:  magic 'EL'(2) + abiVersion(1) + flags(1) + i32 frame + i32 opCount  = 12 bytes
ops:     cada op = u8 opcode + payload por opcode
strings: str16 (u16 len + UTF-8 bytes)
props:   str16 key + u8 tag + payload tipado
```

El decoder rechaza `abiVersion` mismatch — fail-loud, nunca parseo optimista. Resultados medidos en v4.1 y vigentes: parse nativo 16–50× más rápido que `JSONObject`; ~46 % más pequeño que JSON; 200 ops en 4.8 ms.

**ABI 10 (ADR-0120)** — el pipeline migró a unidades lógicas de punta a punta: viewport y rects viajan en dp/pt lógicos, `YGConfigSetPointScaleFactor(ρ)` redondea los bordes absolutos al grid de píxel dentro de Yoga, y `applyLayout` convierte una sola vez en el host. Elimina el redondeo doble estilo-por-estilo y la divergencia px vs dp entre plataformas. Verificado on-device (API 35, ρ=2.625): cada coordenada emitida es múltiplo exacto de 1/ρ. <!-- docgen:skip -->

**Vocabulario de ops (ABI 11)** — 24 opcodes en seis familias: árbol (1–8: crear, texto, estilo tipado, props JSON, insertar/quitar/mover hijo con `index` = orden de pintado, destruir), eventos (9–10: `attach-event` con clase discrete/continuous y payload de contexto), navegación (11–13: `nav-*` con `transition` y estado autoritativo del stack), superficies (14–16 platform views, 17 `layout` — interna del host: la produce su motor de layout, el JS nunca la emite), lista nativa (18–23, scope `component`) y semántica (24). La tabla con el payload exacto de cada op y su ADR se genera de `WIRE_OPS` en el Apéndice E.2 — no hay otra copia.

**Regla de admisión del vocabulario (ADR-0145, v5.3)** — el crecimiento de ops por-componente queda acotado por contrato, no por convención. Cada entrada de `WIRE_OPS` declara metadata de admisión en el propio esquema (`src/transport/wireSchema.ts`, fuente canónica): `adr` de procedencia, `scope` (`core` | `component`) y `justification` obligatoria para las de scope component. Las 6 ops dedicadas a lista nativa/pool (18–23) están `scope:"component"` con justificación explícita; el resto es `core`. `cli/gen-wire-codec.mjs` valida la metadata antes de emitir — una op nueva sin ADR resoluble, sin justificación o fuera del set cerrado de component-ops rompe el codegen (y con él `gen:all`/CI); la metadata es del esquema, no viaja en el wire (byte-idéntico, sin bump de ABI). La norma: configuración por nodo viaja por los canales genéricos (`update-props` JSON, `update-style`, `update-semantics`, `platform-view`, delegados `layout`, worklets); una op dedicada solo se justifica cuando el host debe actuar estructuralmente (orden de hijos, pooling, view-holding, navegación).

### 7.2 Batching por frame boundary — Implementado

El flush ocurre en el frame boundary, no en el evento. Contrato del backend (agnóstico al runtime y target): `scheduleFrame()` registra el callback del próximo frame; `flushPending()` llama `__elurFlush()` y aplica las ops; `notifyHandlerCalled()` marca pending y schedulea el frame. Mapeo: Android = `Choreographer.postFrameCallback`; Web = `requestAnimationFrame`.

Evidencia: 3 keystrokes consecutivos → 1 flush con 6 ops en 146 bytes. Regla dura: el transporte es reemplazable; el contrato de ops no.

**Incidente U09 cerrado** (ADR-0064): el escape de overflow a 8192 ops era una puerta trasera sobre el backpressure — `emit()` publicaba aunque el consumidor estuviera detenido. Hoy `flush()` es la única puerta de admisión (frame, pull nativo, `resume()` y acks convergen ahí), `MAX_IN_FLIGHT = 4` commits sin confirmar difieren sin perder trabajo, y `HARD_PENDING = 65536` es cota dura con fallo explícito (`overflowFailed++` + sesión a `closing`). `list-update` coalescible por `(id,key)` latest-wins.

### 7.3 Transporte — Implementado

- **Binario por JNI** es el default móvil (codificador en `src/transport/`, decoders Kotlin en `targets/android` para ambos motores).
- **Encode UTF-8 en JS** sin `TextEncoder` (prohibido en embebido): implementado manualmente; medido 3.6× más lento que `JSON.stringify` en el peor caso — aceptado; el encoder nativo por Host Object queda como optimización diferida (el transporte binario ya es suficiente a la escala medida).
- **Codec binario de payloads** (ADR-0106): opt-in por capability `elur.binary-codec`. Payload LE con 7 tags (IEEE-754 completo: NaN, ±∞, ±0, subnormales — sin `DataView`) que viaja por un ring CESM creado bajo demanda con el ctl `cesm.create`; marcador `{$bin, len}` en el canal de comandos; replies request-scoped. Espejo Kotlin `BinaryCodec.kt`. 23 asserts de paridad.
- **Codecs wire generados desde esquema** (ADR-0119): `src/transport/wireSchema.ts` es la tabla canónica op→campos; el encoder TS la interpreta en runtime y `cli/gen-wire-codec.mjs` compila `dlOps.inc` (emit C++ compartido por los encoders qjs/jsi) + `DlOpsDecode.kt` (readers del decoder). Verificado byte-exacto: corpus vitest + `DlDecoderTest` JVM + `ENC-PARITY PASS` 1006B/30ops en QuickJS y Hermes on-device. Los encoders ya no se escriben a mano por consumidor.
- **Wire corpus**: `tests/wire/` + `gen-wire-corpus.mjs` congelan vectores byte-exactos por ABI — 24/24 casos verificados byte a byte en ambos motores. Property tests con fast-check (arbitrarios derivados del propio `wireSchema`, decoder espejo) detectaron un overflow silencioso de `str16`/navState — ahora fail-fast en los 3 encoders.

### 7.4 Canal de eventos y comandos de módulos

El bridge multiplexa sobre el mismo transporte: ops del Display List (unidireccional JS→host), eventos (host→JS: el host llama `__elurCallHandler(name)` o `__elurCallHandlerWithString(name, payload)` con el envelope de §4.4 o un canal reservado `__elur_*`), y el canal de control de módulos `__elur_module_ctl` (handshake `hello`, `invoke`, `subscribe`/`unsubscribe`, `release-all`, `session_reset`, `cesm.create`; respuestas por `__elur_module_result`, eventos por `__elur_module_event`). La superficie completa — métodos, canales, globals y obligaciones de orden y entorno — es el Apéndice I, generado de `hostAbi.ts`; el protocolo de módulos, el Apéndice F.

### 7.5 Política de compatibilidad entre contratos — Implementado

Los contratos versionados resuelven su combinación bundle↔host de forma explícita — nunca degradación silenciosa:

| Combinación | Regla |
| --- | --- |
| `IR_VERSION` bundle ≠ host | Rechazo estricto en mount — el IR es dato; un host que no entiende un campo lo interpretaría mal. |
| `DL_ABI_VERSION` ops vs decoder | El decoder valida la cabecera del blob; opcode desconocido = error de protocolo (fail-fast en los 3 encoders), no skip. |
| `def.abiVersion` ≠ `hello.moduleAbi` | Error explícito en mount (`NATIVE_ABI_VERSION` 7) — el módulo declara el ABI que fue compilado contra. |
| Bundle nuevo + host viejo | Falla en el primer contrato que difiera — las mismas reglas aplican en ambas direcciones. |
| Capability no anunciada por el host | El feature simplemente no existe: la app lo detecta por `hello.capabilities` / sentinel `unavailable` — nunca se asume. |
| Op semántico desconocido (`SEMANTICS_VERSION` 3) | El host aplica el subconjunto que conoce — la semántica es aditiva por diseño. |
| `STATE_SNAPSHOT_VERSION`/`NAV_STATE_VERSION` fuera de `[MIN, CURRENT]` | Snapshot/payload descartado **con log** y cold boot (ADR-0151): ventana restaurable — v más nueva = downgrade, v < MIN = formato ilegible; un update OTA que mata el proceso ya no pierde el estado en silencio. |

Regla general: **versión de contrato = bump + ADR obligatorios**; el upgrade del host y del bundle son independientes pero el primero que detecta el mismatch lo reporta. Para snapshots la regla se afina (ADR-0151): campos **aditivos** viajan sin bump (los readers toleran el campo en ambos sentidos); el bump marca ruptura y fija el nuevo piso `MIN` restaurable.

## 8. Protocolos de interacción: listas, texto/IME, gestos y foco

### 8.1 Listas y viewport — Implementado (ADR-0054/0057)

Dos mecanismos conviven, elegidos por el backend según política:

- **Lista reconciliada** (JS-side): nodos IR normales dentro de `scroll-view`/`list` — diff keyed, virtualización propia del backend.
- **Lista nativa host-side** (`ElurListView` → RecyclerView): la plantilla de fila se declara como IR (`set-list-template`) una vez; los datos fluyen como registros `{key, fields}` (`set-list-items`, `list-splice`, `list-update`, `list-move`); eventos de fila entran con `data.key` mergeado en el envelope (el attach declara `{"key"}` del item); `reset-node` limpia estado efímero en rebind del pool.

Evidencia: 1000 items, 20–29 visibles, 300 offsets, 5400 frames medidos; scroll 0.02 % jank, P99 14–21 ms.

**Yoga por view-holder** (ADR-0121): el mini-flex interno de `ElurListView` quedó eliminado — cada holder lleva su propio árbol Yoga compartiendo `g_config` (unidades lógicas + PointScaleFactor), `YogaRowScope` posiciona por rects y las hojas miden vía `ElurRowYoga.measureRowNode` en contexto marcado (hilo UI). La medida de `TextView` en fila usa la misma matemática `lineCount × lineHeight × textSize` del path off-UI (ADR-0140). On-device (Pixel_7): geometría exacta, recycling, 56 fps con 600 items.

**Plantillas `ui`` para filas** (ADR-0138): `repeat({template})` declara la fila como `ui`` en vez de campos planos — `row.*` marca subnodos bindables (`kind:"field"`) y la plantilla se materializa como `set-list-template`. La app escribe la fila igual que cualquier fragmento de UI.

### 8.2 Text input y composición IME — Implementado (ADR-0109)

El estado editable pertenece al host (regla 9). El protocolo `src/backends/textInputProtocol.ts` (DOM-free, mismo archivo para ambos backends) define:

- Evento `composition {phase: start|update|end, text}` del vocabulario de eventos (introducido en EVENT_CONTRACT_VERSION 2): `start` abre el tramo provisional, `update` lo refresca, `end` lo confirma. <!-- docgen:skip -->
- **Deferral de escrituras programáticas**: durante `start..end`, los writes de `value`/`selection` provenientes de JS se difieren — el host no pisa la composición IME en curso. Web usa `InputEvent.isComposing`; Android usa `SPAN_COMPOSING` + watcher compartido.
- `input {text, composing}` siempre informa si el texto es provisional — la app decide.
- Flujo bidireccional medido: native → JS → native en 0.4–1.0 ms por keystroke; verificado con IME real en dispositivo.

### 8.3 Gestos — Implementado

`src/animations/gestureWorklets.ts`: worklets de gesto enlazados a nodos (`uiGestureAdd`/`uiGestureDrop`), `swipeDismiss(opts)` para dismiss por arrastre, y eventos continuos elegibles para consumo en el hilo de UI sin cruzar al hilo JS. Back gesture nativo de Android verificado en dispositivo físico (predictive back + edge swipe); `attachSwipeBack` provee el gesto de borde en web SPA (pointer events sobre el shell, con parallax de la pantalla detachada — ADR-0013); en Linux el mismo contrato lo ejecuta `GtkGestureDrag` en el shell con preview síncrono (ADR-0013 §6).

### 8.4 Foco — Implementado con límites

Focus/blur como eventos del vocabulario con envelope; foco nativo integrado en text-input y navegación (DPAD verificado en device); restauración declarativa del foco por entry tras remount y en pop-back (ADR-0149). **Diferido**: focus traps (contención en diálogos/overlays) — registrado en `docs/PENDIENTES.md`.

## 9. Layout, texto y entorno adaptativo (Capa 5)

### 9.1 Yoga vendored 3.2.1 — Implementado (ADR-0110)

El layout portable se resuelve con Yoga (motor Flexbox de Meta, C++). Estado actual:

- **Versión**: `targets/android/app/src/main/cpp/yoga/` = **upstream v3.2.1 puro** — 74/74 archivos idénticos a `facebook/yoga@v3.2.1` (verificado por `diff -r`), sin fork ni parches. Bump desde 2.0.1 ejecutado en ADR-0110.
- **Compilación**: C++20 (requerido de verdad — `enums/YogaEnums.h` usa `concept` y `<bit>`); glob recursivo en CMake por la nueva estructura de subdirectorios (`algorithm/`, `node/`, `style/`…).
- **`YGConfigSetErrata(YGErrataNone)` explícito** en bridge y oráculo — el default 3.2.1 ya es W3C, pero fijarlo blinda el contrato ante cambios de default upstream.
- **`YGConfigSetPointScaleFactor(ρ)`** (ADR-0120): con el pipeline en unidades lógicas, Yoga redondea los bordes absolutos al grid de píxel del dispositivo — el snapping es matemática del motor, no post-proceso.
- **Cambio de API absorbido**: `YGMeasureFunc` recibe `YGNodeConstRef` en 3.x — único cambio del wrapper `elurYoga.cpp`.

### 9.2 Perfil de layout L1 y doble oráculo — Implementado, verificado (ADR-0107/0127/0144)

El contrato portable no es «todo Yoga» sino el **perfil L1**: subconjunto estricto de Flexbox certificado contra dos oráculos.

- **Oráculo nativo**: `native/layout-oracle/` — binario CMake host-side que linka **el mismo Yoga vendored que shipa en Android** (no un npm paralelo). `cli/layout-oracle.mjs` corre el corpus y compara.
- **Oráculo Chromium** (ADR-0144): `cli/layout-oracle-web.mjs` ejecuta cada caso como flexbox CSS real en Chromium y compara contra los mismos `expect` — certifica que el corpus codifica semántica de browser donde aplica. Las divergencias Yoga↔CSS legítimas viven documentadas en `tests/layout/corpus/web-divergences.json` con razón por caso; una divergencia nueva rompe CI. Estado: **24/31 convergentes, 7 divergencias conocidas documentadas** (`align-content:stretch` reparte líneas en CSS vs Yoga apila; `aspect-ratio` CSS es preferred-ratio que cede ante min/max/stretch; `flex-shrink` por defecto; padding anidado con flex).
- **Presupuesto de divergencias** (ADR-0146, v5.3): las divergencias web↔nativo viven en tres fuentes — el corpus geométrico (`web-divergences.json`), las matrices de capacidad (`PROPS_CAPABILITY`/`EVENTS_CAPABILITY`, campo `divergence` en entradas `approx`/`no`) y la sección `structural` de `tests/divergences/manifest.json`. Cada una lleva ficha `{class, adr, note}` con clase `normativa` | `aproximacion` | `bug-aceptado`. `cli/check-divergences.mjs` las cuenta por clase y falla en CI (`core`) si se supera el presupuesto del manifiesto — `aproximacion: 21` congelado, `bug-aceptado: 0`, normativa sin tope; `--report` corre en android-parity nightly. Conteo actual: 26 (5 normativas — incl. `page.data.ts` server-only y la salida SSR web-only de ADR-0036/0019 — y 21 aproximaciones). Subir el presupuesto exige editar el manifiesto en el mismo PR — rastro en el diff.
- **El backend web aplica L1** (ADR-0127): `ELUR_BASE_CSS` inyectada por SSR/SPA/hidratación (reset UA, `min-width/height:0`, `box-sizing:border-box`, `border:0 solid`, placeholder, foco, `color-scheme`); el reconciler expande el shorthand `flex`.
- **Corpus**: `tests/layout/corpus/` — 31 casos con tolerancia 0.5 pt: direction, flexDirection, wrap, justify/align, grow/shrink/basis, %, margins/padding, gap, position absolute, min/max, aspectRatio (incl. clamps), boxSizing, edges lógicos RTL, `display:contents`, `position:static`, baseline, bordes por edge.
- **Resultado**: **31/31 sobre Yoga 3.2.1** — la semántica L1 certificada es idéntica entre 2.0.1 y 3.2.1; el oráculo avaló el bump sin divergencia.
- **Divergencia normativa documentada**: Elur fija `flexShrink = 0` por defecto (CSS dice 1) — decisión explícita, no bug.

### 9.3 Capacidades Yoga 3.2.1 adoptadas — Implementado (ADR-0118/0120)

Las capacidades del engine que v5.0 listaba como diferidas ya están en el vocabulario L1 y certificadas por el corpus:

- `alignContent`, `aspectRatio` (unitless — el ratio no se multiplica por densidad), `boxSizing`, `direction` (RTL real), `position:static`, `display:contents` (Android: bounds = bbox de hijas, vista transparente — aproximación documentada), edges lógicos Inline/Block en padding/margin/inset, `border*Width` por edge (reserva Yoga; el stroke visual es uniforme por ahora) y baseline callback (`baselineLeaf` → `baselineNode` con StaticLayout off-UI).
- **`PointScaleFactor`** (ADR-0120): pipeline completo en unidades lógicas — viewport ÷density, estilos sin escalar, `YGConfigSetPointScaleFactor(ρ)` redondea bordes al grid, op `layout` viaja lógico, `applyLayout` convierte. On-device (ρ=2.625): cada coordenada es múltiplo exacto de 1/ρ.
- Vocabulario en `StyleKey`/ENUMS/dims/`STRICT_FLEXBOX_KEYS`; web recibe camelCase→CSS. Corpus `yoga-3-2-features.json` + aspect-ratio — 31/31 oráculo. On-device: RTL+padding lógico, contents con hijas dibujadas, static vs relative, baseline 67.0, aspectRatio 105×53.

**No adoptadas**: `space-evenly` y propiedades restantes sin consumidor — se incorporan por ADR + bump + re-run del oráculo doble.

### 9.4 Fuera del perfil L1 — Delegados implementados, resto honesto

**Delegado de layout por subárbol** (ADR-0122): la prop `layout` (StyleKey, viaja por `update-style` — el árbol es JsThread-confined) marca un nodo; como Yoga 3.2.1 prohíbe measure func con hijos, el delegado corre post-pasada — `customMeasure` fija dims auto (SetWidth/Height + recálculo) y `customLayout` sustituye los rects de los hijos directos vía `g_customRects`. `layoutParams` es prop portable (web la ignora explícitamente). Dos delegados built-in verificados:

- **`masonry`** (referencia, greedy por columna): on-device — columnas 487px+gap21, box auto = columna más alta, tail bajo el box.
- **`grid`** (`columns`/`gap`): certifica que el mecanismo generaliza — on-device 3 cols × 321 px, filas al máximo de sus hijas. Grid completo CSS queda diferido: la evaluación Taffy (ADR-0124, PoC en `tests/layout/taffy-poc`) midió fr/spans/auto-placement con paridad al delegado — la adopción natural es como delegado built-in tras `layout:"grid"` cuando un consumidor lo exija.

**Diferido/excluido**: `inline` sigue fuera del modelo de **cajas** — los spans de estilo ya existen como prop `spans` sobre el texto (ADR-0147, §9.5), pero el contenido mixto inline (chips/imágenes dentro del flujo del párrafo) requiere motor de texto con line-breaking (Skia Paragraph o TextLayout) y queda diferido. `flow` queda cubierto por `wrap` + delegados. `sticky` se implementó en v5.4 como prop `update-props` (ADR-0150): resultó ser ajuste visual post-layout — igual que `transform`, no mueve siblings ni necesita que Yoga conozca el offset de scroll — web aplica `position:sticky` nativa y Android traslada el hijo por tick de scroll con clamp a su containing block.

### 9.5 Texto y medida — Implementado, verificado en paridad

- Medida de texto vía measure function de Yoga: el host mide con la métrica real de plataforma (`TEXT_MEASURE_KEYS` en el renderer; web usa medición DOM).
- **Medida fuera del hilo UI** (ADR-0116): las hojas `TextView`/`Button` se miden en el JsThread con `PrecomputedTextCompat` + `StaticLayout` — `EditText`, imagen y controles quedan en el latch UI. On-device: 34/39 medidas off-UI, 0 timeouts.
- **`lineHeight` unitless = caja CSS exacta** (ADR-0140): `setLineSpacing(0, N)` multiplicaba métricas naturales de fuente (~1.16–1.35em) — no equivale a CSS `line-height:N` (= `N × fontSize` exacto). El host guarda el `lh` declarado por vista (`R.id.elur_line_height`), aplica `setLineSpacing(lh × textSize, 0)` + `includeFontPadding=false`, y la medida con `lh` declarado devuelve `lineCount × lh × textSize` + padding (el `StaticLayout` sigue resolviendo wraps y anchos — su extent de última línea nunca iguala `N × fontSize`). `measureKey` incluye spacing/padding; `EditText` entra en el path off-UI; `ElurFontScale` re-resuelve el px tras cambio de config. El mismo cálculo corre en `measureRowNode` para `TextView` dentro de filas de lista. Resultado en Mareas: divergencia tipográfica dominante eliminada (121 → 0 divergentes tras la tolerancia por clase de nodo, §17.4).
- **Registro de fuentes** (ADR-0135): `elur.app.json` `fonts[]` (+ fuentes declaradas por plugins) → `assets/fonts/` + `fonts.json` + `ElurFontRegistry` en Android (stack por vista: familia × peso × cursiva); web sirve `/_elur/fonts/` con `@font-face` en SSR. Mareas registra DejaVu Serif/Mono en ambos targets — mismo TTF, mismas métricas: requisito de la paridad tipográfica.
- **`spans` — texto enriquecido inline** (ADR-0147, v5.3): prop serializable en nodos `text` con rangos UTF-16 `{start, end, style, href}` — solapamiento solo por anidación (el DOM no expresa rangos parcialmente solapados); `style` es subset tipográfico (`TEXT_SPAN_STYLE_KEYS`). Viaja por `update-props` (sin cambio de ABI ni IR — prop aditiva, precedente `stateStyle`/`href`). El reconciler valida la forma (`validateTextSpans`, todo-o-nada con warn) y los backends clampean al texto vigente (un binding puede ser más corto que los rangos). Web materializa `<span>`/`<a>` inline; SSR serializa el mismo árbol por `spanTree` compartido (hidratación sin divergencia de markup); Android aplica `SpannableStringBuilder` (`StyleSpan`/`AbsoluteSizeSpan`/`TypefaceSpan` vía `ElurFontRegistry`/`SpanLetterSpacing`/`ClickableSpan` → handler interno `__elur_span_href` con el split interna/externa de ADR-0133). La medida off-UI no cambia de path — `PrecomputedTextCompat` acepta `Spanned` y `measureKey` incluye la identidad de los spans. `text-input`/`EditText` ignora la prop (conflicto con composición IME). **Límite declarado (fase 2, diferida)**: contenido mixto inline — chips/imágenes dentro del flujo — y shaping completo por superficie `custom` quedan fuera; el diseño previsto es una hoja medida por motor de texto vía `measureLeaf`, no un delegado de rects.
- Workaround normativo (vigente desde 2.0.1, verificado en 3.2.1): `flexGrow` en nodos con measure function no expande — envolver el texto en un container con `flexGrow: 1`.
- Fuentes custom, RTL y font scale verificados en dispositivo.
- `yoga.dirty()` queda prohibido (aborta SIGABRT con nodos sin layout previo — `calculateLayout` recalcula el árbol completo; sync incremental O(changed) funciona sin él).

### 9.6 Entorno adaptativo, tema e i18n — Implementado (ADR-0132/0134/0136)

- **Densidad**: pipeline en unidades lógicas con `PointScaleFactor` (ADR-0120) — el JS trabaja en dp/pt y el grid de píxel lo resuelve el motor.
- **`createTheme` + `systemColorScheme`** (ADR-0132): tokens tipados por signals (`theme.tokens.color.*` = `Signal<string>`), modos `system`/claro/oscuro explícitos, `persist` sobre el store kv ambient. Web: `matchMedia("(prefers-color-scheme)")` alimenta el esquema del sistema; Android: `uiMode` + re-seed `__elur_scheme` en config change. SSR resuelve el esquema por request vía cookie/`Sec-CH-Prefers-Color-Scheme` y publica `data-elur-scheme` en `<html>` — sin flash de tema (ADR-0142, §13).
- **`persisted()`** (ADR-0134): `signal` respaldado por el kv ambient — escribe bajo suscripción, hidrata al resolver el módulo; cero wiring manual en la app.
- **`clock()`** (ADR-0134): signal de reloj perezoso — arma el `setInterval` al suscribirse y lo desarma al quedar sin suscriptores; SSR lo dispone con el reconciler. Los timers embebidos (`setTimer`/`__elur_timer`) pausan en `suspended` y cancelan en `close`.
- **i18n con zonas/DST** (ADR-0136): `DateOpts.zone` con tabla de transiciones **generada desde la TZif de la base IANA** (`cli/gen-zones.mjs` → `zones.gen.ts`, 2544 transiciones reales 1970→2100 con extensión POSIX; `ZONE_TZDATA_VERSION` identifica la base usada) — ya no reglas evaluadas a mano: la historia pre-regla-vigente también es exacta; precedencia `tzOffsetMinutes` > `zone` > host; `locale` y `hostInfo` son signals reactivos — cambiar idioma/hora re-renderiza solo lo dependiente; `createI18nSync` para SSR determinista.
- **Safe-area/insets** vía viewport; RTL verificado en dispositivo.

## 10. Movimiento y transiciones (Capa 6)

### 10.1 Arquitectura de worklets — Implementado (ADR-0087/0090)

Los worklets corren en **dos runners**:

- **`MainThreadRunner`**: ejecuta en el contexto JS principal — siempre disponible.
- **`UIThreadRunner`**: segundo contexto **QuickJS-ng en el hilo de UI de Android** — ejecuta worklets elegibles sin cruzar al hilo JS por frame.

```ts
const fade = worklet((p) => {
  'worklet';
  opacity.value = 1 - p;
  translateX.value = p * 120;
});
```

**Capturas validadas en build** (ADR-0090): los worklets se serializan a **specs validadas** — la captura es de datos serializables + whitelist explícita del compositor, no `fn.toString()` genérico (ese modelo de v4.1 quedó reemplazado). `captureCheck.ts` emite warnings en dev por capturas no serializables; worklets inelegibles caen al `MainThreadRunner` automáticamente.

**Registro de nombres de signal** (`src/ir/signal-names.ts`): correlación global WeakMap signal→nombre que cruza bundles (el worklet compilado aparte referencia la misma signal que el template) — sin él, la captura de un worklet y el binding del `ui`` ` divergirían al minificar.

**Lanes de worklet conducidos por el host** (ADR-0087): además del `animate` iniciado por JS, el `UIThreadRunner` consume specs con drivers nativos — `list.scrollFx` declara un worklet evaluado por el offset del RecyclerView (signal `__scroll_<nodeId>`, sin despertar el JsThread) y `list.rowFx` se evalúa **síncrono dentro del `onBindViewHolder`**: la fila nace ya transformada, sin frame de espera. El reconciler registra al montar el nodo y retira al destruir/reciclar.

### 10.2 API de animación — Implementado

- `animate(wk, timing)` → `AnimationHandle` (cancel/pause).
- `withSpring(...)`: física de muelle.
- `withSequence(...)` / `withRepeat(...)`: composición — dos formas sobre el mismo contrato (ADR-0089): `runner.sequence` serializa TODA la secuencia como spec `kind:"seq"` (los tramos avanzan en el contexto UI sin saltos al JsThread) vs encadenamiento JS por `finished`.
- `toWorkletSpec(wk, timing)`: serialización para transporte al runner UI.
- Binding UI-thread: `uiBindAdd`/`uiBindDrop` (signals↔nodos en el compositor), `UI_STYLE_KEYS` (propiedades elegibles para el hilo UI: transform/opacity — las que no requieren layout).
- `coalesceContinuous`: coalescing de eventos continuos por frame para consumo de worklets.

### 10.3 Sincronización de estado JS↔UI — Implementado

Los worklets de UI consumen estado compartido vía CESM (§14.6): el UIThreadRunner attach regiones CESM para leer el último valor de signals/eventos continuos sin mensajes por frame. Ciclo de vida con tombstones: un worklet disponido nunca escribe en signals muertos; `session_reset` drena el runner.

### 10.4 Gestos y transiciones — Implementado con límites

- Gestos: `uiGestureAdd`, `swipeDismiss` (§8.3).
- Transiciones de navegación: `TransitionSpec`/`TransitionCode` (`System`/`None`/`Custom`) en el Display List; swipe-back y predictive back verificados en device.
- **Diferido** (ADR-0013 reservado): transiciones custom de pantalla completas con worklets interpolando el gesto de back — infraestructura presente, feature de pantalla no cerrada.
- **Web**: WAAPI nativa del navegador para animaciones declarativas (acelerada por compositor) — el backend DOM emite Web Animations API.

### 10.5 Objetivo de rendimiento

60/120 fps estables en animaciones declarativas sin cruzar el bridge por frame. **Nota honesta**: 120 Hz efectivo quedó sin verificar — el dispositivo de pruebas rechazó la solicitud de refresh rate alto (registrado en §22 como evidencia pendiente).
