# targets/linux — host nativo Linux (GTK4)

Host de referencia Linux para Elur Universal (§19.4 del documento
maestro): QuickJS-ng embebido in-process, aplicador GTK4 sobre rects
de **Taffy 0.14** detrás de la C-ABI común (`native/layout/elur_layout.h`,
Flexbox L1 + CSS Grid — ADR-0239), medida por el propio widget
(`gtk_widget_measure` → Pango).

## Estado (fases 1–2 implementadas)

Fase 2 (packaging, ADR-0177/0186): `bun cli/package-linux.mjs
--format all` emite sobre el mismo AppDir autocontenido —
AppImage/tarball+install.sh, `.deb` real (`dpkg-deb`, verificado
arrancando el AppRun extraído en Xorg), receta `.rpm` (spec +
staging; rpmbuild no existe en el entorno de dev) y manifest
Flatpak + metainfo (flatpak-builder ausente — receta con comando
documentado).

Implementado: runtime qjs + `ElurBridge` (flush JSON, flushOps —
carril preferido sin serialización, requestFrame por tick callback,
timers GLib, openUrl, colorScheme, debugNow, `engine`, `platform`,
`callCommand`/`cancelCommand` ABI de módulos), árbol Yoga espejo
completo (port de `applyStyleProp` de Android), widgets
view/text/button(scroll absorb)/scroll/text-input/image/
switch/slider, estilos visuales → GTK CSS por nodo, eventos
press/input/change/scroll/focus/blur/pointer/contextmenu/key/hover
con envelope `EVENT_CONTRACT 4` (ADR-0159), `__elur_commit_ack`,
`onDensity`/`onViewportResize`, Alt+← → back, `--rtl` dirección RTL,
`--trace` → `[rect] begin/end` por stderr (formato ElurTrace de
Android — lo parsea `cli/visual-parity.mjs`).

Módulos ABI (ADR-0076, port de `ModuleRegistry.kt`): registry en
`src/elur_modules.{h,cpp}` — canal ctl reservado
`__elur_module_ctl` (handshake con sessionId/epoch, subscribe/
unsubscribe gated, release-all, session_reset), `permission.request`
estándar atendido contra `module.permissions`, reply
exactamente-una-vez por callId (síncrono o desde callback GLib),
`cancelCommand` → `onCancel`. Bindings por paquete vía
`bindings.linux` del `elur.plugin.json` → `gen-host-integration`
emite `generated/elur_module_registrar.cpp` + `module_sources.cmake`
(símbolo débil si no hay grafo). Módulos vivos:

- `state` (builtin, `elur_state_module.cpp`) — snapshot NavState
  save/restore en memoria (persistir a disco pendiente declarado).
- `kv` (`packages/kv/linux/`) — `store/create|get|set|del|keys` +
  evento `changed`; JSON atómico en
  `~/.local/share/elur/<appId>/kv.json` (verificado: settings de
  Mareas sobreviven reinicios).
- `location` (`packages/location/linux/`) — `locate` async por
  GeoClue2 D-Bus de sistema (GetClient→DesktopId→Start→
  PropertiesChanged→Location); `RequestedAccuracyLevel=CITY` (el
  permiso declarado es coarse); sin fix en 20 s → `unavailable`,
  `AccessDenied` → `permission_denied`, cancelable.
- `i18n` (`packages/i18n/linux/`) — `info` → locales BCP 47 de
  `g_get_language_names()` + `tzOffsetMinutes` (`tm_gmtoff`).

`permission.request` en Linux es aproximación declarada: no hay
runtime-prompt por app — el registry responde `{granted:true}` a ids
declarados y la autorización real queda en el servicio (agente
GeoClue).

El evento `composition` está implementado (ADR-0166): como el IMContext
interno del entry es privado, un `GtkIMMulticontext` propio observa las
mismas teclas en capture-phase sin tragarlas — fases reales
(`start`/`update`/`end` con texto), `input` con `composing`, y deferral
de escrituras `value` durante composición (última gana, aplica post-`end`
por idle para quedar sobre el commit del IM interno).

