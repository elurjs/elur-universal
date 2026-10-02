# ADR-0114 — Dependencias androidx: adopción real, no decorativa

Estado: implementado — 2026-10-02.

## Contexto

DECISIONES-DE-STACK §27 listaba androidx activity/core/window/
profileinstaller/tracing como "pendientes". El host usaba ya clases de
`androidx.core` (`ViewCompat`, `WindowInsetsCompat`,
`WindowInsetsControllerCompat`) **sin declarar la dependencia** — llegaba
transitiva vía material/recyclerview (rompe con cualquier reordenamiento
de versiones). El back era dual-path manual: `OnBackInvokedCallback` API
33+ + `OnBackAnimationCallback` API 34+ + `onBackPressed()` deprecated
API <33.

## Decisión

Cada dep se adopta solo con consumidor real en código — ninguna dep "por
estar":

- **`androidx.core:core:1.16.0`** — declaración explícita de lo que ya
  se usaba transitivo (insets, `WindowInsetsControllerCompat`).
- **`androidx.activity:activity:1.10.1`** — `MainActivity` pasa de
  `android.app.Activity` a `ComponentActivity`; el back migra a UN
  `OnBackPressedCallback` sobre `onBackPressedDispatcher`:
  - API <33: el dispatcher invoca `handleOnBackPressed` (misma
    semántica que el path deprecated eliminado).
  - API 33: androidx registra `OnBackInvokedCallback` internamente.
  - API 34+: androidx registra `OnBackAnimationCallback` internamente y
    alimenta `handleOnBackStarted/Progressed/Cancelled` con
    `BackEventCompat.progress` — el preview predictivo sigue conduciendo
    el MISMO driver reversible `renderer.onSwipe*` (ADR-0075), cero
    cambios de contrato `__elur_swipe_*`/`__elur_back`.
  - `isEnabled = navDepth > 1` reemplaza el registro/desregistro manual;
    `remove()` en `onDestroy` evita que una activity zombie intercepte
    el back de la instancia nueva (antes: unregister manual por API).
  - Eliminado: `onBackPressed()` deprecated, `OnBackInvokedCallback`
    manual, `updateBackCallback()` dual-path (~50 LOC).
- **`androidx.window:window:1.4.0`** — `WindowMetricsCalculator`
  entrega bounds de ventana en `onCreate` → viewport eager antes del
  primer layout (bajo edge-to-edge, bounds == container). El listener de
  insets corrige después — elimina el frame de viewport 0×0.
- **`androidx.tracing:tracing:1.3.0`** — `Trace.beginSection`/
  `endSection` envuelven los loops de apply (`Elur.applyBinary`,
  `Elur.applyOps`) — secciones visibles en Perfetto/systrace del host.
- **`androidx.profileinstaller:profileinstaller:1.4.1`** —
  `ProfileVerifier.getCompilationStatusAsync()` reporta en dev el estado
  del baseline profile; cuando el pipeline de Macrobenchmark (§tooling)
  genere `baseline-prof.txt`, el initializer instala sin más cambios.

## Verificación

`assembleDebug` + on-device emulator-5554 (API 35): app monta,
`[elur] baseline-profile compile=327680` (sin perfil aún — plumbing
correcto), back en raíz finaliza la activity (callback disabled),
`TCK-END passed=16` con el dispatcher androidx.

## Alternativas descartadas

- Dejar el dual-path manual: funcionaba pero `onBackPressed()` está
  deprecated y dos mecanismos de registro es exactamente la complejidad
  que androidx.activity absorbe.
- `androidx.activity:activity-compose`: sin Compose en el host.
- Pinned por versión explícita (no BOM): el proyecto fija cada dep
  individualmente — BOM añadiría un nivel de indirección sin consumidor.

## Consecuencias

`MainActivity : ComponentActivity` — firma de `onNewIntent` pasa a
`Intent` no-nulo y `onRequestPermissionsResult` a `Array<String>` (API
de androidx). `androidx.core` queda declarado (antes transitivo
implícito). Ningún cambio de contrato JS visible.
