# ADR-0032 — Commit de navegación con estado autoritativo (DL_ABI v3)

## Estado

Aceptado — 2026-09-20.

## Contexto

Las ops `nav-push`/`nav-pop`/`nav-replace` llevaban solo `shellId`, ids de
entry y transición. El host Android **infería** la profundidad del stack
por deltas (`push +1`, `pop −1`, `replace ⇒ 1` si estaba a 0). Eso deriva:

- **Tab switch**: `nav-replace` a una pestaña con stack de 4 entries fijaba
  profundidad 1 → back nativo hacía `finish` en vez de pop.
- **Deep link frío**: el primer commit ya traía profundidad N pero el host
  arrancaba en 1.
- **`nav-replace` no podía portar `transition`** en el carril binario
  (el campo existía en JSON pero no se codificaba) — divergencia de lanes.

R3.1 exige que cada commit de navegación comunique acción, entry destino,
stack y profundidad **autoritativos**, más versión del contrato.

## Decisión

Las tres ops nav-* llevan un tramo final común (ABI v3):

```
u16 depth        profundidad del stack del shell, post-commit
u8  navV         NAV_STATE_VERSION del emisor (=1: ids planos)
u8  n            número de entries
str16 stack[n]   ids de entry ordenados base→top
```

Y `nav-replace` (op 13) gana `u8 transition` alineando binario con JSON.

El host **fija** `shellDepth[shellId] = depth` y guarda el stack — no hay
deltas. El carril JSON (debug, sin check de versión) conserva un fallback
por deltas solo cuando `depth` está ausente (emisores v2 viejos).

## Consecuencias

- `DL_ABI_VERSION` 2 → 3. El decoder rechaza frames v2 con error explícito
  (version-skew detectable en OTA, no parseo a medias).
- Tres encoders se actualizan en lockstep: `format.ts` (JS ref),
  `dlEncoderQjs.cpp`, `dlEncoderJsi.cpp`. `enc-parity.ts` (device) cubre
  las cuatro variantes nav con stack distintos.
- `ScreenHost` emite `depth = stack.length` y `stack = ids ordenados`
  en el punto de commit — la fuente de verdad es el stack del router,
  no una reconstrucción del host.
- `render-page.ts` (SSR) emite el mismo payload — el SSR conoce el stack
  real de la request.
- El stack completo abre la puerta a back predictivo por entry real
  (F09/R3.7) sin inferencias.

## Alternativas descartadas

- **Op aparte `nav-state`**: una op extra por commit duplica tráfico y
  abre la ventana "nav aplicado, estado no llegado" — el estado va
  pegado al commit que lo produce.
- **Solo `depth` sin stack**: suficiente para el botón back, pero el
  host seguiría sin poder mapear profundidad→entry real; el coste es
  `u8 + str16×n` por commit — despreciable a stacks pequeños.
- **Conservar deltas + reconciliación periódica**: mantiene la fuente de
  desincronización original; rechazada.
