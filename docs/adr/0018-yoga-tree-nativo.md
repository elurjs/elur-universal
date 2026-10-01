# ADR-0018 — Árbol Yoga único en C++ (P1-TREE)

**Estado**: Resuelto (Phase 1) — sin cambio de ABI (usa op 17 ya reservada)

## Contexto

El renderer Kotlin mantenía un segundo árbol de Yoga vía las bindings
Java (`com.facebook.yoga:yoga:2.0.1`): cada op estructural mutaba Views
**y** YogaNodes; `calculateLayout` corría en el UI thread tras cada
frame. El doc (P1-TREE) exige: `YGNodeRef` por nodo en C++, un solo
árbol compartido por el path Platform Views y el futuro path Skia
opt-in (ADR-0009), y layout fuera del UI thread.

El `.so` del aar yoga solo exporta símbolos JNI (la C API va con
visibility hidden) — no sirve para uso nativo.

## Decisión

- **yogacore vendored**: `cpp/yoga/` = yoga fuente compilada estática
  en ambos (vendored era 2.0.1 al escribir este ADR; actualizado a
  3.2.1 por ADR-0110)
  bridges.
- **`elurYoga.{h,cpp}`** (engine-agnostic): `id → {YGNodeRef, type}`.
  Los bridges observan el stream de ops en `flushOps` (`yogaObserveOp*`
  en los walkers del encoder): create/insert/remove/move/delete +
  update-style (estilos geométricos; los visuales los aplica Kotlin a
  la View como antes).
- **Layout en el hilo JS**: tras el encode, `yogaLayoutIfDirty` corre
  `YGNodeCalculateLayout` y **appenda ops `layout` (ABI 17)** al mismo
  frame — Kotlin las aplica como LayoutParams absolutos
  (x,y relativos al padre → margins; hijo de ScrollView → alto
  explícito + minHeight, igual que antes).
- **Viewport**: Kotlin reporta `bridge.setViewport(w,h,density)` al
  primer layout y en resize; el árbol es nativo, así que un resize sin
  ops pendientes emite un frame layout-only (`frame=0`) directo al
  renderer — no necesita pasar por JS.
- **Medición de hojas** (text, image, text-input, switch, slider, y
  button cuando absorbe label): `YGNodeSetMeasureFunc` → JNI →
  `ElurRenderer.measureNode` → `view.measure()` (specs mapeados desde
  YGMeasureMode). Corre en el hilo JS; View.measure no exige UI thread.
- **Kotlin queda como aplicador puro**: desaparecen `yogaNodes`,
  `YogaNodeFactory`, `measureFunction`, `calculateAndApplyLayout`,
  `applyYogaLayoutRecursive` y la dep `com.facebook.yoga` sigue solo
  como fuente implícita de `libyoga.so` — **ya no se usa**: el
  framework tiene su propio yogacore.

Diferencias deliberadas vs. el código anterior:

- `update-style` ahora marca dirty → un cambio de estilo **sí**
  recalcula layout (antes solo relayout en ops estructurales). Más
  correcto y más barato que un frame extra.
- `flexGrow`/`flexShrink` son unitless: ya no se multiplican por density
  (bug latente en el mapper Kotlin — quedaba enmascarado porque todas
  las crecían igual).

## Verificación (emulador Pixel_7 x86_64, 2026-09-11)

- Tasks app completa en ambos engines: render inicial, toggle switch
  (fila pasa a Hechas), nav a tab Hechas con 3 ítems posicionados.
- Layout emitido nativo: `frame=0 ops=15` tras setViewport en init;
  ops 17 aplicadas por Kotlin.
- enc-parity sigue byte-exacta (`encodeOps` no toca el árbol).
- typecheck + 201 unit + 12 parity runs (qjs + hermes-hbc) verdes.

## Path Skia (futuro)

El árbol ya es C++: el backend Skia (ADR-0009) leerá `YGNodeLayout*`
directo nativo — sin pasar por ops ni por Kotlin — y consumirá la op 17
que ya viaja en el ABI para Platform Views.

## Alternativas descartadas

- **link contra libyoga.so del aar**: solo exporta JNI — la C API va
  oculta.
- **mantener Java Yoga para platform-views y C++ para Skia**: la
  duplicación que P1-TREE explicita eliminar (syncYogaTree Kotlin/C++).
- **árbol único en Kotlin con bindings JNI**: sigue calculateLayout en
  UI thread + JNI por nodo — justo lo que se sale.
