# targets/linux — host nativo Linux (GTK4)

Host de referencia Linux para Elur Universal (§19.4 del documento
maestro): QuickJS-ng embebido in-process, aplicador GTK4 sobre rects
de Yoga compartido (`native/yoga`), medida por el propio widget
(`gtk_widget_measure` → Pango).

## Estado (fase 1 en curso)

Implementado: runtime qjs + `ElurBridge` (flush JSON, requestFrame por
tick callback, timers GLib, openUrl, colorScheme, debugNow, `engine`,
`platform`), árbol Yoga espejo completo (port de `applyStyleProp` de
Android), widgets view/text/button(scroll absorb)/scroll/text-input/
image/switch/slider, estilos visuales → GTK CSS por nodo, eventos
press/input/change/scroll/focus/blur con envelope `EVENT_CONTRACT 3`,
`__elur_commit_ack`, `onDensity`/`onViewportResize`, Alt+← → back.

Pendiente declarado (warn-once en runtime, nunca silencio): IME/
composition (GtkIMContext), select/action a11y, pointer/contextmenu/
key (ADR-0159 — el bump a EVENT_CONTRACT 4 aterriza con sus emisores),
semantics→AT-SPI, spans (Pango markup), transforms, stateStyle,
animate, delegado `layout`, imágenes remotas, platform views, nav-*
(switch instantáneo), overflow:hidden real, `flushOps`/binario, módulos
ABI (callCommand), uiWorklet, save/restore.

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

Flags: `--now MS` reloj determinista (paridad), `--rtl` dirección RTL,
`--trace` rects por id (ElurTrace, pendiente cablear al stderr).

## Arquitectura

- `src/elur_host.{h,cpp}` — JSRuntime + `ElurBridge` global + entry
  points `__elurCallHandler(WithString)`/`__elurFlush`/`__elurFlush` +
  eval source/`.qjsc` + drain de jobs. Port de `elurBridge.cpp`
  (Android) sin JNI.
- `src/elur_yoga.{h,cpp}` — árbol Yoga espejo del Display List
  (create/insert/remove/move/delete/update-style + hojas con measure
  func + absorb de hijos de button). Port de `elurYoga.cpp` sin JNI
  ni row-trees (cap `native-list` ausente → filas como nodos).
- `src/elur_applicator.{h,cpp}` — ops → widgets GTK4 + CSS visual +
  eventos → envelopes v3 + relayout (`gtk_fixed_move` +
  `size_request`).
- `src/main.cpp` — GtkApplication, ventana, CSS neutralizador
  (ADR-0125), Alt+← → `__elur_back`, resize → viewport.
