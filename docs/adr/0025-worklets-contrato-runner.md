# ADR-0025 — Worklets: contrato ahora, runner pluggable

## Estado

Resuelto parcial (Phase 1.5, 2026-09-13): contrato + `MainThreadRunner`
implementados; `UIThreadRunner` (mini-contexto QuickJS-ng en hilo UI)
pendiente como fase nativa.

## Contexto

El documento maestro (§6.1, §6.3.3, §6.4, Capa 6) especifica el modelo
Reanimated: `worklet(fn)` se serializa (stringify + contexto capturado)
y se re-evalúa en un mini-contexto QuickJS-ng corriendo en el hilo de
UI, sin cruzar el bridge por frame. Dos consumidores: `animate(worklet,
timing)` (driver por frame) y `@event.worklet` (eventos `continuous`
entregados directo al contexto UI, §6.3.3). CESM es transporte opt-in
de estado compartido (`elur.sharedmemory`) con fallback obligatorio.

El contrato IR ya anticipa la pieza: `HandlerDescriptor.kind` incluye
`"worklet"` desde el inicio y `EventBinding.class` ya clasifica
`discrete`/`continuous`. Lo que faltaba era decidir *cuándo* aterriza
el runtime de UI thread respecto al contrato que las features
pendientes consumen: swipe-back Android con dedo-pegado, springs,
transiciones custom nativas y eventos continuos de módulos.

## Decisión

**El contrato se implementa ahora; el runner es pluggable por
plataforma con fallback honesto.**

### Contrato (implementable ya)

```ts
const drift = worklet((t) => {
    'worklet';
    const p = progress.value;
    opacity.value = 1 - p;
    translateX.value = p * 120;
}, { signals: { progress, opacity, translateX } });
animate(drift, { duration: 300, easing: 'easeOut' });
```

- `worklet(fn, { signals })` — captura **explícita**: la tabla de
  signals viaja junto a `fn.toString()`. Sin plugin babel de extracción
  de closure en v1 (Reanimated lo necesita porque su captura es
  implícita; el coste de tooling no se justifica todavía — Capa 7).
- Restricción del doc intacta: el worklet solo toca signals declarados
  en `signals` + APIs worklet-safe. La validación estática materializa
  con el linter de ADR-0090: identificador libre no declarado → el
  build aborta; `__mainCaptures` marca las capturas main-only
  intencionales.
- `@evento.worklet=${fn}` — azúcar sobre `EventBinding` con
  `handler.kind: "worklet"`; exige `class: "continuous"` (los discretos
  siempre van al hilo principal — regla §6.3.3). Entrega: los eventos
  del handler se **coalescen por frame** (`coalesceContinuous` — último
  payload gana, una entrega por tick via `runner.schedule`), no uno por
  evento DOM/nativo. La envoltura la aplica `regHandler` cuando
  `kind==="worklet"` via `setContinuousWrapper` — hook inyectado porque
  `ir/` no puede importar `animations/` (dirección de capas). Sin
  animations cargado o sin runner → entrega directa (fallback honesto:
  el evento nunca se pierde). El payload en `MainThreadRunner` es el
  evento nativo tal cual (mismo contexto); `UIThreadRunner` marshaleará
  un payload saneado.
- `animate(worklet, timing)` es la API standalone (§6.1 del doc).
- `animate=${{worklet, timing}}` como **prop** — el reconciler detecta
  la forma estructuralmente (`__isWorklet`), la conduce con el runner
  instalado via `workletDriver` inyectado (misma razón de capas:
  reconciler no importa Capa 6) y **nunca la emite por `update-props`**
  — un Worklet no es JSON. Ciclo de vida: arranca al crear el nodo,
  cancela en `destroyNode`/`dispose` (el `.finished` rechazado se
  absorbe internamente — nadie más observa el handle). El spec
  serializable `{src, capture, timing}` por wire queda para
  `UIThreadRunner` — cuando el worklet deba evaluarse en el contexto
  UI remoto, ahí sí viaja como JSON (sin ABI bump).
- `withSpring(signal, to, config)` — segundo driver del contrato:
  física por frame (semi-implicit Euler, `dt` real del frame source
  con clamp de 64ms) sobre un signal numérico. El signal alimenta los
  bindings normales (style/props) — el runner no conoce el destino,
  solo integra. Sin runner → salto instantáneo (SSR: el valor resuelto
  ya es el correcto). `SpringConfig`: `stiffness` (170), `damping`
  (20, sub-amortiguado), `mass` (1), `velocity` (0), `epsilon` (0.01
  — umbral de reposo |x−to|∧|v|; al reposar el valor se clava exacto
  a `to`).
- `WorkletSpec` serializable: `{ src: string, capture: Record<string,
  string>, timing?: {...} }` — `src` = `fn.toString()` compilado a ES5
  (QuickJS/Hermes lo re-evalúan), `capture` = nombre local → nombre de
  signal del registry (`ir/signal-names.ts` resuelve objeto → nombre).

### Runner pluggable (`WorkletRunner`)

Cada backend resuelve un runner; el contrato no cambia al cambiar de
runner:

