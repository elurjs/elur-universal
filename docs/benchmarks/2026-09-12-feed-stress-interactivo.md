# Feed stress interactivo — app real visible bajo carga

- **Fecha**: 2026-09-12
- **Entorno A (emulador)**: `sdk_gphone64_x86_64` (Pixel 7 AVD),
  Android 15 (API 35), x86_64, build `debug`, engine **QuickJS-ng**.
- **Entorno B (físico)**: Xiaomi/Redmi `charoite` (modelo 25100RA69G,
  MediaTek gama media), Android **16 (API 36)**, arm64-v8a, build
  `debug`, MIUI — display capeado a 60Hz, batería 18%, memoria bajo
  presión (134MB libres, swap 4.2GB).
- **App**: `tests/device/feed-stress.ts` → `elurFeedStress.js`
  (`am start -e appAsset elurFeedStress.js --ez benchmark true`;
  en dev el bundle también se lee de `/data/local/tmp` vía `adb push`).
- **Diferencia con `stress.ts`**: aquello era una suite headless de
  escenarios sintéticos; esto es una **app real e interactiva** — feed
  virtualizado con imágenes remotas, switches, botones, navegación a
  detalle, springs y swipe-back, operada por gestos reales
  (`input tap`/`input swipe`/`input keyevent`).

## Qué ejercita

| Área | Cómo |
| --- | --- |
| ``ui` `` + signals | toda la UI es templates con bindings reactivos |
| Lista virtualizada | 600→1600 items, ventana por `scrollY` (px→dp) |
| Imágenes remotas | thumb por fila + hero en detalle (loader async) |
| Churn | `+500` append, `BURST×300` updates masivos, `LIVE` por frame |
| Worklet | barra de progreso por frame + `upd` counter |
| Springs | detalle: 6 barras con `withSpring` (targets 40+i·48) |
| Router/nav | `/` feed, `/item/:id` detalle, `stack` shell |
| Back | ATRÁS, gesto de borde del sistema (`__elur_back`), edge-drag custom |

## Sesión observada (gestos reales)

1. Mount: 600 items, feed visible con imágenes cargando async.
   `upd` crece por el worklet (barra + likes cada 15 frames).
2. Tormenta de scroll ×8 swipes: `scrollEv` 34 (antes del coalescing:
   432 — la cola JS llegaba con segundos de retraso). Ventana montada
   cubre la visible (`vis 83-120` sobre items ~102-113).
3. `+500` ×2 → `items 1600`. `BURST×300` → `upd 975→` visible.
4. Tap VER → detalle: hero remoto cargado, `♥ N` del item, 6 stubs.
5. Tap ANIMAR → springs: 6 barras escalonadas (40→280px). `runner=on`.
6. Back por gesto de borde → `__elur_back` → `router.back()` → feed
   con posición de scroll preservada.
7. Swipe-back custom (finger-following): captura mid-gesto muestra la
   top trasladada y la prev en parallax −30%→0; commit → feed.

## Métricas (sesión interactiva completa)

### Emulador (API 35, x86_64)

| Métrica | Valor |
| --- | --- |
| gfxinfo frames | ~8900 totales, jank **17.7%** |
| Percentiles | p50=16ms, p90=20ms, p99=31ms |
| Missed Vsync | 4 · Slow UI 155 · Slow draw cmds 717 |
| meminfo | PSS **164MB**, native heap 91MB (1600 items + imágenes) |
| scrollEv coalesced | 34 (vs ~432 sin coalescing en tormenta similar) |
| fps app (stats overlay) | 26–39 bajo churn continuo |

### Dispositivo físico (API 36, arm64, MediaTek, 60Hz)

Sesión: cold start → tormenta scroll ×6 → nav a detalle (#93) →
springs → back por `KEYCODE_BACK` → feed restaurado con scroll
preservado.

| Métrica | Valor |
| --- | --- |
| gfxinfo frames | 3946, jank **8.0%** (legacy 42.5%) |
| Percentiles | p50=15ms, p90=44ms, p99=81ms |
| Missed Vsync | **0** · Slow UI 314 · Slow bitmap uploads 43 |
| meminfo | PSS **154MB**, native heap **27MB** (vs 91MB en emulador) |
| scrollEv coalesced | 12 en tormenta de 6 swipes |
| fps overlay | ~15-27 feed bajo churn, ~45-56 en detalle/tránsito |

**Comparación físico vs emulador**: jank mejor (8% vs 17.7%), p50
similar, p90 peor (44 vs 20ms) — distribución bimodal: la mayoría de
frames van holgados pero los picos son más altos (GC de ART frecuente
bajo presión de memoria + decodificación de imágenes). El physical
confirma el diagnóstico: el cuello es throughput del hilo JS + costes
de apply en main, no el render (GPU p50=4ms).

## Bugs encontrados por esta prueba (todos fixeados)

1. **`#RGB` corto en Android**: `Color.parseColor` no soporta `#111` —
   `parseElurColor` ahora expande 3→6 dígitos. Sin esto, fondos y
   `color:#fff` caían a fallback (header invisible).
2. **Contenedor `list` de altura 0**: `View.draw()` retorna early en
   h=0 → las filas posicionadas absolutas nunca dibujaban. Fix Yoga:
   contenedor con hijas y h/w=0 emite bounds que cubren sus hijas.
