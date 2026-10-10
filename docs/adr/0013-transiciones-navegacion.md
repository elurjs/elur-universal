# ADR-0013 — Transiciones de navegación (stack)

## Estado

Aceptado. Implementado: web WAAPI + Android ViewPropertyAnimator con
parallax de dos pantallas + swipe-back interactivo (web pointer-events,
Android edge-drag nativo). Pendiente: registry custom nativo y
`transition` de nav-replace en el wire.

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

### 4. Animación — parallax de dos pantallas

El screen-host emite `remove-child` (detach, no destroy) de la saliente
antes de la op nav-* — **el elemento sobrevive en `elementMap`** (y la
View en `views`). Los backends explotan eso para el parallax real:

- `remove-child`/`removeChild` sobre un shell registra el hijo
  detachado del frame (`detachedScreens` web / `detachedScreen` Android).
- `nav-push`: entrante `translateX(100%)→0`; saliente re-insertado como
  overlay absoluto → `translateX(0→-30%)`, retirado al `finished`/
  `withEndAction` y estilos restaurados (sigue disponible para reattach).
- `nav-pop`: entrante `-30%→0` (se revela por debajo); saliente sale
  `0→100%` por la derecha — lectura iOS del gesto back.
- `nav-replace` → fade 180 ms (web).
- Sin detach en el frame (primer mount) → solo anima la entrante.

El elemento overlay queda con `pointer-events:none` y se retira del DOM
al terminar — el reconciler ya lo dio por detachado; solo el píxel
permanece durante la transición (mismo patrón que `animate-exit`).

### 5. Custom transitions

- **Web**: `registerTransition(name, fn)` — `fn(el, navOp, duration)` recibe
  el elemento de la pantalla entrante. Nombre desconocido → fallback a
  system respetando `duration`.
- **Android**: el código custom (2) cae al path system; registry Kotlin es
  trabajo posterior (el wire no transporta `name`/`duration` — ampliarlo
  requeriría bump de `DL_ABI_VERSION`).
- **Sin WAAPI** (`element.animate` ausente): no-op silencioso.

### 6. Swipe-back interactivo (web)

El gesto es un reconocedor en el shell + una API de preview en el
screen-host — el router no commiteó nada durante el arrastre:

- `host.popPreview()`: monta la entry previa del stack **bajo** la top
  (`insert-child` con índice `attachedCount-1` — los detached no ocupan
  posición entre los hijos del shell) y devuelve `{prevId, topId}`.
- `host.cancelPopPreview()`: re-detach de la previa (gesto abortado).
- El backend (`attachSwipeBack` en `backends/web`) escucha pointer
  events en el shell: `pointerdown` dentro de 24 px del borde izquierdo
  → `begin()`; `pointermove` → transforms inline sobre ambas (top a
  `translateX(dx px)`, prev parallax `-30%→0`); `pointerup` → commit si
  progreso ≥33% o flick ≥0.3 px/ms — settle animado WAAPI + `commit()`
  (`router.back({transition:none})` — las pantallas ya están en sitio);
  si no → vuelta atrás animada + `cancel()`.
- Los transforms del gesto son inline-style directo — input continuo,
  no estado; igual que el scroll. El commit intercambia el stack real.
- `destroy()` emite `remove-child` antes de `delete-node`: el saliente
  de un pop queda trackeado como detached y el parallax/overlay lo
  consume aunque el nodo ya esté muerto en el IR.
- Cableado: `hydrateUniversal` lo ata tras hidratar (shell adoptado);
  `targets/web/main.ts` tras el primer push (path no-SSR).
- **Android** ✅: `ElurShellView` (FrameLayout del shell) intercepta el
  edge-drag — `onInterceptTouchEvent` con zona de 24dp + slop horizontal
  dominante. El driver vive en `ElurRenderer`: `onSwipeBegin` llama
  `__elur_swipe_begin` → JS `popPreview()` monta la previa vía ops
  normales (drenadas en el acto con `flushPending` + drain de batches —
  `flushOps` aplica síncrono); `onSwipeMove` aplica `translationX`
  directo a ambas Views **sin round-trip JS** (la interpolación nativa
  que el doc pedía — no necesita worklets porque la conducción es
  paramétrica, no lógica de usuario); `onSwipeEnd` settle con
  ViewPropertyAnimator y después `__elur_swipe_commit`/`_cancel` →
  `router.back({kind:"none"})` / `cancelPopPreview()`. Umbrales
  idénticos a web (≥33% o flick ≥300px/s). Veto de `canPop`: el commit
  se detecta posteado (si la top sigue montada tras aplicar las ops,
  el gesto se revierte animado y JS limpia via `cancelPopPreview` al
  resolver `back()=false`).
- `detachedScreen` (Android) se limpia al final de cada batch aplicado:
  "detachado en este batch" — el commit/cancel del swipe emite
  `remove-child` sin op nav-* a continuación, y un resto stale
  animaría la view equivocada en la próxima navegación.
- **Linux (GTK4)** ✅: `GtkGestureDrag` en fase **CAPTURE** sobre el
  fixed interno del shell — la zona edge (24px) gana al scroll hijo;
  fuera de zona el gesto cede el sequence (`GTK_EVENT_SEQUENCE_DENIED`
  en `drag-begin`) y el hijo lo reclama. `drag-begin` →
  `__elur_swipe_begin` → `popPreview` aplica **síncrono** (callHandler →
  flushOps → applyFrame); la previa se detecta como nueva
  `first_child` del fixed (popPreview emite `insert-child` con
  `index=0` — los attached del modelo son solo pantallas, y el fixed
  incluye overlays residuales). `insert-child` con `index` se materializa
  con `gtk_widget_insert_before` (GtkFixed ordena pintado por orden de
  inserción — antes solo appendía). `drag-update` mueve ambas capas por
  `gtk_fixed_move` sin round-trip JS (top `+dx`, prev parallax
  `-30%→0`); ambas entran en `navAnimating_` para que un relayout del
  mismo batch no pise la posición del gesto. `drag-end` → settle
  frame-clock 180ms ease-out → `__elur_swipe_commit`/`_cancel`.
  Umbrales idénticos (≥33% o flick ≥0.3px/ms — la velocidad se estima
  por ventana de ~80ms: GtkGestureDrag no la expone). El veto canPop es
  síncrono (a diferencia del check posteado de Android): si la top
  sigue parentada tras el commit, settle revert 160ms a 0.
  Verificado con input sintético xtest: attach, deny fuera de zona,
  `begin`→preview montado (`insert-child` index=0), release corto→
  `cancel`→re-detach.

## Alternativas descartadas

- **`transition` en `RouteEntry`**: haría la transición estado persistente
  (¿se serializa? ¿se restaura en pop?), cuando es efímera por naturaleza.
- **Deferred-detach en el screen-host**: conservar la saliente montada
  hasta el fin de la animación exigiría que el reconciler conozca el
  timing del backend — el overlay del lado aplicador logra el mismo
  resultado visual sin tocar la semántica detach/destroy.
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
