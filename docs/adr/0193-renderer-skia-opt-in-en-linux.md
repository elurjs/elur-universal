# ADR-0193 — Renderer Skia opt-in en Linux (fases 0-1 de `skia-renderer-arbol`)

Fecha: 2026-10-17 · Estado: aceptado (fase 0) · actualizado a fase 1: 2026-10-17

## Contexto

`docs/propuestas/skia-renderer-arbol.md` diseña el carril opt-in donde
el host pinta el árbol completo con Skia en vez de componer vistas
nativas. La propuesta exige: **Platform Views queda como renderer
default en todos los targets**, Skia se pide explícitamente por el
desarrollador, el mismo DL ABI alimenta ambos aplicadores (cero
cambios en IR/reconciler/JS), y la capacidad se detecta por presencia
de la librería con degradación advertida — nunca silencio.

Linux era el carril natural de arranque: iteración local completa
(compila en la máquina de desarrollo), verificación ya montada
(Xephyr + sonda AT-SPI + TCK 36/36 de carril base) y oráculo visual
inmediato contra el path GTK.

## Decisión

### Piezas

- **`native/skia-tree/`** — `SkiaTree`: modelo de nodos espejo del DL
  (`create/set-props/set-style/insert/remove/move/delete`), walk de
  pintura sobre `SkCanvas` (bg/borde-radius/opacidad saveLayer/
  transforms), medida de texto por `SkFont`, hit-test para `press`.
  Regla del repo respetada: **cero headers de SO/JS/engine** — los
  rects los inyecta el espejo Yoga ya existente (`native/layout`,
  ADR-0174) vía `RectSink`; el `FontMgr` se inyecta desde el target.
  Es el mismo código que consumirán Android/iOS/Windows cuando lleguen.
- **`targets/linux/src/elur_skia_app.{h,cpp}`** — `SkiaApplicator`:
  mismo walk `JSValue`→ops que el aplicador views (paridad de
  protocolo, mismas claves de op), `GtkDrawingArea` como superficie
  (pintura raster por `draw_func`, snapshot directo a PNG para
  `--shot`), fuentes por `SkFontMgr_New_FontConfig` **sobre el
  `FcConfig` del proceso** (`FcConfigGetCurrent`+Reference — con
  config nueva las caras del bundle registradas por
  `registerBundleFonts` serían invisibles) y alias declarada→real por
  `elur::fonts::resolveStack` — el mismo punto de resolución que usa
  el path Pango.
- **`targets/linux/src/elur_renderer.h`** — costura `HostRenderer`
  (init/shutdown/applyFrame/setViewport/setRtl/trace) que ambos
  aplicadores implementan; `elur_host.cpp` selecciona en `hostInit`.
- **`targets/linux/src/elur_shot.{h,cpp}`** — `--shot FILE`
  `--shot-delay MS` compartido por ambos renderers (snapshot del
  paintable de la ventana → `GskRenderer` → PNG). Sirve a la paridad
  visual del repo (misma captura, dos renderers).
- **`elur_events.h` / `elur_js.h`** — `emitHostEvent` (envelope
  `EVENT_CONTRACT_V=5` + `__elur_commit_ack`) y los helpers QuickJS
  extraídos a headers compartidos: un solo contrato de eventos, no
  duplicado entre aplicadores.

### Selección y degradación

- `--renderer skia` o `ELUR_RENDERER=skia`. Default `views` intacto.
- Cap por presencia: CMake define `ELUR_HAS_SKIA` solo si existe
  `targets/linux/skia-libs/libskia.a` (mismo patrón gitignored que
  `targets/android/skia-libs`). Sin la lib, `elur_skia_app.cpp`
  compila su stub y `hostInit` advierte explícito
  (`renderer=skia solicitado sin soporte compilado — cayendo a
  views`) y sigue con Platform Views — verificado: el build sin
  `skia-libs` compila y corre la suite entera por el carril views.

### Lo que fase 0 pinta y lo que no (honesto)

Pinta: text/input con medida FreeType, view/bar/button/pressable/
scroll (sin gesto — scroll llega por offsets), image sin decodificar
aún, opacity/transforms/bordes. Emite `press` por hit-test al tap.

