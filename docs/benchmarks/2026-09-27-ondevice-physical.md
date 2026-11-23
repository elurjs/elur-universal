# Validación on-device física — tap E2E, A/B nativo vs JS, TalkBack, IME

- **Fecha**: 2026-09-27
- **Dispositivo**: `25100RA69G` (charoite, Xiaomi/Redmi) — **hardware físico**,
  USB `1-2`, pantalla 1080×2392 @450dpi, MIUI/Android.
- **Artefacto**: `app-debug.apk` sha256 `326e9826c11b7434cd07a5be2f6126c61d00bb7858d0cc64348ce69bd038ebab`
  (corrida A/B; incluye la instrumentación `ElurTrace` **apagada** durante
  el benchmark — solo se activa con `--ez trace true`, que el script no pasa).
  Asset `elurApp.js` (feedstress), engine **quickjs-ng**, fp `9e1affc3`.
- **Raw**: `docs/benchmarks/raw/2026-09-27-ab-nativeList/` (6 réplicas:
  boot, lane, logcat, gfxinfo, framestats.csv, meminfo, screen.png).

## 1. Traza del tap físico — cadena completa probada

Extra `trace` activa `ElurTrace` (hop por hop en logcat). Tap real por
`input tap` sobre el switch de la fila #1, carril **nativo**:

```
12:34:55.407  ElurTrace  [trace] touch down x=720 y=760 t=804658918
12:34:55.418  ElurTrace  [trace] touch up   x=720 y=760 t=804658918
12:34:55.422  ElurTrace  [trace] click→js event=change handler=rowToggle origin=user
12:34:55.423  elur-bridge [js] [feed] rowToggle key=1 on=true
12:34:55.438  ElurTrace  [trace] commit→apply frame=930 ops=ListUpdate
12:34:55.438  ElurTrace  [trace] adapter update key=1
```

`touch → click → handler → modelo → commit(ListUpdate) → adapter` en
~31 ms (down→update). El `key=1` del handler y del `adapter update`
coinciden — la op transporta el ítem correcto.

Carril **JS** (`--ez nativeList false`, mismo gesto):

```
12:35:41.504  touch down → 41.509 touch up
12:35:41.522  click→js handler=rowToggle
12:35:41.522  [js] rowToggle key=1 on=true
12:35:41.538  commit→apply frame=149 ops=UpdateProps
```

La diferencia estructural entre carriles es la esperada por contrato:
nativo emite `ListUpdate` → `ElurListView.updateItem` (rebind por key);
JS emite `UpdateProps` sobre la view del switch. Ambas cadenas cierran.

### Latencia input→aplicación (n por tap sobre switch)

Medida entre `touch down` (MotionEvent) y el log del hop destino —
**cota superior** (incluye emisión de logcat, ~ms de grano):

| Carril | n | touch→handler p50 | touch→commit/adapter p50 | max |
| --- | --- | --- | --- | --- |
| nativo | 4 | 23 ms | 43 ms (adapter) | 46 ms |
| JS | 6 | 17 ms | 46 ms (commit) | 85 ms |

El máximo del carril JS (85 ms) es un outlier único; el resto 31–48 ms.
n pequeño — suficiente para orden de magnitud, no para percentiles serios.

## 2. A/B lista nativa vs JS — scroll sostenido

`cli/run-device-ab.sh 3`: 3 réplicas por carril, cold start por réplica,
carril **verificado por evidencia** (`natlist_attach` 1 vs 0, no por el
intent), 8 swipes idénticos (540,1800→540,700, 250 ms) + feed con ticker
LIVE activo. `benchmark=true` (sin `[binary-perf]` ni traza).

| Métrica (gfxinfo) | nativo r1/r2/r3 | JS r1/r2/r3 |
| --- | --- | --- |
| Frames renderizados | 1583 / 1583 / 1577 | 1543 / 1567 / 1551 |
| Janky frames | 2 (0.13%) ×3 | 5 (0.32%) ×3 |
| p50 | 9 / 9 / 9 ms | 9 / 9 / 8 ms |
| p90 | 16 / 15 / 14 | 14 / 14 / 14 |
| p95 | 21 / 17 / 15 | 16 / 15 / 15 |
| p99 | 38 / 32 / 36 | **53 / 46 / 53** |
| Missed Vsync | 1 / 0 / 1 | 3 / 2 / 3 |
| TOTAL PSS | 131 / 131 / 132 MB | 136 / 139 / 137 MB |
| Native Heap | 25.6 / 25.0 / 25.1 MB | 28.4 / 28.9 / 28.8 MB |

