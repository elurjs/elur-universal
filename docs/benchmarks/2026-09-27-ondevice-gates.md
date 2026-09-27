# Gates de release on-device — latencia correlacionada, rotación, font-scale, back, a11y

- **Fecha**: 2026-09-27 (segunda sesión — complementa `2026-09-27-ondevice-physical.md`)
- **Dispositivo**: `25100RA69G` (charoite, Redmi) — 1080×2392 @450dpi, 60 Hz, MIUI/Android.
- **Paquete**: `com.elur.universal.dev` (debug `applicationId` lleva sufijo `.dev`).
  El paquete `com.elur.universal` instalado es un build viejo de Sep-12 —
  no usar para validación (ver §5 hallazgo).
- **App**: feedstress (600 ítems, ticker HUD commit-por-frame, lista nativa).
- **Engine**: quickjs-ng.
- **Raw**: `docs/benchmarks/raw/2026-09-27-ondevice-v2/`
  (framestats completos + logcat por tap).

## 1. Traza del tap — re-verificada en build actual

```
touch down x=705 y=495 → touch up → click→js event=change handler=rowToggle
→ commit→apply frame ops=UpdateText,ListUpdate → adapter update key=0
```

Cadena completa en el APK de hoy (feedstress + labels §1.4).

## 2. Latencia input→visible correlacionada con FrameTimeline

Método: `ev.eventTime` (uptime ms) del MotionEvent DOWN → logcat del commit
aplicado → `dumpsys gfxinfo framestats` (nanos, mismo reloj uptime) →
primer `FrameCompleted` posterior al apply. 8 taps válidos sobre `rowToggle`:

| tap | touch→click | touch→apply | touch→present |
|-----|-------------|-------------|---------------|
| 1 | 19 ms | 36 ms | 47.5 ms |
| 2 | 18 ms | 51 ms | 62.7 ms |
| 3 | 14 ms | 46 ms | 58.4 ms |
| 4 | 8 ms  | 41 ms | 51.5 ms |
| 5 | 6 ms  | 38 ms | 50.0 ms |
| 6 | 20 ms | 53 ms | 63.1 ms |
| 7 | 21 ms | 54 ms | 64.8 ms |
| 8 | 7 ms  | 39 ms | 50.9 ms |

**input→visible: p50 ≈ 58 ms, max 65 ms** (~3.5 vsyncs a 60 Hz), con el
ticker del HUD commiteando durante la medición. `input→apply` p50 ≈ 46 ms.

Esto ya no es una cota superior: `FrameCompleted` es el fin real del frame
que contiene el `ListUpdate`. Faltaría `DisplayPresentTime` (PresentTime
del hardware) — gfxinfo lo reporta en dominio distinto en este MIUI.

## 3. Workload 60 Hz — jank sin contaminación

6 flings (swipe 540,1900→540,700 @250 ms) por estado, `gfxinfo reset` antes:

| Estado | frames | jank | p50 | p95 | p99 | MissedVsync |
|--------|--------|------|-----|-----|-----|-------------|
| mutaciones live ON  | 510 | **0.00%** | 8 ms | 13 ms | 18 ms | 0 |
| mutaciones live OFF | 504 | **0.00%** | 8 ms | 10 ms | 12 ms | 0 |

El HUD sigue commiteando por frame en ambas (el worklet `pump` no se
apaga — es parte del workload por diseño). `Janky frames (legacy)` marca
198/8770 (2.26%) acumuladas en la sesión completa con TalkBack activo —
la ventana de scroll limpio es 0%.

Lectura honesta: el jank 0.13–0.32% del 27-sep (informe anterior) venía
de la interacción burst/+500 + scroll, no del scrolling simple. El gate
"sostenido" aquí es fling-driven; scroll con inercia nativa del
RecyclerView no ejercita el bridge salvo `scrollFeed` → el número es
casi todo raster/View.

## 4. Rotación y font-scale (R4.5 ejercido)

