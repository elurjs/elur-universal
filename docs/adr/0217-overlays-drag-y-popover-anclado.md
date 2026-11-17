# ADR-0217 — Drag-to-dismiss del bottom sheet y popover/tooltip anclados en la capa de overlays

Fecha: 2026-11-15 · Estado: aceptado

## Contexto

ADR-0200 dejó como fase siguiente el drag del bottom sheet y los
overlays flotantes anclados. Las primitivas headless de ADR-0205
(`createPopover`/`createTooltip` en `src/primitives/controls.ts`) cubren
el patrón *en flujo* — trigger + panel `display:none|flex` — y su propio
contrato declara que «el posicionamiento flotante pertenece a la capa de
overlays». La brecha real era la capa flotante.

## Decisión

1. **`createBottomSheet` con drag DOM-free** (`dragToDismiss`, default
   `true`; `closeThreshold`, default 96 unidades lógicas):
   - El sheet enlaza `@pan` y `style.translateY` a un `signal`. En
     `move` traslada `max(0, dy)`; en `end` con `dy >= closeThreshold`
     cierra si `dismissible`, si no vuelve a 0; en `cancel` vuelve a 0.
   - No usa opcodes ni código de host nuevo: `pan` ya es vocabulario
     (ADR-0179) y `translateY` es StyleKey post-layout con binding
     (ADR-0024/0038) — funciona igual en Web, Android y Linux.
   - Un handle visual (barra de 40×4) solo se renderiza con drag activo.
2. **`createAnchoredPopover`** (nuevo en `src/overlays`, nombre distinto
   del `createPopover` de ADR-0205 para no colisionar el surface):
   - `anchor`: `NodeRef` (medido con `measureInWindow` al abrir) o
     `NodeRect` ya medido; `placement` `top|bottom` (default `bottom`);
     `gap` (8) y `maxWidth` (320).
   - `prepare`/`afterMount` en `createModalLike` (hooks nuevos,
     opcionales): `prepare` mide el ancla antes del mount; `afterMount`
     mide el propio popover para `placement:"top"` (única vía DOM-free
     de conocer su alto — `translateY` porcentual no existe en el
     vocabulario y Yoga no aplica transforms porcentuales).
   - Sin ancla cae al frame modal centrado. Comparte contrato modal:
     backdrop dismissible, back interceptado, inert del fondo.
3. **`createAnchoredTooltip`** (mensaje + ancla + `duration`, default
   2000 ms): mount `modal:false` (sin inert ni back), `live:"polite"`,
   autodestruye. La activación (longPress/hover/focus) sigue siendo
   decisión de la app — el tooltip overlay solo posiciona y muestra.
4. **`createModalLike` admite mount asíncrono**: `open()` sigue
   devolviendo la misma promesa; el mount diferido se guarda con
   `mountPending` para que `close()` durante la medida cancele limpio y
   `open()` reentrante no duplique mounts.

## Alternativas descartadas

- **Drag nativo por host** (BottomSheetBehavior en Android, gesto GTK):
  exigiría vocabulario/ops nuevos por una semántica que el `pan` ya
  expresa; la versión DOM-free cubre los tres hosts hoy y no impide una
  aceleración nativa futura bajo el mismo contrato.
- **Flip automático `top|bottom` por viewport**: el viewport llega por
  `viewport()` pero el alto del popover solo existe post-medida; se
  optó por `placement` explícito + corrección post-mount, documentado.

## Consecuencias

- `elurAppSurface` exporta `createAnchoredPopover`/`createAnchoredTooltip`
  (allowlist `--expose` de `gen:all`).
- Sin cambio de contrato wire/IR/eventos: no hay bump de versión.
- Cobertura: `tests/unit/test-overlays.test.ts` (7 casos nuevos) y
  `tests/parity/app-layer.js` (drag + ancla bajo QuickJS-ng).
- Pendiente declarado: overlays SDUI (envelope montado en overlay-host)
  y `ContextMenu`/`Loading` de la lista P1.2.