**Lectura**: p50 idéntico (el grueso son frames de ticker, no de scroll).
En la cola el carril nativo es consistentemente mejor: p99 ~35 ms vs ~51 ms,
jank 0.13% vs 0.32%, −3.4 MB de heap nativo. No es una diferencia
espectacular — 8 swipes de 250 ms es un estímulo moderado — pero es
consistente en las 3 réplicas y favorece al carril nativo en todas las
métricas de cola. Ningún carril sostiene 60 Hz estricto durante el burst
(p95 >16.6 ms en ambos) — honestidad: el dispositivo ya marca `Janky`
>0 en idle-ish por el ticker del HUD.

## 3. TalkBack

- TalkBack estaba instalado pero deshabilitado; se habilitó
  (`enabled_accessibility_services`), se exploró una fila con un tap y
  TalkBack **produjo anuncio hablado** (TTS/earcon en audio — evidencia:
  `MediaCodec`/`AudioTrack` de `marvin.talkback` activos tras el tap).
  El árbol de accesibilidad está poblado: el renderer usa Views nativas.
- **Limitación**: el texto anunciado no es capturable a nivel de log sin
  verbose de TalkBack; y `feedstress` **no declara props `label`** —
  el contrato §1.4 (`label` → `contentDescription`,
  `ElurRenderer.kt:1433`) existe pero el ejemplo no lo ejerce. La
  *calidad* del anuncio queda sin certificar.
- Servicio restaurado tras la prueba (`Enabled services:{}`).
- **Hallazgo**: `uiautomator dump` no puede obtener el árbol de
  `feedstress` — `could not get idle state`: el ticker del HUD commitea
  cada frame y la ventana nunca queda idle. Los servicios de
  accesibilidad reciben eventos igual (TalkBack anunció), pero tooling
  que espera idle (uiautomator, tests espresso-like) queda hambreado.
  Considerar pausable el ticker del HUD cuando nadie lo mira.

## 4. IME / texto

Con `examples/tasks` montada (shell de tabs + `text-input`):
- Tap en `Nueva tarea…` → Gboard se abre, `dumpsys input_method`:
  `mInputShown=true`, `CursorAnchorInfo` con bounds del EditText nativo.
- `input text "hola elur"` → texto comiteado visible con cursor.
- Tap en `AÑADIR` → la tarea **"hola elur" aparece en la lista**:
  IME → EditText → evento → modelo (`tasks` signal) → commit → fila.
  El ciclo input→modelo→UI funciona con texto real, no solo taps.

## 5. Bug encontrado y corregido

`examples/tasks/app.ts` devolvía `{router, routes, shells}` — sin el
`handlers: Record` que `RoutedApp` exige. Resultado: `mountEmbeddedApp`
reventaba en `createScreenHost` (`cannot set property '__elur_tab:pending'
of undefined`) y la app no montaba — **la rama routed+shell nunca había
corrido embebida** (el ejemplo nunca era referenciado por un entry).
Fix: el ejemplo entrega `handlers: {}` (el mount rellena el registry);
tras el fix la app monta con shell de tabs funcional en el dispositivo.
`tsc` lo atrapa (`entry-ime.ts` falló el typecheck antes del fix) — el
ejemplo quedó fuera del grafo de imports y por eso el error era latente.

## 6. Instrumentación `ElurTrace`

Se conserva como tooling de diagnóstico permanente: gated por el extra
`--ez trace true` del intent (sin persistencia en prefs, cero emisiones
apagada). Hops: touch (dispatchTouchEvent), click→js (callEventHandler,
solo discretos), commit→apply (binario y JSON), adapter (splice/update/
move). Uso:

```
adb shell am start -n com.elur.universal.dev/com.elur.universal.MainActivity \
  --es engine quickjs --es appAsset elurApp.js --ez trace true
```

## Gates restantes

- Percentiles de latencia input→visible con n estadístico real (aquí n≤6,
  cota superior por logcat; la métrica honesta necesita timestamps de
  presentación del frame, e.g. FrameTimeline del gfxinfo CSV correlacionado
  por vsync).
- TalkBack con `label` poblado (ejemplo que ejerza §1.4) y captura del
  texto anunciado.
- Scroll sostenido más largo (>8 swipes) si se quiere jank sostenido.