Los `spans` (ADR-0147) están implementados como `PangoAttrList` sobre el
label (ADR-0167): rangos UTF-16→bytes con clamp al texto vigente,
`color`/`backgroundColor` por `gdk_rgba_parse`, `fontSize`/`letterSpacing`
× `fontScale_`, y `href` por `GtkGestureClick` + hit-test
`pango_layout_xy_to_index` → `__elur_span_href` (paridad ClickableSpan de
Android; cursor pointer solo sobre el rango del link). La medida hereda
los attrs del layout real del label — un span con fontSize mayor agranda
la línea igual que en Android.

`stateStyle` (ADR-0131) compila a pseudo-clases GTK en el provider del
nodo (`.elur-n<ID>:hover/:active/:focus-visible/:disabled`) — ADR-0168.
El cambio de estado lo resuelve GTK en composición sin cruzar el puente
JS; `selected` es aproximación (`GTK_STATE_FLAG_SELECTED` solo existe en
vistas con selección propia). Los transforms de nodo (ADR-0038:
translateX/Y, scaleX/Y, rotate) se recomponen por clave a una sola
declaración CSS `transform` — GTK4 la soporta nativamente (las partes
viven como `double` crudo en el nodo: pasarlas por string las truncaría
bajo locale es_ES). `animate`/`animate-exit` (ADR-0023) corren sobre el
frame clock del widget — curvas por propiedad interpoladas entre
keyframes (más fiel a WAAPI que el first→last de Android), opacity +
transform por `animTf`/`set_opacity`, exit con el widget retenido como
overlay hasta el último frame — ADR-0169. `image src` remoto y `data:`
por el pipeline ADR-0071 portado a libsoup async (identidad src+bucket,
waiters dedup, cache LRU 16MB, presión live 64MB,
`gdk_texture_new_from_bytes` como decode) — ADR-0170.
`update-semantics` materializa el vocabulario a11y completo por
instancia GtkAccessible (rol, label/description, estados, rango,
`accessible=false`→ROLE_NONE, `live`→`gtk_accessible_announce` con
gate de frame de montaje) — ADR-0171. `insert-child` respeta `index`
vía `gtk_widget_insert_before` (orden de pintado = orden de inserción
en GtkFixed) y el **swipe-back interactivo** corre por `GtkGestureDrag`
en CAPTURE sobre el inner del shell: 24px de borde activan
`__elur_swipe_begin` (preview síncrono), el drag conduce ambas capas
por `gtk_fixed_move` (top `+dx`, previa parallax `-30%→0`), y al soltar
≥33%/flick → settle frame-clock 180ms + `__elur_swipe_commit`/`_cancel`
(veto canPop revert síncrono) — ADR-0013 §6. El evento `select`
materializa `notify::cursor-position`/`selection-bound` del GtkEditable
con payload `{start,end}` en unidades UTF-16 (ADR-0021).

Pendiente declarado (warn-once en runtime, nunca silencio):
action a11y (semantics.actions — GTK4 no expone acciones AT-SPI
custom por instancia),
delegado `layout`, platform views,
flushBinary, uiWorklet, save/restore persistente de NavState,
módulos con platform views / shared memory / hostObjects.

## Perfil de hilos (ADR-0187)

El host declara `threadModel` en el bridge y cumple las invariantes
de ejecutores del contrato (Apéndice I.4):

- **Perfil S (default)** — js = ui = hilo GTK; los eventos host→JS
  entran por el main loop y un callback durante un `applyFrame` se
  encola a idle (`g_inApply` guard + cola `PendingCall`), nunca se
  anida un `JS_Call` sobre la pila del apply (anti-reentrancia).
