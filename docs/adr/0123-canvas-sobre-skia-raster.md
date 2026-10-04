# ADR-0123 — `canvas` con `renderPolicy:"custom"` sobre Skia raster

Estado: implementado — 2026-10-03. Sin cambio de ABI (`renderPolicy`
viaja como prop portable existente; la cap `skia` se detecta por
presencia del método `supportsSkia` en el bridge — aditivo).

## Contexto

§5.6 del documento maestro (`Elur-Universal-Documento-Arquitectura-v5.0`)
pide el **renderer Skia propio**: el contrato `renderPolicy:"custom"`
(A.6.4/§7.1) declara la superficie "pintada por el renderer propio" y
hoy no tiene píxel real — el reconciler degrada con diagnóstico a views.
La promoción a renderer del árbol completo tiene un gate de ~10
condiciones (jank ≤1 %, P99 vs Platform Views, a11y/IME/focus con
estrategia, memoria a baseline, ventaja medible, …) — eso queda fuera de
alcance.

El PoC ya probó el path: libskia.a m147a estática (61MB arm64/59MB
x86_64, raster+Ganesh) y el benchmark comparativo (Ganesh GPU 0.5 %
jank vs Platform Views 0.074 %). Falta el primer píxel **en el
framework**: `canvas` con `renderPolicy:"custom"` debe pintar por Skia,
no degradar.

## Decisión

`canvas` elige superficie por **`renderPolicy`**: `auto`/`native` →
Platform Views (replay del draw-list ADR-0020 sobre
`android.graphics.Canvas`); `custom` → **`libelur-skia.so`** que repite
el MISMO draw-list sobre `SkCanvas` raster (CPU) dentro de un Bitmap del
tamaño de la View.

- **`renderPolicy` llega por dos caminos**: como prop portable
  (`renderPolicy=${"custom"}` en `ui`` — vocabulario nuevo en la tabla,
  `web:"approx"` pues el canvas DOM es su única superficie y la ignora
  explícita) y como campo IR (`node.renderPolicy` — el reconciler lo
  emite como update-props en nodos `canvas`, con warn si `custom` y la
  cap `skia` ausente: degrada a views, nunca silencio).
- **Cap `skia`**: `ElurRenderer.supportsSkia()` = `libelur-skia.so`
  cargó. Reportada en `versions().caps.skia` por ambos bridges
  (QuickJS C API y Hermes JSI). Sin la lib el prop no viaja (warn) o el
  host degrada con `Log.w`.
- **`ElurCanvasView` pasa a wrapper FrameLayout** con impls
  intercambiables (`ViewsCanvasImpl` / `ElurSkiaCanvasView`) —
  `create-node` precede a `update-props`, así que la elección de impl
  llega con el prop, no en la construcción. Swap re-replaya los comandos
  cacheados.
- **Wire Kotlin→JNI flat pools** (`cmds:[opcode,nI,nF,nS]` +
  `ints`/`floats`/`strs`): un solo JNI por repintado, sin coste por
  elemento. Opcode coverage = vocabulario ADR-0020 completo
  (clear/rect/circle/line/path(SVG d)/text/save/restore/translate/
  rotate/scale).
- **libskia.a es artefacto local gitignored** (`skia-libs/`): copia del
  build del PoC m147a. CMake la enlaza si existe; sin ella la cap es
  false y `custom` degrada — el build nunca se rompe por ausencia.
- **Colores**: el draw-list usa strings CSS — `#rgb`/`#rgba`/`#rrggbb`/
  `#aarrggbb`. `parseElurColor` (ADR-0024) se promueve a helper
  compartido: expande los cortos que `Color.parseColor` no acepta
  (bug preexistente del backend views, corregido aquí).

## Consecuencias

- **Cubierto**: `canvas` `custom` pinta por Skia real en Android —
  primer píxel del renderer propio en el framework, con la misma
  superficie de comandos que views y web. Verificado on-device:
  draw-list idéntico en ambas impls, output píxel-equivalente
  (rects/circles/lines/path/text/transforms).
- **No cubierto (honesto)**: renderer del ÁRBOL completo — hit testing,
  foco, IME, a11y nodeInfo sobre una sola superficie, texto con shaping
  completo (skshaper/skparagraph están en el prebuilt, sin wiring), GPU
  (Ganesh/Graphite — el raster actual es CPU). Cada una es condición del
  gate §7.1 para promocionar `custom` a default.
- Raster CPU → el bitmap se rasteriza en `onDraw` si dirty: coste por
  repintado = el draw-list completo (sin cacheo parcial — igual que la
  impl views; ambas re-dibujan entero).
- Texto Skia = `SkFont`+`drawSimpleText` UTF-8 sin shaping complejo —
  paridad con `Paint.drawText` de la impl views, no motor de texto.
- `layout`/`layoutParams` (ADR-0122) y `renderPolicy` son ortogonales:
  un canvas delegado puede ser views o Skia.

## Verificación (2026-10-03, emulator-5554, ρ=2.625, examples/skiacanvas)

- `caps=…,skia` en el handshake de runtime (Hermes JSI; QuickJS expone
  el mismo método).
- Screenshot: dos `canvas` con el mismo draw-list — views (izda) y Skia
  (dcha) producen salida píxel-equivalente (clear #eef + 9 comandos).
- `setRenderPolicy 'custom' impl=ViewsCanvasImpl skia=true` — swap real
  en caliente; la clase a11y del hijo pasa a `ElurSkiaCanvasView`.
- `test-ir` 31/31: prop + IR-field + gate de cap (warn sin `skia`).
- Paridad `strict-mode` 17/17 ambos engines: `renderPolicy` prop y campo
  IR pasan strictProps sin warnings.

## Alternativas descartadas

- **Tipo de nodo `canvas-skia`**: rompe el vocabulario de tipos (ABI);
  la superficie es elección ortogonal del tipo — por eso es prop/policy.
- **GLSurfaceView + Ganesh**: el gate exige GPU medida; el raster CPU
  basta para el primer píxel y mantiene la superficie como View normal
  (z-order, a11y, screenshots gratis). El PoC ya midió Ganesh.
- **Reusar el SkiaRenderer del PoC (~2800 líneas)**: dibuja árboles
  completos con su propio yoga tree — acoplamiento a su bridge. El
  flat-pool JNI reutiliza el contrato ADR-0020 sin tocar el árbol.
