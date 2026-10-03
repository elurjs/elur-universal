# ADR-0120 — Pipeline de layout en unidades lógicas + PointScaleFactor

Estado: implementado — 2026-10-02. `DL_ABI_VERSION` 9 → 10.

## Contexto

ADR-0110 dejó diferida la migración a `YGConfigSetPointScaleFactor`: el
pipeline corría en px físicos — viewport `widthPixels`, `yogaSetStyle`
aplicaba `× density` a todo valor numérico, y los rects emitidos iban
directo a `LayoutParams`. Eso producía dos problemas:

1. **Doble unidad en el contrato**: los estilos JS ya eran lógicos (dp)
   en Kotlin (`ElurListView`, `applyStyle`) pero el árbol Yoga corría en
   px — dos interpretaciones del mismo número según dónde aterrizara.
2. **Rounding a la salida**: Kotlin truncaba (`toInt()`) el rect
   acumulado — errores de hasta 1px por nodo sin garantía de que padres
   e hijos cayeran en el mismo grid.

## Decisión

El árbol Yoga corre en **unidades lógicas** (px/density), igual que
React Native (points/DIP):

- `yogaSetViewport(w,h,ρ)` divide el viewport físico por ρ y fija
  `YGConfigSetPointScaleFactor(config, ρ)` — Yoga redondea el borde
  **absoluto** de cada nodo al grid de px físicos (padres e hijos
  consistentes, sin drift acumulado).
- `yogaSetStyle` aplica el valor numérico **sin escalar** — las claves
  unitless (`aspectRatio`, `flexGrow`, `flexShrink`, `opacity`…)
  ya no son un caso especial conceptual: nada se multiplica.
- Contratos JNI de host siguen en px (Android mide/posiciona px):
  `measureLeaf`/`baselineLeaf` convierten `w,h → w·ρ` al entrar y
  `resultado → /ρ` al salir.
- El op `layout` del wire ahora viaja en **unidades lógicas** —
  `applyLayout` hace `Math.round(v·ρ)` una sola vez por rect. Esto es
  el cambio de contrato que motiva el bump de ABI: un decoder viejo
  interpretaría los valores como px (UI encogida ρ×).
- `ElurListView` ya era lógico internamente (`×density` por campo) —
  sin cambios; la migración lo deja consistente con el resto.

## Verificación (emulador, 2026-10-02, API 35, density=2.625)

Traza `[trace] layout id=N x=… px=l,t,w,h` con ambas unidades:

- `x=329.5238` lógico → `865px` exacto (329.5238×2.625 = 865.000).
- `w=100.190475` → `263px` exacto; `h=9.904762` → `26px` exacto.
- Cada coordenada lógica emitida es un múltiplo exacto de 1/ρ — el
  snapping de PointScaleFactor queda observado, no supuesto.
- Baseline id=15 → `67.0px` por StaticLayout, devuelto `67/2.625`
  lógico a Yoga.
- Features Yoga 3.2.1 intactas: RTL+padding lógico, content/border-box,
  `display:contents`, `position:static`, aspectRatio ambas direcciones.
- `test-wire-corpus` regenerado (header `454c0a`), paridad 68/68 en
  QuickJS y Hermes, `assembleDebug` verde.

## Consecuencias

- El wire `layout` es lógico: cualquier host nuevo (desktop/Skia)
  convierte con su propio factor — el árbol deja de ser
  Android-px-específico.
- `density` se captura por `yogaSetViewport` — un cambio de densidad en
  caliente (mover ventana entre monitores) re-emite el viewport y
  reconfigura el factor.
- Oráculo de layout (`native/layout-oracle`) corre a factor 1 —
  certifica geometría lógica; el snapping a grid queda cubierto por la
  verificación on-device.

## Referencias

- ADR-0110 (bump 3.2.1 — esta era su deuda diferida), ADR-0118
  (vocabulario 3.2.1 — los nuevos valores lógicos heredan esta
  semántica), ADR-0018 (árbol nativo), RN `PixelUtil` como referencia
  de diseño.