- **Perfil D** (`cmake -DELUR_THREAD_MODEL_D=ON`) — el runtime
  QuickJS corre en un hilo propio con cola de closures (`jsPost`);
  GTK queda como ejecutor `ui`. Las ops cruzan al ui **como JSON**
  (boundary de marshal real — `flushOps` no se instala porque
  `JSValue` no cruza hilos) y se parsean en un contexto QuickJS
  parse-only del hilo ui (`g_pctx`). Toda entrada host→JS (eventos,
  timers, tick, commit_ack, replies de módulo) se postea;
  js→ui jamás bloquea. La medida de texto sigue siendo pull del
  propio apply (Pango sobre el hilo ui — sin latch).

Verificación: el TCK completo pasa idéntico en ambos perfiles
(40/40, incluido el carril de interleaving con semilla) y el build
`-DELUR_TSAN=ON` corre limpio en código Elur — las únicas carreras
reportadas son internas de GLib (gdbus/dconf/mesa), suprimidas por
`ci/tsan.supp`. El job `linux-threads` de CI corre el TCK bajo
TSan sobre xvfb.

```bash
# Perfil D con ThreadSanitizer:
cmake -B build-tsan -DELUR_THREAD_MODEL_D=ON -DELUR_TSAN=ON \
    -DCMAKE_BUILD_TYPE=Debug
cmake --build build-tsan -j
TSAN_OPTIONS="suppressions=ci/tsan.supp halt_on_error=1" \
    setarch -R ./build-tsan/elur-linux --dir generated --app elurTck.js
# (setarch -R: TSan exige ASLR off en kernels recientes)
```

## Hallazgos de port (lo que se arregló y por qué)

- **Ownership de widgets (crash al navegar)** — los GtkWidgets nacen
  con floating ref: `gtk_fixed_put` la hundía y el unparent del
  teardown de pantalla (nav-pop) soltaba la última ref → widget
  destruido → `child.w` dangling → `GTK_IS_WIDGET failed` y muerte en
  el siguiente re-insert. Fix: `g_object_ref_sink` al crear (el mapa
  `nodes_` posee el widget, como el map de Views de Android) +
  `g_object_unref` en `delete-node`/`shutdown`. 50 Gtk-CRITICAL → 0.
- **Locale en formateo (`LC_NUMERIC`)** — `gtk_init` fija `LC_ALL` al
  locale del usuario; en `es_ES` printf emite `1,5` → GTK descarta la
  propiedad CSS entera (`border: 1,5px solid …` → pills sin borde) y
  el JSON de eventos queda inválido (`{"x":1,5}`). Fix:
  `setlocale(LC_NUMERIC,"C")` en `main` (la i18n vive en JS; el host
  solo formatea wire) + `cssNum`/`dumpRects` con coma→punto como
  defensa. Regla: jamás formatear números para CSS/JSON/trace con el
  locale del usuario.
- **Locale en PARSEO (`strtod`)** — la contracara: bajo `es_ES`,
  `strtod` **traga la coma ajena** como separador decimal
  (`"700,\n…"` consume la `,` → el mini-JSON de `elur_modules`
  rechazaba `fonts.json` válido en offset 194). Fix: `g_ascii_strtod`
  (locale-independiente) en el parser y `g_ascii_dtostr` en los
  envelopes JSON de eventos (`input`, `contextmenu`). El
  `setlocale(LC_NUMERIC,"C")` es defensa temprana — `gtk_init`
  re-fija `LC_ALL`, así que la garantía real son las funciones
  `g_ascii_*`.
