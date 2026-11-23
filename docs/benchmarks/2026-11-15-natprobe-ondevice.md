# Verificación on-device — medida nativa, switch variants y lista/scroll (ADR-0215/0216)

- **Fecha**: 2026-11-15
- **Entorno**: emulador `Pixel_7` (`emulator-5554`), KVM, API 36, 1080×2400
- **Paquete**: `com.elur.natprobe.dev` (app `examples/natprobe`, engine quickjs-ng,
  `am start --es appAsset elurNatprobe.js` con bundle en `/data/local/tmp`)
- **Build**: `app-debug.apk` del árbol del día (incluye los fixes de esta sesión)
- **Evidencia**: logcat `[natprobe]`/`[elur-bridge]`, `dumpsys activity top`,
  screencaps `/tmp/natprobe_*.png`

## 1. Bugs de host encontrados y corregidos con esta evidencia

| Bug | Síntoma | Fix |
| --- | --- | --- |
| `swapSwitchVariantIfNeeded`/`swapScrollOrientationIfNeeded` copiaban `layoutParams` nulo | NPE fatal al montar (`update-props` antes que `insert-child`) | copiar params solo si no nulos — `ElurRenderer.kt` |
| `yogaRowLayout` forzaba el ancho raíz al spec de Android | filas `WRAP_CONTENT` horizontal medían 0 (UNSPECIFIED→0) o pantalla completa (AT_MOST) | `ElurRowYoga.layout` recibe `forceWidth` solo con `EXACTLY`; `elurYoga.cpp` deja el ancho al template y clampea al bound |
| Hojas `switch` medidas por `tryMeasureTextOffUi` | `CompoundButton` es `TextView` con texto vacío → 0×0, invisibles | excluir `CompoundButton` del path off-UI |
| `pendingZero` solo re-medía `TextView` con texto | un control sin texto medido a 0 antes de existir su View jamás se re-medía | `hasIntrinsic` cubre `CompoundButton`/`SeekBar`/`ProgressBar`/`ElurEditText` |
| `android.widget.Switch` bajo `Theme.Material3` mide w=0 | sin drawables de thumb/track del estilo framework | `SwitchCompat` (styled por `?attr/switchStyle` del tema Material3) |

## 2. Resultados verificados

| Feature | Evidencia |
| --- | --- |
| `NodeRef.measureInWindow` | `rect: x=14 y=97 w=363 h=17` (tap en "Medir") |
| Payload scroll completo | `campos: y,x=true vh=true vw=true ch=true cw=true` |
| Lista horizontal + paging | swipe → snap a "Página 2" … "Página 6" (`PagerSnapHelper`) |
| `scrollLeft` de lista | `listX` en vivo 0→269 con `cw=1801 vw=362` |
| `endReached` lista nativa | `list endReached x1` al llegar a página 6 |
| `endReached` scroll-view | `endReached x1`/`x2` en logcat |
| `refresh` + prop `refreshing` | `refresh x1` + spinner visible en captura |
| `inverted` | `msg 9`, `msg 8`, `msg 7` en orden descendente |
| `columns=3` | grid `#0…#14` en 3 columnas sobre RecyclerView |
| `switch` / `checkbox` / `radio` | bounds no-cero (133×121 / 89×89 / 89×89 px) y `@change` → `switch → true` |

## 3. Evidencia Linux (mismo día, GTK4 sobre `DISPLAY=:0`)

`elur-linux` (host GTK4 real, `examples/natprobe` → `elurApp.js`):

| Feature | Evidencia |
| --- | --- |
| Montaje + widgets | ventana GTK viva, `switch → true` por toggle real |
| Lista horizontal | filas en x=8,324,640… dentro de GtkScrolledWindow propio |
| `scrollLeft` lista | `listX` en vivo 0→1526→0 con gesto real (`cw=1888 vw=392`) |
| `columns=3` | 3/fila, celdas 112.67+margin=362 exacto (`cols-fix`) |
| `inverted` | hijos y=145,110,75… (column-reverse) + stick-to-end |
| `endReached` lista + scroll-view | `list endReached x1`, `scroll-view endReached x1` |
| Payload scroll | `campos: y,x,vh,vw,ch,cw` todos true |
| `dev --target linux` | 2 ciclos edit→`rebuilding`→`ventana relanzada ok=true`→mount |

Bugs cerrados con esta evidencia (path JS de `list`, host sin `native-list`):

- **`display:contents` rompía listas con eje propio**: las filas flotaban
  en la columna padre; `horizontal`/`inverted`/`columns` no tenían caja.
  El reconciler ya no emite `contents` cuando la lista declara
  props/eventos de eje (`needsBox`, `reconciler.ts`).
- **`list` era GtkFixed sin viewport**: swap perezoso a
  GtkScrolledWindow+fixed interno al recibir props/bind de eje
  (`ensureListScroller`), reusa policy/paging/inverted/refresh/metrics
  ya codificados para `scroll-view`.
- **`columns` wrappaba a 2 por margin**: Yoga hace wrap con
  basis+margin pero shrink solo con basis → `flexBasis` absoluto
  `layW/N − marginH` recalculado en `relayout` (semántica `1fr` real).

## 4. Nota operativa

En dev-mode el host prefiere `/data/local/tmp/elurSignals.js` al asset del APK
(`MainActivity.kt`). Un tmp stale de 2026-10 (sin `Owner`) enmascaraba el bundle
nuevo y producía `TypeError: not a function` en `renderEntry`. Al probar bundles
custom: pushear siempre `generated/elurSignals.js` actual junto al bundle de app.
