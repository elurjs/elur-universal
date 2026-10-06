# ADR-0143 — Paridad geométrica automatizada en CI

Estado: implementado — 2026-10-07. Tooling + workflows; sin cambio de
contrato.

## Contexto

`visual-parity.mjs` (ADR-0139) era manual: correr SSR, APK, emulador y
comparar a mano. Sin CI la paridad geométrica se degradaba en silencio.
Además el runner reportaba falsas divergencias ambientales que hacían
imposible un exit code útil:

- la raíz/viewport siempre difiere (barra de estado, áreas nativas);
- nodos flex-fill que tocan el borde absorben ese Δ;
- contenedores de solo-texto heredan el ruido de shaping de sus glifos
  (Δw propio → Δl en filas ancladas a la derecha — residual id=5).

## Decisión

- Runner (`cli/visual-parity.mjs`):
  - `--web-only` corre solo el lado Chromium;
  - `--write-golden <file>` guarda `id → {rect, type, parent}` como
    baseline commiteable; `--golden <file>` compara contra ella con
    tolerancia ±0.5px (mismo Chromium+misma fuente ⇒ geometría
    reproducible a redondeo);
  - clasifica como ambiental la raíz (viewportΔ reportado aparte) y los
    flex-fill cuyo Δh ≈ viewportΔ;
  - un contenedor cuyas hijas son todas texto (`text`/`span`/`button`)
    usa la tolerancia de texto en l/w/h — el residual de shaping deja de
    contar como divergencia.
- Golden commiteado: `tests/e2e/golden/mareas-web-parity.json`
  (168 nodos, `--now 1700000000000`, viewport 390×844).
- `.github/workflows/ci.yml` — job `visual-parity-web` por PR:
  `layout-oracle-web` + SSR Mareas + `--web-only --golden` (Chromium de
  Playwright del propio job).
- `.github/workflows/android-parity.yml` — nightly (`cron 0 4 * * *`) +
  `workflow_dispatch`: KVM + `android-emulator-runner` API 34, build APK
  dev, push del bundle `elurMareas.js`, paridad completa web↔Android con
  capturas como artefacto. Nightly y no por PR: boot de emulador +
  assembleDebug ≈ 15 min — el lane web↔golden ya detecta la regresión
  geométrica del backend web en cada PR.
- `--config <elur.app.json>` deriva `${applicationId}.dev` — evita el
  incidente del paquete obsoleto (`universal.dev` vs `mareas.dev`).

## Alternativas descartadas

- Subir la tolerancia global a ±1.5dp para el residual: degrada la
  sensibilidad del resto del árbol para tapar un caso — la tolerancia por
  clase de nodo es más honesta.
- Android por PR en macos-runner con HAXM: minutos más caro que KVM en
  ubuntu y sin beneficio sobre el nightly.