- **Fuentes declarativas (ADR-0135)** — `elur.app.json fonts[]` +
  `fonts[]` de plugin.json → `generated/fonts/` + `fonts.json` (mismo
  manifiesto que assets Android, via `generateFontsManifest`). En
  arranque `elur_fonts` registra cada cara con
  `FcConfigAppFontAddFile` (la familia real pasa a existir en el
  proceso) y construye el mapa declarada→real. **El alias NO se
  resuelve con reglas `<match>`/`<alias>` inyectadas por
  `FcConfigParseAndLoadFromMemory`** — parsea OK pero fontconfig no
  las sustituye en runtime (probado con programa mínimo: devuelve la
  primera familia del stack fallback). La traducción vive en el host:
  `resolveStack` reescribe solo la primera familia del stack CSS
  (`"Mareas Serif",…,serif` → `"DejaVu Serif",…,serif`) al emitir
  `font-family`. Resultado medido: Δw de textos 16–52px → ≤4.4px.
- **`edgeOf` completo** — faltaban `Inline`/`inline`→Horizontal,
  `Block`/`block`→Vertical, `BlockStart/End`→Top/Bottom,
  `inlineStart/End`; y el fallback era `All` (un `paddingFoo`
  desconocido aplicaba a los 4 edges). Alineado con Android (fallback
  `Left`, comentario sobre writing-mode vertical → §5.4).
- **Leaf padding widget-side** — `applyLeafPadding` de Kotlin aplica
  el padding a la View desde el style-map, no desde Yoga (el padding
  que llega antes de la absorción del hijo iba a Yoga y `clearPadding`
  lo borraba → pills sin padding). Port: `AppNode.padVals` resuelve
  con la misma precedencia (physical > logical según rtl > axis > all)
  → CSS `padding` solo en hojas (en contenedores es puro Yoga);
  medida y baseline suman `AppNode` pads.
- **`G_APPLICATION_NON_UNIQUE`** — con flags default la segunda
  instancia se defería a la primera por D-Bus y moría en silencio
  (rompía el carril de paridad con la app interactiva abierta). La
  unicidad la decide el `.desktop` del empaquetado, no el motor.
- **Tipo→dirección/overflow** — el tipo de nodo porta la dirección
  (`row`/`column`→flexDirection, `scroll-view`→YGOverflowScroll,
  shell→viewport directo sin raíz sintética, `ErrataNone`), baseline
  Pango para alignItems:baseline. Sin esto todo colapsaba a columnas.
- **Medida Pango con wrap** — `PangoLayout` propio por hoja
  (text/button) con `set_width(availW)` — port de `StaticLayout`
  Android; `gtk_widget_measure` sin wrap media el natural y el flex
  lo comprimía por carácter.
- **Shorthands de padding** — `paddingInline`/`paddingBlock` expanden
  a ambos ejes vía `edgeOf`; en hojas el widget los inseta (punto
  anterior), en contenedores van a Yoga.
- **Viewport inicial 0** — `notify::default-width` llegaba antes del
  realize con ancho 0 → flex comprimido. Se lee `default-size` de la
  ventana, no el allocated del widget.
- **`GtkFixed` no clipea** — cada hijo recibe su medida natural y
  dibuja fuera de la alocación del padre (medido: label 170px en un
  fixed de 50px). `GtkViewport`/`ScrolledWindow` tampoco sirven: su
  natural es la del hijo → el fixed les asigna grande. `overflow:hidden`
  usa `ElurClip` (ADR-0163): widget propio que reporta la caja Yoga
  como medida → el padre le asigna exactamente la caja — y GTK clipea
  el subárbol vía `GtkWidget:overflow=hidden`. Los hijos viven en un
  fixed interno (`n.inner`, mismo patrón que scroll-view); el clip es
  rectangular (border-radius declarado pendiente).
- **kv contamina la paridad** — el host persiste
  `XDG_DATA_HOME/elur/<app>/kv.json`; una sesión manual con favoritos
  hizo divergir todo el marigram (puerto restaurado ≠ default del SSR).
  El runner fija `XDG_DATA_HOME` a un tmp fresco por ejecución —
  mismo criterio que `--now` para el reloj.
