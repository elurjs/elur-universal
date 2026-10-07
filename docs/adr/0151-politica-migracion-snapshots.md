# ADR-0151 — Política de migración de snapshots: ventana restaurable y drop con log

Estado: implementado — 2026-10-07. Sin cambio de Display List ABI ni de
`STATE_SNAPSHOT_VERSION`/`NAV_STATE_VERSION` (la política gobierna el
reader, no el formato — el campo `v` ya existía).

## Contexto

La revisión externa del documento v5.4 señaló un gap real:
`isSnapshot()` exigía `v === STATE_SNAPSHOT_VERSION` y descartaba el
snapshot **en silencio** — el mount caía a boot fresco sin rastro. Es
exactamente el caso OTA: la actualización de la app mata el proceso y
el restore encuentra un snapshot escrito por la versión anterior. La
regla de "rechazo estricto" era correcta pero incompleta: no decía qué
significa una versión distinta ni dejaba evidencia del descarte.

## Decisión

### Política por capas

El snapshot tiene datos con dos dueños y una sola versión de envelope:

- **Envelope (del framework): `v` + `nav`.** El reader acepta la
  ventana `[STATE_SNAPSHOT_MIN_VERSION, STATE_SNAPSHOT_VERSION]`.
  `v > CURRENT` = snapshot de una build más nueva (downgrade de la
  app) → descarte. `v < MIN` = formato que el runtime ya no
  interpreta → descarte. Todo descarte loguea
  `[elur] snapshot de restore descartado (<razón>) — cold boot` por
  `console.log` (el embed QuickJS no expone `console.warn`).
- **Payload (de la app): `app`, `entry.state`, valores `persisted()`.**
  El framework no puede versionar lo que no define — la migración es
  de la app, dentro de su propio envelope: `services.state.restore()`
  recibe lo que `save()` escribió y decide (campo `v` interno propio);
  `persisted(key, accept)` tiene en `accept` el punto de migración por
  clave (rechazar → el default queda y se sobrescribe al próximo
  cambio).

### Regla de bumps

- **Campos aditivos NO bumpan `v`** (precedente `scroll`/ADR-0148,
  `focus`/ADR-0149): un reader viejo ignora lo que no conoce y un
  reader nuevo tolera su ausencia — la compatibilidad es gratuita en
  ambos sentidos.
- **Un bump de `v` marca ruptura.** Al subir `STATE_SNAPSHOT_VERSION`
  se sube `MIN` a la última versión cuyo formato ya no se puede
  leer + 1. Si la ruptura es parcial (una parte sigue legible), MIN
  puede quedar atrás y el reader degrada esa parte.
- Hoy `MIN = CURRENT = 1`: solo se han emitido snapshots v1. La
  ventana está codificada; se activa cuando exista una v2 real.

### Misma ventana para NAV_STATE_VERSION

`NAV_STATE_MIN_VERSION = 1` (en `router/types.ts`). El payload SSR
(`elur-nav-state`) cruza la misma frontera — HTML cacheado con nav-state
de otra build: `hydrate.ts` acepta la ventana y loguea el downgrade a
mount fresco; `parseNavPayload` aplica el mismo filtro.

### Qué NO se hace y por qué

- **Sin migración campo-a-campo del envelope.** Un framework de
  migraciones para una única versión emitida es maquinaria sin
  consumidor — se codifica la *política* ahora y la maquinaria cuando
  exista una v2 real.
- **El payload `app` no se rescata por separado** cuando el envelope
  está fuera de ventana: el `v` del envelope es la única señal de
  confianza compartida y un `app` de otra generación puede ser
  ilegible igual que el nav. Datos que no se pueden perder →
  `persisted()` (kv es durable entre upgrades por diseño, distinto
  del snapshot que es "último estado del proceso").
- **Salvage parcial ya existe y se mantiene**: `restoreNavStack`
  detiene la reconstrucción en el primer push rechazado por guard —
  lo montado queda montado.

## Verificación

- `tests/unit/test-state.test.ts`: tres descartes (v sobre CURRENT,
  v bajo el piso, `nav.stack` ausente) → cold boot + línea de log con
  la razón en cada caso.
- `tests/parity/state.js` (qjs + Hermes): `loadRestoreSnapshot`
  devuelve null para v=0 y para snapshot sin `nav.stack`; el caso
  v=99 existente sigue devolviendo null.
- El log corre por `console.log` guardado — mismo canal que
  `[metrics-js]` en los motores embebidos.
