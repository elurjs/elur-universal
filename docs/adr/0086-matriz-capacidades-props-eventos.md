# ADR-0086 — Matriz de capacidades de props y eventos + modo estricto

Estado: aceptado — implementa la parte restante de R4.6 del plan de
remediación (el modo estricto de estilos ya existía desde ADR-0034/0049).
No toca el wire ni el ABI: la validación corre en el reconciler antes
de emitir — una op rechazada simplemente no viaja.

## Contexto

`strictStyles` (ADR-0034 + ADR-0049) cubre solo `update-style`. Los
otros dos canales de vocabulario — `update-props` y `attach-event` —
seguían best-effort silencioso:

- Una prop fuera del vocabulario (typo, o prop de otra plataforma) se
  aplicaba en web por passthrough DOM (`el[key] = v`) y se ignoraba en
  Android — comportamiento divergente invisible para el autor.
- `url` es el caso real detectado: Android navega el WebView; web
  asigna una propiedad inexistente sobre un iframe — no navega. Mismo
  IR, resultado distinto, sin aviso.
- Un `attach-event` fuera del vocabulario `UniversalEvent` (§3.3)
  registra un handler que ningún backend disparará jamás (`longPress`,
  `shortcut` están declarados pero no implementados en ninguno;
  `pan`/`hover`/`contextMenu`/`submit` no existen en Android).

## Decisión

**Matriz de capacidades** en `src/ir/schema.ts` — fuente única DOM-free,
consumible por el reconciler y por tooling:

- `PROPS_CAPABILITY`: prop → `{web, android, note?}` con niveles
  `exact` / `approx` / `no`. El nivel refleja el backend real
  (`applyPropsOnView` / `update-props` web), no la intención:
  - `approx` documenta la degradación (p. ej. `animate` en Android solo
    corre first→last keyframe; `as` solo h1..h6 → heading a11y).
  - `no` declara el hueco (p. ej. `url` en web — pendiente mapear a
    `iframe.src`).
- `EVENTS_CAPABILITY`: todo `UniversalEvent` con su nivel por backend.

**Portable** = presente en la matriz y sin `no` en ningún backend.
`approx` pasa: la aproximación está documentada y es deliberada.

**Flags nuevos** de `ReconcilerOptions` (default `false`, best-effort
como hoy): `strictProps` y `strictEvents`. Activos:

- prop no portable → `console.warn` + eliminada antes de emitir
  (cubre estáticas y las emitidas por binding de signal — la validación
  corre en el loop de props antes de crear el effect).
- evento no portable → `console.warn` + attach descartado.
- **Platform-views exentos en ambos** — su vocabulario de props/eventos
  lo define el módulo (ADR-0080 §13), no la matriz portátil.

## Consecuencias

- Un mismo IR ya no puede divergir en silencio: con strict activo lo
  no portable nunca sale del reconciler.
- La matriz es también el documento F14 exigible: cada nivel `approx`/
  `no` lleva la razón en `note` — autodocumentado y consultable por
  tooling futuro (linter de Capa 7).
- La validación es por vocabulario, no por tipo de nodo (`checked` en
  un `text` sigue pasando) — la matriz tipo→props completa queda para
  el linter estático; el runtime no pagaría el coste.
- Cobertura: `strict-mode.js` de paridad corre idéntico en QuickJS y
  Hermes (11/11) — la matriz es DOM-free.

## Alternativas descartadas

- **Un solo flag `strict` paraguas**: `strictStyles` ya existe y las
  tres superficies maduran distinto — flags separados permiten adopción
  incremental sin romper apps que hoy pasan strictStyles.
- **Rechazar `approx` también**: lo estricto sería inusable — `as`,
  `animate`, `min`/`max`/`checked` en web son aproximaciones correctas
  y documentadas; rechazarlas forzaría apagar el modo entero.
- **Validar en el backend (web/android)**: duplicaría la matriz por
  plataforma y llegaría tarde (post-wire). En el reconciler la decisión
  es única y el descarte no consume bytes del frame.
