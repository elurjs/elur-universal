# ADR-0020: canvas — draw-list serializable (Skia opt-in)

## Contexto

`canvas` está en el vocabulario IR (ADR-0009: "canvas = Skia opt-in")
pero carecía de contrato de dibujo. La PoC Skia (`PoC/android/
skia-gpu-poc`) validó viabilidad GPU (bitmap + Ganesh) pero no definió
API. El renderer nativo completo por Skia queda como path opt-in con
su propio gate (accesibilidad); `canvas` como primitiva debe funcionar
ya en modo Platform Views y en web.

## Decisión

**El dibujo es un prop serializable, no un callback imperativo.**

- `canvas` acepta prop `draw: CanvasCmd[]` — array de comandos con
  pintura autónoma por comando (`fill`/`stroke`/`lineWidth` inline).
  Sin estado ambiente entre comandos → replay determinista en
  cualquier superficie. `save`/`restore`/`translate`/`rotate`/`scale`
  sí mutan el contexto (forma de componer transforms sin exponer
  matrices en el contrato).
- Vocabulario: `clear`, `rect` (con `radius`), `circle`, `line`,
  `path` (SVG path data), `text`, transforms. `image` queda fuera del
  MVP (recurso async — pendiente de loader Phase 1).
- Viaja como JSON embebido en `update-props.changedProps` — **sin
  cambio de ABI** (props ya son `str32(JSON)` en el wire binario).
- Reactividad gratis: `draw` bindeado a signal → el reconciler ya
  re-emite `update-props` por cambio → el backend re-replaya.

## Replay por plataforma

- **Web** (`backends/web`): `<canvas>` + `getContext("2d")`; replay
  directo 1:1. `width`/`height` props → atributos bitmap. jsdom sin
  node-canvas devuelve ctx null → replay omitido sin error.
- **SSR** (`ssr/html-applicator`): emite `<canvas width height>` —
  el draw-list no rasteriza en servidor; la hidratación adopta el
  elemento y el `update-props` del reconciler dispara el primer
  replay (mismo stream de ops).
- **Android Platform Views**: `ElurCanvasView : View` — replay en
  `onDraw` sobre `android.graphics.Canvas`; `path` via
  `androidx.core.graphics.PathParser` (SVG data → `Path`). Paint
  compartido reseteado por comando.
- **Skia opt-in** (futuro, gate ADR-0009): el mismo `CanvasCmd[]` se
  ejecuta sobre `SkCanvas` — el contrato no cambia, solo el target.

## Alternativas descartadas

- **Callback `onDraw(ctx)` imperativo**: el contexto vive en el host;
  un callback JS exigiría marshaling ida-vuelta por frame y una API
  dual JS↔nativo. El draw-list viaja una vez en el batch del frame.
- **Draw ops como DisplayOps del Display List**: contaminaría el ABI
  con vocabulario de pintura (no estructura); como prop JSON el ABI
  queda intacto y los backends que no implementan canvas ignoran el
  prop sin romperse.
- **Estado ambiente estilo Canvas2D** (`fillStyle` global + comandos
  sin color): replay no determinista ante diff parcial — cada comando
  autónomo hace el replay idempotente.

## Verificación

- `tests/unit/test-canvas.test.ts` (jsdom + ctx 2d stub): replay de
  `clear/rect/circle/line/text`, signal reactivo → re-replay por
  rAF, tolerancia a `getContext` null.
- Demo live (`examples/ssr`): `<canvas draw=${drawing}>` reactivo —
  la barra crece con el contador tras hidratar.
