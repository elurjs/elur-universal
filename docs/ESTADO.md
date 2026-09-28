# Estado vigente del framework (fuente viva — R7.6)

Documento vivo por commit: los informes en `docs/benchmarks/` y la
auditoría son snapshots fechados; este archivo refleja el estado
**actual** del árbol. Actualizar en el commit que cambie el hecho.

Última actualización: 2026-09-28 (post b788798).

## Versiones de contrato vigentes

| Contrato | Versión | Archivo | ADR más reciente |
| --- | --- | --- | --- |
| IR | 9 | `src/ir/schema.ts` | — |
| Display List ABI | 8 | `src/transport/format.ts` | ADR-0060 |
| Módulos nativos | 4 | `src/native/manifest.ts` | ADR-0082 |
| NavState | 1 | `src/router/types.ts` | ADR-0075 |
| State snapshot | 1 | `src/app/state.ts` | ADR-0075 |
| Hermes bytecode | HBC 99 | `cli/gen-hbc.mjs` | ADR-0016/0072 |

## Políticas vigentes (las que mandan)

- **Render móvil**: Platform Views (vistas del SO) por defecto
  (ADR-0009); RecyclerView para listas nativas (ADR-0054). Skia es
  superficie opt-in con gate de promoción — no el default. El texto
  de la v4.1 §7.1/§7.2 que dice «Skia renderer propio por defecto»
  está derogado; la política corregida vive en
  `planes/PROPUESTA-DOCUMENTO-MAESTRO-v5.md` §4.4/§5.5.
- **Worklets**: `MainThreadRunner` = contexto JS principal — en
  Android corre en `JsThread`, no en el hilo UI (ADR-0026).
  `UIThreadRunner` (ADR-0087): segundo contexto QuickJS en el hilo
  UI — instalado cuando el bridge declara cap `uiWorklet`; elegible
  solo para worklets con signals capturadas ligadas a claves
  compositor (whitelist cerrada `UI_STYLE_KEYS`); spring/schedule y
  worklets no elegibles delegan al `MainThreadRunner` (fallback
  declarado).
- **Módulos nativos**: negociación por handshake
  (`services.modules.required|optional` → `__elur_module_ctl`);
  required ausente aborta el mount; optional entrega sentinel
  `unavailable` (nunca null implícito). Consumidor real:
  `examples/i18n/` con `@elurjs/i18n`.
- **Modo estricto**: `strictProps`/`strictEvents`/`strictStyles`
  filtran el vocabulario no soportado por backend (ADR-0086).

## Verificado en dispositivo (orzhofv4eu657h4l, 2026-09-28)

- Cadena `touch → click → handler → modelo → commit → adapter`
  completa con ElurTrace.
- Touch targets 48dp (ElurTouchTargets, renderer + lista nativa).
- Foco DPAD (`.F` + activación en fila reciclada), TalkBack bound,
  IME real (demo `tasks`: InputConnection + commit por teclado).
- fontScale runtime (ElurFontScale, WeakHashMap por View — cubre
  filas recicladas).
- Lifecycle: cold/warm/back/kill/rotación/swap engine — sin
  recreación donde corresponde, sin acumulación en background.
- i18n module end-to-end: `module: host`, setLocale en vivo.
- hostObjects end-to-end: `@elurjs/kv` `store` real —
  `store/set → SharedPreferences` (`elur_kv.xml` en disco), evento
  `changed` con `key` al JS, rehidratación tras `force-stop`
  (pid nuevo → 5 expenses). Paridad qjs+hermes del contrato
  (`tests/parity/kv-module.js`).
- App vertical en web (chromium, e2e): `tests/e2e/vertical.spec.ts`
  vía `E2E_APP` — add→fila keyed, `store: localStorage`,
  rehidratación tras reload del documento.
- Permiso SO real: `@elurjs/location` — diálogo del sistema para
  ACCESS_COARSE_LOCATION vía ElurPermissionGate; grant → fix
  `10.37,-75.45 ±20m`; deny → `permission_denied` → `geo: denied`.
- input→present: `touch→applyEnd` 0–3 ms, `touch→present` ~13–14 ms
  (release quickjs; `docs/benchmarks/raw/2026-09-28-input-chain*`).

## Pendientes estructurales abiertos

- R6.2 `UIThreadRunner` (ADR-0087) — implementado: segundo contexto
  QuickJS en UI thread (`elurUiWorklet.cpp`), registry compositor
  (`uiBindings.ts`), runner con sync bidireccional y fallback
  declarado (`uiRunner.ts`), wiring backend por capability +
  teardown en close. Unit 10/10 + paridad qjs+hermes 16 asserts.
  En device: app corre sin crash tras fix `YGNodeHasMeasureFunc`
  (commit 6eeb3d0 — bug preexistente por ids reciclados en
  `measuredIds`). **Pendiente**: prueba de aceptación
  busy-loop→animación continúa + cancel/teardown en device.
- R7.7 energía: medida real unplugged 2026-09-28 (fuel gauge,
  adb WiFi, Xiaomi charoite): fling sostenido 7.3–9µAh/min vs
  idle 4µAh/min → margen ~0.2–0.3mA; resolución del contador
  cerca del ruido — sin drenaje patológico (scrollEv 11748/fps52
  confirman workload). Raw en benchmarks/raw/2026-09-28-energy-*.
- R7.8 resto: ninguno — paquetes reales i18n+kv+location cubren
  comandos, hostObjects, fallback web y permisos SO reales.
- Heap JS en métricas: sin API de engine (ausencia aceptada).