- **Transiciones nav-\*** — sin WAAPI: `gtk_widget_add_tick_callback`
  interpola `gtk_fixed_move` de la entrante — `cubic-bezier(.32,.72,0,1)`
  resuelta exacta por bisección sobre la curva (el ease-out cúbico de
  aproximación divergía +0.20 a mitad de vuelo). La misma resolución
  sirve `easing:"cubic-bezier(a,b,c,d)"` en `animate`. El hijo de un `shell` removido por `remove-child` se
  guarda en `detached_` (ref propia) y la nav lo re-inserta como
  overlay: push → debajo, sale a -30%; pop → encima, sale a +100%;
  replace → fade 180ms. `kind:"none"` no-op. ADR-0164.
- **Transiciones declarativas (ADR-0165)** — `registerTransition(name,
  def)` en el registry DOM-free de `src/router/transitions.ts`; el
  screen-host adjunta `def` a la op nav-* y `navTransition` interpola
  el descriptor (x/y por `gtk_fixed_move`, `opacity` por
  `set_opacity`, `scale` por `transform:` CSS del nodo — mismo
  plumbing que `animate`). Easing: nombres cerrados + literal
  `cubic-bezier(a,b,c,d)` (solver exacto) + `spring` (sobreimpulso
  aproximado). El `def` llega por cualquier carril (`flushOps` pasa
  JSValues vivos — sin codec — y el binario lo lleva desde ABI v11);
  `custom` sin `def` (nombre sin resolver) cae a `system` con warnOnce.
  `spec.duration` por-navegación gana a `def.duration`; default 250ms.
  Una capa `incoming`/`outgoing` declarada es completa: prop ausente =
  no anima (verificado mid-pop — la entrante funde sin slide heredado).
  Probe `examples/navtrans` (zoom-push + fade-pop por frame-clock).
- **Flash/stall al inicio de una nav** — `nav-*` posiciona la entrante
  a `±W` durante el batch, pero `relayout()` corre al final del mismo
  flush y re-emitía su caja Yoga final: flash de la pantalla destino
  ~60ms + salto al inicio del slide. `navAnimating_` marca los widgets
  en transición y el sink omite su `gtk_fixed_move` (size_request sí);
  `navAnimFree` los libera al terminar. Latencia residual hasta el
  primer tick = coste del batch (medidas Pango + posiciones), igual
  que el montaje DOM previo a WAAPI en web.
- **La ventana crecía en cada nav** — el shell es `ElurClip` (viewport
  de pantallas) pero su caja solo se alimenta del sink de
  `layoutIfDirty`, que emitía *hijos* del root y nunca el propio root:
  el clip caía al fallback "natural del hijo" (unión ≈ 2·W con la
  entrante a +W) → GTK agrandaba la ventana y `notify::default-width`
  realimentaba el viewport (acumulativo). `layoutIfDirty` ahora emite
  también el nodo raíz — verificado: push/pop ×3 con ventana 390×844
  constante (ADR-0164 § corrección).
- **Apps documento montaban huérfanas (ventana vacía)** — en modo
  documento (sin router) el reconciler rinde la raíz con
  `parentId=undefined` y el insert-child lo emite quien la invoca; en
  `mountEmbeddedApp` nadie lo hacía → el widget raíz quedaba sin padre
  GTK (mapped=0). Afectaba a todo target nativo. Fix en `embedded.ts`:
  emitir `insert-child {parentId:0, childId:rootId}` tras
  `createReconciler` — mismo sentinel que el shell routed. Detectado
  con `examples/imecomp` (la app pintaba fondo pero ningún widget);
  test `documento: la raíz se inserta en el container del host` en
  test-mount-app lo fija.