- `user_rotation 1` → landscape 2392×1080: re-layout completo correcto
  (`vis 0-16` recalculado, HUD adaptado, sin errores). Touch sigue
  llegando (`touch down x=500 y=500`). Restaurado a 0.
- `font_scale 1.3` → texto visiblemente mayor, mismo proceso (misma
  sesión — `upd` preservado), sin crash. Restaurado a 1.0.
- La invalidación por config-change funciona on-device (path R4.5).

## 5. Back físico + navegación

- `VER` (feedRow) → commit con **NavPush** + ~50 ops de construcción del
  detalle (CreateNode/InsertChild/Layout×N) en un frame.
- `KEYCODE_BACK` → **NavPop** + DeleteNode×16 (teardown completo del
  detalle) + re-insert del feed con estado intacto (`upd` preservado).

## 6. Accesibilidad — labels reales (§1.4)

`feedstress` no declaraba `label` — el contrato existía sin consumidor.
Se añadieron binds: `alabel`/`vlabel` por ítem (template prop bind a
campo estático) + labels estáticos en header/detalle. Traza aplicada
al instalar el commit de montaje:

```
ElurTrace: [trace] a11y label=Añadir 500 publicaciones view=Button
ElurTrace: [trace] a11y label=Alternar actualizaciones en vivo view=Button
ElurTrace: [trace] a11y label=Marcar Publicación #0 — foto view=Switch
ElurTrace: [trace] a11y label=Ver Publicación #0 — foto view=Button
ElurTrace: [trace] a11y label=Marcar Publicación #1 — video view=Switch
```

El prop `label` bindea a campo del ítem (`{kind:"signal",signal:"alabel"}`)
y llega por `propBinds` → `applyRowProps` → `view.contentDescription`
(ElurRenderer.kt). TalkBack habilitado durante la sesión: AudioTrack del
servicio dispara al explorar el árbol — el árbol a11y está poblado y las
vistas son nativas reales (row = View, switch = Switch, button = Button).
TalkBack restaurado a OFF tras la sesión.

## 7. Hallazgos

1. **applicationId `.dev`**: el build debug instala `com.elur.universal.dev`;
   `adb install -r` reporta Success sobre ese paquete mientras un
   `com.elur.universal` viejo (Sep-12, bundle tasks) seguía instalado y
   era lo que `am start` levantaba. Toda validación previa que usara
   `com.elur.universal` sin sufijo medía ese build viejo. Las corridas de
   ayer con `[trace]` sí fueron sobre `.dev` (la traza no existe en el
   build de Sep-12).
2. **uiautomator no funciona con feedstress**: el ticker del HUD deja la
   ventana permanentemente no-idle → `uiautomator dump` aborta
   ("could not get idle state"). Herramientas a11y basadas en idle quedan
   hambrientas; TalkBack funciona igual (usa eventos, no idle).
3. **TalkBack anuncia sin texto visible en logcat**: las utterances no se
   loggean a nivel default. La evidencia del `contentDescription` se
   obtuvo vía ElurTrace (hop `a11y label=`) + AudioTrack del servicio.
   Para texto hablado exacto haría falta un servicio a11y propio o el
   modo "display speech output" de TalkBack.

## Estado de gates tras esta sesión

| Gate | Estado |
|------|--------|
| Tap físico trazado E2E | ✅ (re-verificado hoy) |
| Carril nativo vs JS | ✅ (ayer) |
| Input→visible correlacionado | ✅ p50≈58ms / p95≈65ms |
| Jank 60 Hz scroll sostenido | ✅ 0.00% en ambos estados LIVE |
| Rotación | ✅ re-layout correcto |
| Font scale | ✅ mismo proceso, sin crash |
| Back físico + NavPop | ✅ |
| TalkBack con labels reales | ✅ contentDescription poblado + anuncio |
| IME | ✅ (ayer) |
| Perfetto / energía en release | pendiente (requiere build release firmado) |
