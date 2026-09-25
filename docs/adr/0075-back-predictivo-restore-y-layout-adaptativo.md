# ADR-0075 — Back predictivo, restauración de NavState y layout adaptativo

Estado: aceptado — 2026-09-25 · hallazgo U21 (auditoría v4.1 §12.6)

## Contexto

Tres huecos de ciclo de vida en el host Android:

1. El callback `OnBackInvokedCallback` (API 33) solo recibe el evento
   concluido — sin inicio/progreso/cancelación no hay back predictivo:
   el gesto del sistema no puede conducir la preview reversible que el
   edge-drag ya implementa (`ElurShellView` → `__elur_swipe_*`, ADR-0013).
2. Sin `onSaveInstanceState` ni contrato de restauración, matar el
   proceso en background (LMK) perdía el stack de navegación y todo
   estado de la app — el relaunch arrancaba en la ruta inicial.
3. `resizeableActivity="false"` era un workaround de U01 que el sistema
   ignora en pantallas ≥600dp (targetSdk 36) y desaparece en API 37 —
   no era arquitectura, era deuda.

## Decisión

### Back: un solo protocolo reversible para los dos gestos

API 34+: `OnBackAnimationCallback` traduce los `BackEvent` del gesto
predictivo del sistema al **mismo driver** del edge-drag:

- `onBackStarted` → `renderer.onSwipeBegin()` (monta preview vía
  `__elur_swipe_begin` → `popPreview()`).
- `onBackProgressed` → `onSwipeMove(progress * width)` — la pantalla
  sigue al dedo con el mismo parallax (top 0→w, prev −30%→0).
- `onBackInvoked` → `onSwipeEnd(dx, 400, cancelled=false)` — commit:
  animación corta + `__elur_swipe_commit` → `router.back()`. Si el
  preview aún no aterrizó (gesto instantáneo) cae a `__elur_back`.
- `onBackCancelled` → `onSwipeEnd(dx, 0, cancelled=true)` →
  `__elur_swipe_cancel` → `cancelPopPreview()`.

`onSwipeEnd` captura el preview una última vez antes de decidir — un
fling instantáneo sin progress events no traga el back. API 33 no
expone progreso: conserva `OnBackInvokedCallback` (commit directo con
su transición nav-pop). En API 34 el sistema posee el borde — el
recognizer de `ElurShellView` cubre API<29/empresa de botones; los dos
caminos terminan en el mismo contrato `__elur_swipe_*`/`__elur_back`.

### Restauración: snapshot NavState por módulo nativo "state"

Contrato `STATE_SNAPSHOT_VERSION = 1`, JSON-serializable:

```
{ v: 1, nav: { stack: [{ url, state? }] }, app? }
```

- `nav.stack` — entries del router en orden parent→top; `url` concreta
  (`match.url`, post-redirects); `state` = `entry.stateSnapshot` (el
  mismo payload que una pantalla recibe al volver de un pop).
- `app` — estado **declarado** por la app: `services.state = { save(),
  restore() }`. El framework no adivina estado de pantalla — la app lo
  declara; `save()` corre dentro del snapshot de cada commit de nav.

Flujo (sin ABI nuevo — reutiliza el canal de módulos ADR-0043):

1. `effect` sobre `router.stack` → tras cada commit,
   `invoke("state", "save", snapshot)` fire-and-forget →
   `ElurStateModule` retiene el último snapshot en memoria.
2. `onSaveInstanceState` → el snapshot entra al Bundle
   (`elur_nav_snapshot`).
3. Recreación → `ElurStateModule(savedJson)` nace sembrado; el mount
   negocia `getRestore` **antes** del push inicial (`ready` lo cubre):
   snapshot válido → `restoreNavStack` re-empuja cada url + re-siembra
   `saveState` por entry, restaura `restoredState` del top y llama
   `services.state.restore(app)`; sin snapshot → push normal a
   `initialUrl`. Deeplinks se serializan tras la misma negociación —
   nunca se intercalan con la reconstrucción.

`am force-stop` borra el registro de actividad junto con su Bundle —
boot fresco es el comportamiento correcto ahí. El escenario certificado
es la muerte de proceso en background (`am kill`, equivalente a LMK):
`savedInstanceState` sobrevive y el restore corre.

### Layout adaptativo: relayout real, no opt-out

`resizeableActivity="false"` eliminado. `configChanges` ya declaraba
`screenSize|smallestScreenSize|screenLayout` → multi-ventana, freeform
y foldables entregan el resize a `onConfigurationChanged` →
`setViewport` + re-medida de hojas **en vivo**, sin recrear. El
workaround original (caption freeform de MIUI sospechoso de comerse
toques inyectados cerca del borde superior) no es base de arquitectura:
si reaparece se mitiga en el recognizer de toques, no desactivando
resize.

## Alcance y límites

- **v1:** stack lineal del shell activo. Stacks detached de tabs no se
  serializan (la restauración cae al tab activo); `stateSnapshot` debe
  ser JSON-serializable por contrato. Si un guard rechaza un push
  durante restore, la reconstrucción se detiene — queda lo montado.
- La persistencia pierde como mucho el commit en vuelo entre el último
  `save` y el kill — por diseño (fire-and-forget, no hook síncrono).
- Web conserva su propio contrato (history adapter + deferRestore) —
  el módulo "state" es embedded-only.

## Verificación

- Unit: 5/5 `test-state` (snapshot ordenado parent→top, save por
  commit, restore de stack+restoredState+declarado, versión → ignorar,
  host sin módulo → boot normal); `test-mount-app` deeplink tras
  restoreGate.
- Parity: 16/16 `state.js` en QuickJS y Hermes (round-trip JSON,
  restore en router fresco, canal módulo).
- On-device (`cli/tck-platform.mjs`), 29/29 QuickJS + 30/30 Hermes:
  - `TCK-GEOM-1080x2400/840x1600/1600x900` — el árbol sigue a la
    ventana en tres clases (`wm size`, relayout vivo).
  - `TCK-LC-SWIPE-CANCEL/COMMIT` — edge-drag reversible: corto cancela
    en detalle, largo commitea el pop.
  - `TCK-LC-BACK` — back del sistema commitea vía callback.
  - `TCK-LC-RESTORE` — HOME → `am kill` → relaunch: `lifecycle-detail`
    visible con `estado:saved-session` (NavState + estado declarado
    restaurados); `TCK-LC-BACK-RESTORED` prueba el depth restaurado.

## Consecuencias

- `services.state` es la declaración pública de estado durable; la
  pantalla individual sigue usando `router.saveState` — ambos viajan
  en el mismo snapshot.
- Cualquier cambio al shape del snapshot exige bump de
  `STATE_SNAPSHOT_VERSION` (versión distinta → ignorado, boot fresco —
  nunca una migración ad-hoc).