- **IME composition (ADR-0166)** — el IMContext del entry es privado;
  un `GtkIMMulticontext` paralelo observa las mismas teclas vía key
  controller en capture-phase sin tragar: el IM interno conserva
  preedit visual y commit, el nuestro reporta fases. Detalle de orden
  medido: GTK emite `preedit-end` antes que `commit` — el `end` se
  arma diferido por idle y el commit lo gana con el texto real; el
  drain de `value` diferido también corre en idle para quedar por
  encima del commit interno (y fija el cursor al final). Verificado
  end-to-end con XTest: dead_acute+e → `é`, `PROG` diferido aplicado.

## Paridad geométrica (baseline, Mareas 390×844)

`bun cli/visual-parity.mjs --url … --linux --asset elurMareas.js`
lanza el host con `--trace` y compara `[rect]` contra web:

`web=168 linux=168 comunes=168 divergentes=6 solo-linux=0`
(baseline pre-fuentes: ≈100/102)

Cadena de fixes medidos:

1. **Fuentes declarativas** (Δw textos 16–52px → ≤4.4px).
2. **`display:none` fuera del `--trace`** — el colector web filtra
   `cs.display==="none"`; `dumpRects` ahora salta nodos
   `YGDisplayNone` (12 nodos fantasma → `solo-linux=0`, árbol 1:1).
3. **`fontSizePx` inalcanzable** — `fontSize` está en `VISUAL` y la
   rama `else if (key=="fontSize")` nunca se ejecutaba → la fórmula
   `lineCount×lineHeight×fontSize` (ADR-0140, idéntica a Android)
   nunca aplicaba y los textos medían altura natural Pango.
   `divergentes 72→13`.
4. **`text-input` medido por contenido** — GtkEntry reportaba su
   caja natural; ahora `gtk_widget_create_pango_layout` mide el
   texto + padding declarado (espejo del off-UI layout de EditText;
   vacío conserva caja de una línea a diferencia de `text`→0×0).
   `divergentes 13→6`.

Residuo declarado (6): grid de px de Yoga — `PointScaleFactor`
default 1.0 (Android igual) ceil-ea medidas de hoja al entero
(14.4→15/16) mientras contenedores floor-ean (14.4→14) — textos
mono en filas (ids 45-49/175, Δh≈1.6-1.8). Cerrarlo exigiría
apagar el pixel-grid de Yoga (rompería contrato compartido con
Android) o redondear medidas en el host (doble redondeo) — ambas
rechazadas; queda como divergencia Yoga↔CSS estructural.

**`--screens`**: `--screens /,/ajustes,/puerto/a-coruna` recoge cada
ruta por deeplink (`--deeplink <scheme>://app<ruta>` — el scheme se lee
de `--config elur.app.json` o `--scheme`). En pantallas deeplink los
ids web y nativos NO coinciden (el SSR renumera desde 1; el host
continúa la secuencia del mount previo): el runner realinea por
estructura DFS (`cli/parity-align.mjs`, ADR-0161) y descuenta los
hijos de `button` que el host absorbe como label (salen como
`absorbidos=N`). Medido: `/ajustes` web=39 linux=39 comunes=39
absorbidos=8 divergentes=13; `/puerto/a-coruna` comunes=98
divergentes=20 — mismas clases residuales que home.

**`--matrix`**: `--linux --matrix` corre los 7 carriles sobre el host
(medido): vp-320/390/768 → 13/13/7 divergentes, dark → 13, rtl → 13
(mismos residuos que home — fontScale normalizado a 1.0 por el
runner), font-1.3 → 119/168 nodos cambiaron, font-2.0 → 146/168
(ejes `axes:` = gate de respuesta del host, a11y).

## Debug

- `ELUR_DEBUG=1` — ops, estilos, attach/dispatch de eventos,
  measure-in/out, árbol Yoga, `[press]`/`[click]`.
- `ELUR_DEBUG_CSS=1` — CSS generado por nodo (útil para verificar
  border/radius/padding resueltos).
- `--trace` — `[rect] begin/end` por pasada de layout.
- Verificación de input sin herramientas: XTest vía `libXtst`
  (`XTestFakeMotionEvent`/`ButtonEvent`) — así se probó push/pop/
  cards end-to-end.

