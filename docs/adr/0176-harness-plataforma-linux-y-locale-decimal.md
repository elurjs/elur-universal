# ADR-0176: Harness de plataforma Linux (T6) + bug de locale decimal

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

El carril T6 (certificación de plataforma real) solo existía en
Android: `cli/tck-platform-android.mjs` verifica boot, accesibilidad,
imágenes, IME, scroll real, memoria, geometría y lifecycle contra un
dispositivo físico. Linux no tenía equivalente — sus gaps se
descubrían a mano o no se descubrían.

## Decisión

`cli/tck-platform-linux.mjs` + `cli/tck-linux-atspi.py` (probe
pyatspi): lanza `elur-linux` sobre la sesión X real, levanta un
servidor de imágenes local (:8377) y corre las mismas familias de
checks que el carril Android:

- **BOOT/WIN**: árbol AT-SPI poblado + frame 420x900.
- **A11Y**: `label`→accessible-name en image/text-input; `accessible=false`
  fuera del árbol.
- **IMG-\***: píxeles leídos por screenshot (PIL ImageGrab) en los
  extents AT-SPI — remote (verde), data: (rojo), asset local (azul),
  error (placeholder), slow con hold→release (waiter single-flight).
- **FONT/I18N**: textos por contenido contra `tests/i18n/corpus.json`.
- **IME**: focus + `insertText` AT-SPI → el entry muestra el texto.
- **SCROLL**: wheel real por XTest sobre el scroll pane → la ventana
  virtual JS materializa filas nuevas.
- **MEM**: VmRSS antes/después del scroll.
- **GEOM**: `wmctrl -e` resize → el frame sigue.
- **LIFECYCLE**: SIGKILL + relaunch → re-init limpio.

Reporte en `docs/benchmarks/tck-platform-linux-<fecha>/`.

## Gaps de plataforma descubiertos (documentados, no fail)

| Gap | Evidencia | Estado |
| --- | --- | --- |
| `label` en `text` no sobreescribe el accessible-name | AT name = texto visible ("TCK plataforma"), no `tck:title`. GtkLabel es su propia fuente de nombre en GTK4. Funciona en image/text-input. | Gap declarado — el check localiza `text` por contenido |
| `dir` prop sin soporte | Host log: `prop sin soporte aún: dir@row` | Gap declarado — TCK-RTL = INFO |
| `as` prop sin soporte | `prop-pendiente sin soporte aún: as@text` — sin rol heading | Gap declarado |
| `XY_SCREEN` extents siempre (0,0) | GTK4 no reporta posición de pantalla vía AT-SPI; `XY_WINDOW` sí | Workaround: origen vía `xwininfo -name`, coords = org + XY_WINDOW |

## Bug real corregido: locale decimal en payloads JSON

El primer run verde del scroll expuso un bug del host: `onScrollChanged`
y `emitPointer` emitían `snprintf("%.4f")` directo — en locale `es_ES`
produce `"y":369,5811` (coma decimal), **JSON inválido** → `e.data`
undefined → `scrollFeed` congelado en `{y:0}` → la lista virtual nunca
re-ventanaba (filas 0-5 para siempre) y los handlers `@scroll` recibían
`undefined`.

Fix: `g_ascii_dtostr` (punto decimal garantizado), mismo patrón que
`contextmenu`, `input`/slider y `cssNum` ya usaban — dos emisores se
escaparon al fix original.

Android no tiene el bug: su feed de scroll viaja por el canal binario
CESM (`callEventHandlerSlots` con `doubleArrayOf`), nunca por JSON
formateado.

## Verificación

```
17 PASS, 0 FAIL — docs/benchmarks/tck-platform-linux-2026-10-13/
TCK-SCROLL: max fila 5→29 con wheel real por XTest
```

Sesión+módulos TCK Linux: 35/35 + 17/17 tras el fix.

## Consecuencias

- `tests/tck/platform.ts`: el host de imágenes es `127.0.0.1` en Linux
  (10.0.2.2 es el alias host-only del emulador Android) — resuelto por
  `ElurBridge.platform` en runtime.
- El check TCK-IMG-ERROR acepta "no es bitmap cargado" (Android pinta
  placeholder gris; Linux deja el bg del nodo — ambos son "sin imagen").
- Entrada `test:tck-platform-linux` pendiente de añadir a package.json
  si se quiere en CI (requiere sesión X + AT-SPI; en CI correría bajo
  Xvfb, pendiente).