No pinta aún (warn-once explícito cada uno): `switch`/`slider`/
`progress` (controles — fase 1), `update-semantics` (árbol AT-SPI
virtual — fase 2, misma vía que el muxer GAction de ADR-0190),
`list` overlay, IME, GPU (raster CPU; `skgpu` queda para la variante
GL del build), gestos de scroll, longPress/pan.

Medida de texto: `SkFont::measureText` puro — sin SkShaper/HarfBuzz
de shaping en el build fase 0 (la lib se compiló sin
`skia_use_icu`; Latin OK). Diferencia medida: el titular serif de
Mareas envuelve a 2 líneas en Skia vs 1 en GTK — misma familia,
avance algo más ancho sin kerning shaping. Es la aproximación
declarada, no un bug: la métrica fina llega con SkShaper en fase 1.

## Verificación (2026-10-17, Xephyr :95 + metacity)

- `elur-linux --renderer skia` sobre `elurTck.js`: **TCK-END
  passed=42 failed=0** — la suite de contrato entera corre sobre el
  aplicador Skia (commit_ack, sesión, eventos) sin tocar una línea
  de JS.
- `elurMareas.js` bajo ambos renderers, `--shot` a los 5 s: misma
  pantalla, misma geometría Yoga, mismas fuentes del bundle
  (DejaVu Serif en titulares tras `resolveStack`), misma paleta —
  la diferencia residual es el wrap del titular por shaping
  (documentado arriba).
- Build sin `skia-libs`: compila limpio, fallback warn+views,
  TCK 42/42.
- Bug real cazado por el primer shot: `erase(end())` cuando
  `find` no localizaba el id corrompía `_M_finish` del vector
  (UB → SIGSEGV en el insert siguiente). Corregido con
  erase-if-present en `SkiaTree`.

## Ampliación — fase 1 (input + scroll + controles, 2026-10-17)

- **Scroll host-side**: `GtkGestureDrag` + `GtkEventControllerScroll`
  (rueda) en el `GtkDrawingArea`. El árbol gana `scrollableAt`/
  `scrollBy`/`setScroll`/`maxScrollX/Y` con clamp al extent de
  contenido; el fling es un `gtk_widget_add_tick_callback` con
  decaimiento exponencial — la física es una línea de código, no un
  `OverScroller` (Linux no la exige; Android decidirá en su glue).
- **Rivalidad de gestos** resuelta en `drag-begin`: bind `pan` >
  slider con binding > scrollable ancestro > nada. `longPress` por
  `GtkGestureLongPress`. Los payloads son **byte-idénticos** al
  carril views (`{y,vh,node}` scroll, `xyJson` longPress, pan con
  `phase/start|move|end`).
- **Fix de paridad real**: el walk del hit-test emitía en orden de
  captura (raíz→hoja) pero los bindings de gesto se resuelven
  *bubble* (hoja→raíz) como GTK — un pressable anidado ya no cede el
  gesto al ancestro.
- **Controles**: `switch`/`slider` pintados con la paleta GNOME del
  carril views (accent `#3584e4`) e interactivos (toggle/drag); sus
  intrínsecos se **miden de los widgets GTK reales** al inicio
  (`GtkSwitch`/`GtkScale` offscreen → `setIntrinsics`) — cero
  dimensiones adivinadas. `progress` no existe como tipo (error del
  checklist original).
- **`image`**: la lib carece de decodificadores (`SkPngDecoder` sin
  enlazar — externals libpng/zlib no sincronizados). Se decodifica
  con los loaders GTK4 (`gdk_texture_new_from_file` → RGBA premul →
  `SkBitmap::asImage`), `objectFit` cover/contain/fill; `src`
  remoto/data queda warn explícito hasta el pipeline ImageService.
- Verificación: scroll + controles + fling con driver standalone del
  `SkiaTree` (máximo/exactitud de pintura por píxel), drag real bajo
  XTest en Mareas (`moved=1`, extent=1380), TCK 42/42 sin cambios.

## Consecuencias

- El renderer por árbol ya no es solo un documento: el camino
  `--renderer skia` corre apps reales hoy en Linux.
- `native/skia-tree` queda como el activo portable: Android lo
  monta sobre `SurfaceView`/Ganesh e iOS sobre `CAMetalLayer`/
  Graphite con el glue acotado a superficie+input+fonts (la tabla
  por plataforma del §4.11 de la propuesta).
- El gate §19.3 se mide cuando el carril Android exista — fase 0
  solo establece que el árbol consume el DL y pinta correcto.