| Runner | Dónde corre | Estado |
| --- | --- | --- |
| `MainThreadRunner` | El contexto JS principal, driver rAF/frame | v1 — todas las plataformas; drivers `animate` + `spring` + `schedule` |

`WorkletRunner.schedule(cb)` es el tercer método del contrato: one-shot
al próximo tick, drenado antes que los drivers — canal de §6.3.3 para
los eventos continuous coalescidos. `UIThreadRunner` lo implementa sobre
el frame loop del hilo UI.
| `UIThreadRunner` | Mini-contexto QuickJS-ng en hilo UI | fase nativa posterior |
| `WAARunner` (web) | WAAPI cuando el worklet es reducible a keyframes | optimización posterior |

- **Web**: `MainThreadRunner` con rAF — semántica idéntica; en web no
  hay bridge, así que el fallback no tiene penalización real. Los
  worklets reducibles a keyframes pueden compilarse a WAAPI.
- **Android v1**: `MainThreadRunner` — el worklet corre en el contexto
  principal y sus writes fluyen por el Display List batcheado normal.
  Correcto funcionalmente; cruza el bridge por frame (coalescido a un
  batch/frame — la regla de §6.3.3 se mantiene). Documentado como
  fallback, no como target final.
- **Android fase nativa**: `UIThreadRunner` — segundo contexto
  QuickJS-ng en el hilo UI (contextos independientes; el APK ya
  embarca libquickjs). Prerequisito aterrizado: ADR-0026 movió el
  runtime principal a un `HandlerThread` dedicado — el contexto UI es
  ahora realmente otro hilo. Sync de signals capturados: batch
  JS→UI por frame (un canal signal-sync, no CESM). Writes del
  worklet → ops de estilo/props aplicadas directas a Views por el
  renderer — el DL batcheado del hilo JS no participa del frame.
- **Hermes prod**: el doc fija QuickJS-ng para worklets (los
  mini-contextos son su rol asignado, §5); Hermes sigue siendo el
  motor principal. El runner de UI thread es QuickJS-ng en ambos
  modos engine.

### Notas de implementación (MainThreadRunner)

- **Reloj**: el frame source es la única autoridad temporal — `startAt`
  se fija en el primer tick con el timestamp del frame (rAF usa
  time-origin, no epoch de `Date.now`; mezclarlos congela la animación).
- **Frame source embebido**: `ElurBridge.requestFrame()` (QuickJS y
  Hermes) → renderer postea un Choreographer one-shot →
  `__elurCallHandler("__elur_frame")` → tick + `flushPending` en el
  mismo vsync. El runner se re-suscribe por frame; sin animaciones
  vivas no consume callbacks del host.
- **`fn.toString()` en Hermes**: no devuelve source (compila a
  bytecode) — `wk.src` es best-effort. No es limitación real: el doc
  asigna los worklets a QuickJS-ng (§5) y `MainThreadRunner` usa el
  closure vivo, nunca `src`. `src` solo importa para `UIThreadRunner`.
- **SSR**: `animate()` sin runner instalado es no-op con un warn — la
  animación es mejora visual, nunca bloquea el render; al hidratar
  arranca con el valor SSR del signal.

### Signal sync (sin CESM en v1)

Los signals capturados se marcan "ui-mirrored" al registrar el
worklet: sus valores se envían al runner en un batch por frame (main→
runner) y los writes del worklet se traducen a updates del nodo destino
via el binding `signal → {nodeId, styleKey}` que se envía una vez en el
registro. CESM queda como fast-path opt-in posterior — el contrato no
lo menciona; `elur.sharedmemory` es ortogonal.

## Alternativas descartadas

- **A — Worklet-lite declarativo**: `animate` con spec de interpolación
  fija ejecutada 100% en nativo. Rápido pero no es el modelo del doc:
  no corre JS del usuario en UI thread, no cubre `@evento.worklet` ni
  lógica arbitraria por frame.
- **C — Runtime completo primero**: `elurWorklet.cpp` (segundo runtime
  QuickJS + JNI + ciclo de vida + sync) antes del contrato. Es el
  diferenciador real, pero retrasa meses la pieza que todo lo demás
  consume — y el contrato es exactamente igual con o sin él.
- **Captura implícita de closure** (estilo Reanimated con babel):
  requiere plugin de transformación en el build; la captura explícita
  `{ signals }` es honesta, testeable y suficiente en v1. Si el linter
  de Capa 7 llega, puede ofrecer el azúcar después sin romper nada.

## Consecuencias

- Sin bump de versiones: `kind:"worklet"` y `class:"continuous"` ya
  existen en el IR; `WorkletSpec` viaja en props JSON.
- Los worklets del usuario se escriben una vez y corren en todos los
  runners — la diferencia es rendimiento, no semántica.
- El fallback `MainThreadRunner` mantiene la regla de coalescencia:
  como mucho un batch por frame cruza el bridge.
- Tests: `test-worklet.test.ts` (serialización, captura explícita,
  driver rAF en web, `.worklet` → handler kind) + paridad qjs/hermes
  del path DOM-free (serialización del spec es motor-agnóstica).
- Trabajo nativo diferido queda explícito en el plan: `UIThreadRunner`
  Android (segundo contexto QuickJS), signal-sync channel, aplicación
  directa de ops en renderer.
