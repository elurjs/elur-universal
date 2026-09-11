# ADR-0013 — Transiciones de navegación (stack)

## Estado

Aceptado (implementación inicial: web WAAPI + Android ViewPropertyAnimator).

## Contexto

`TransitionSpec` y los códigos de transición del wire ya existían en el
Display List (ADR-0012, ops 11/12) pero **nadie los poblaba ni los
aplicaba**: `router.push()` no aceptaba opciones, el screen-host emitía
nav-* sin `transition`, el backend web trataba nav-* como no-op y el
decoder Android leía el byte y lo descartaba.

## Decisión

### 1. API de navegación

`push(url, opts?)`, `replace(url, opts?)`, `pop(opts?)` y
`back(opts?)` aceptan `NavigateOptions = { transition?: TransitionSpec }`.
El default (sin `transition` o `kind:"system"`) es la animación de
plataforma; `kind:"none"` suprime; `kind:"custom"` nombra una transición
registrada por la app.

### 2. Transporte efímero, no persistente

La transición es un **hint del commit**, no estado del entry: el router la
guarda en un slot (`pendingTransition`) escrito *en el momento del commit*
— un push cancelado por guard nunca deja transición huérfana — y el
screen-host la consume (`takePendingTransition`) al emitir la op nav-*.

Consecuencias:

- **No viaja en `NavStatePayload`** (la hidratación SSR no debe replayar
  animaciones: el contenido ya está servido). No requiere bump de
  `NAV_STATE_VERSION`.
- Es de un solo uso; un `pop()` sin opts tras un `push` con transición no
  hereda nada.
- `RouteEntry` no cambia de forma.

### 3. Semántica por op

El screen-host decide la op por forma del stack; la transición viaja en:

- `nav-push` — el spec del `push`/`replace` que la provocó.
- `nav-pop` — el spec del `pop`/`back` que la provocó.
- `nav-replace` — el campo existe en el tipo JS pero **no viaja al wire**
  (el encoder no lo serializa: tab-switch/replace no llevan transición en
  esta iteración). En web un replace anima fade por defecto
  (`transition` undefined → system).

### 4. Animación de una sola pantalla

Cuando la op nav-* llega al backend, la pantalla saliente **ya está
detached** (el orden de ops es: remove/insert-child, luego nav-*). Por
tanto la animación aplica a la pantalla **entrante/revelada**:

- push → slide-in desde la derecha (web `translateX(100%)→0`, Android
  `translationX = width → 0`), 250 ms.
- pop → slide-in desde -30% izquierda.
- replace/tab-switch → fade 180 ms (web).

El parallax de dos pantallas (saliente desplazándose mientras entra la
nueva, estilo iOS) exige *deferred-detach* — conservar la saliente montada
durante la animación — y queda como trabajo posterior.

### 5. Custom transitions

- **Web**: `registerTransition(name, fn)` — `fn(el, navOp, duration)` recibe
  el elemento de la pantalla entrante. Nombre desconocido → fallback a
  system respetando `duration`.
- **Android**: el código custom (2) cae al path system; registry Kotlin es
  trabajo posterior (el wire no transporta `name`/`duration` — ampliarlo
  requeriría bump de `DL_ABI_VERSION`).
- **Sin WAAPI** (`element.animate` ausente): no-op silencioso.

## Alternativas descartadas

- **`transition` en `RouteEntry`**: haría la transición estado persistente
  (¿se serializa? ¿se restaura en pop?), cuando es efímera por naturaleza.
- **Dos pantallas animadas desde el primer día**: requiere reordenar
  detach/attach en el screen-host y coordinar el fin de animación con el
  destroy — complejidad prematura para el default.
- **WAAPI en el reconciler**: los backends son aplicadores puros; la op
  nav-* es el punto de aplicación correcto.

## Consecuencias

- `IR_VERSION`/`DL_ABI_VERSION`/`NAV_STATE_VERSION` sin bump: el wire ya
  declaraba el byte de transición (ADR-0012); esta ADR lo *activa*.
  `nav-replace` gana `transition?` solo en el tipo JS.
- En web, durante el replay de hidratación las ops nav-* no animan
  (`hydrated` gate en `applyHydratingOp`).
- Tests: `test-web-transitions.test.ts` (backend) + propagación
  router→op en `test-screen-host.test.ts`.