## Build

```bash
# Deps: GTK4 dev + cmake. En Ubuntu/Mint:
#   sudo apt install libgtk-4-dev cmake pkg-config
# En esta máquina los dev files viven extraídos en ~/opt/gtk4dev:
export PKG_CONFIG_PATH=$HOME/opt/gtk4dev/usr/lib/x86_64-linux-gnu/pkgconfig

cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
```

QuickJS-ng se toma del clone `../../../quickjs-ng` (mismo árbol que el
vendored Android, BC 28 — ADR-0156); `-DELUR_QJS_DIR=` apunta a otro
clone o cae a FetchContent del tarball pineado.

## Run

```bash
# Generar el bundle de una app (desde framework/):
bun cli/elur.mjs build --target linux --app examples/mareas/entry.ts \
    --config examples/mareas/elur.app.json

# Lanzar el host:
./targets/linux/build/elur-linux --dir generated
# o rutas explícitas:
./targets/linux/build/elur-linux --app generated/elurApp.js --signals generated/elurSignals.js \
    --title Mareas --width 390 --height 844
```

Flags: `--now MS` reloj determinista (paridad), `--rtl` dirección RTL
(Yoga `YGDirectionRTL`), `--trace` dump `[rect] id=N p=P x,y,w,h` por
stderr tras cada pasada de layout — mismo formato que `ElurTrace` en
logcat de Android, `--deeplink <uri>` navegación inicial diferida.

`--deeplink` implementa el mismo contrato que `dispatchDeepLink` de
Android (ADR-0013): extrae `path?query` del URI (`elur://app/ajustes`
→ `/ajustes`; el host/scheme se ignoran), espera a que el bundle haya
evaluado y drenado sus jobs (handler `__elur_deeplink` registrado) y lo
despacha — el host no interpreta la ruta. Equivale a `am start -a VIEW
-d <scheme>://app<ruta>` en Android.

Env de ambiente (mismo rol que los extras del intent en Android):

- `ELUR_SCHEME=dark` — `colorScheme()` del bridge (override del
  portal/libadwaita, que queda declarado pendiente).
- `ELUR_FONT_SCALE=<n>` — factor de escala de texto (semántica sp de
  Android §1.4): el `fontSize` declarado se multiplica al resolver CSS
  y en la fórmula de medida `lines×lh×fs`. Sin override la fuente real
  es `org.gnome.desktop.interface text-scaling-factor` con watch en
  vivo (equivalente a `onConfigurationChanged` +
  `ElurFontScale.reapplyAll` de Android: re-emite CSS, re-mide hojas,
  relayout). En escritorios sin el schema GNOME → 1.0. El runner de
  paridad fija siempre el env (1.0 en carriles de paridad — web no
  tiene equivalente — y el valor del eje en `font-*`).

## Arquitectura

- `src/elur_host.{h,cpp}` — JSRuntime + `ElurBridge` global + entry
  points `__elurCallHandler(WithString)`/`__elurFlush`/`__elurFlush` +
  eval source/`.qjsc` + drain de jobs. Port de `elurBridge.cpp`
  (Android) sin JNI.
- `src/elur_yoga.{h,cpp}` — árbol de layout espejo del Display List
  sobre `native/layout/elur_layout.h` + `libelur_layout_taffy.a`
  (Flexbox L1 + CSS Grid, create/insert/remove/move/delete/update-style +
  hojas con measure hook + absorb de hijos de button). Sin dependencia de
  Yoga (ADR-0239).
- `src/elur_applicator.{h,cpp}` — ops → widgets GTK4 + CSS visual +
  eventos → envelopes v3 + relayout (`gtk_fixed_move` +
  `size_request`).
- `src/main.cpp` — GtkApplication, ventana, CSS neutralizador
  (ADR-0125), Alt+← → `__elur_back`, resize → viewport.