3. **Medida de hojas vacías**: `update-text`/`update-props`/bitmap
   async no marcaban el leaf Yoga → se medían sin contenido y la
   medida quedaba cacheada (textos 0px). Fix: re-medida post-apply
   (`yogaMarkLeafDirty` desde main tras aplicar el batch) +
   redirect de label absorbido por `button` (`g_absorbedByButton`).
4. **Backpressure de `onScroll`**: ~430 eventos encolados en JsThread;
   la ventana montada quedaba ~130 items por detrás del scroll real.
   Fix: `JsThread.postCoalesced` latest-wins; `onScroll` y SeekBar
   `fromUser` usan `callHandlerWithStringCoalesced`.
5. **Interpolación de arrays en ``ui` ``**: `${items.map(...)}` →
   `[object Object]`. Fix: ``ui` `` acepta arrays en posición de hijo
   (ADR-0027).
6. **Scope de signals por fila**: los `effect` re-buscaban la signal en
   `ctx.signals` tras el restore → updates emitían `♥` vacío. Fix:
   capturar `sig`/`scope` al render (ADR-0027).
7. **NPE `insertChild` Button-label**: `setText` sobre Button sin
   `LayoutParams` (el op llega antes que `row→button`). Fix: LP
   WRAP_CONTENT defensivo.
8. **Label de Button invisible**: `minHeight`+`padding` del tema (48dp)
   sobre altura forzada por Yoga (56px) dejaban 0px al Layout de
   texto → pill vacía. Fix: `createNode` resetea `minHeight`,
   `minimumHeight`, `includeFontPadding` y padding — el tamaño lo
   impone Yoga; la app declara `height` explícita.
9. **Crash `YGNodeInsertChild` en swipe commit**: "Child already has a
   owner" — `popPreview` re-monta la screen previa sin delete previo.
   Fix: `yogaInsertChild` hace detach si el hijo ya tiene owner; el
   lado Kotlin hace `removeView` correspondiente (antes hacía skip
   silencioso → divergencia View/Yoga).
10. **Edge-drag muerto sobre zonas sin hijos touchable**: con
    `mFirstTouchTarget == null` el stream MOVE/UP va directo a
    `onTouchEvent` sin pasar por `onInterceptTouchEvent` → el recognizer
    no detectaba el slop. Fix: detección en ambos paths + `return true`
    en DOWN para sostener el stream.

### Encontrados en el dispositivo físico (API 36)

1. **Back del sistema finalizaba la app en vez de popear** — solo en
    API 36: `onBackPressed()` (deprecated) ya no se invoca; sin
    `OnBackInvokedCallback` registrado el sistema aplica su default →
    finish → launcher. En API 35 aún pasaba por el path legacy y
    funcionaba. Fix: `MainActivity` registra/desregistra el callback
    según `navDepth` derivado de ops `nav-push`/`nav-pop`/`nav-replace`
    en `ElurRenderer` (el view tree no refleja el stack: push detach la
    previa → `childCount` siempre es 1). Validado: back en detalle →
    feed con scroll preservado; back en raíz → launcher.
2. **Warm start = pantalla en blanco** (abierto, no fixeado): la
    activity es `singleTop`; al relanzar sobre un proceso vivo el
    intent llega por `onNewIntent` sin `onCreate` → el bridge
    (singleton ya `destroy()`-ed o con estado de la sesión previa) no
    re-evalúa el bundle → surface vacía. Necesita política de re-init
    o `launchMode` distinto. Reproducible: back en raíz → `am start`
    de nuevo → blank.
3. **Click flaky bajo churn** — taps sobre botones en pantallas con
    updates por frame (worklet/relayout) se cancelan entre DOWN y UP
    (la view se re-layoutea y el click no cierra). Mitigable con
    varios taps; sospecha: `requestLayout` continuo invalida el estado
    de press. Relacionado con P2 del diagnóstico (relayout por frame).

## Decisión tomada: el borde izquierdo en API 29+

`setSystemGestureExclusionRects` se probó y se **descartó**: la cuota
del sistema es 200dp verticales por app → la exclusión solo cubría la
franja inferior (0,1875–63,2400) → swipe-back parcial e inconsistente.
En gesture-nav el borde es del sistema: predictive back →
`OnBackInvokedCallback` → `__elur_back` → `router.back()` — registrado
solo cuando `navDepth > 1` (ops `nav-*`), así en raíz el back conserva
su comportamiento de plataforma (salir). En API 36 el callback es la
única vía — `onBackPressed()` está muerto (ver hallazgo físico 1). El
recognizer custom de `ElurShellView` cubre API<29 y navegación por
botones, donde el gesto sí llega íntegro a la app.

## Repetición

```bash
cd framework
bun cli/gen-bundle.mjs tests/device/feed-stress.ts generated/elurFeedStress.js
adb push generated/elurFeedStress.js /data/local/tmp/elurFeedStress.js
cd targets/android && ./gradlew installDebug
adb shell am start -n com.elur.universal.dev/com.elur.universal.MainActivity \
    -e appAsset elurFeedStress.js --ez benchmark true
# interacción real: swipes, taps +500/BURST/LIVE, VER, ANIMAR, gesto back
adb shell dumpsys gfxinfo com.elur.universal.dev
```
