# ADR-0023 — Prop `animate`: animación declarativa serializable

## Estado

Aceptado (v1: enter/attention; v2: exit animations con detach diferido
y overlay de salida — ver §Exit animations; worklets en ADR-0087/0089).

## Contexto

Phase 1.5 pide "animaciones declarativas + worklets". La parte worklet
(mini-contexto QuickJS-ng en el UI thread para animar sin cruzar el
bridge por frame) es trabajo nativo pesado. Pero el *contrato*
declarativo — un spec de animación en props — no necesita worklets para
la mayoría de casos: las animaciones de entrada/salida/atención se
disparan una vez por cambio de spec, no por frame.

## Decisión

### Contrato

`animate` es un prop IR más: viaja en `update-props`/`changedProps`
(JSON) sin cambiar el ABI — mismo mecanismo que `draw` (ADR-0020).

```ts
type AnimationSpec = {
    keyframes: Array<Record<string, string | number>>;  // estilo WAAPI
    duration?: number;     // ms (default 300)
    delay?: number;        // ms
    easing?: string;       // CSS easing (web) → interpolator (Android)
    iterations?: number;   // -1 = infinito (JSON no lleva Infinity)
    fill?: "none" | "forwards" | "backwards" | "both";
    direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
};
```

Uso:

```tsx
ui`<column animate=${{ keyframes: [{opacity:0},{opacity:1}], duration: 200 }}>
     <text>Hola</text>
   </column>`
```

### Semántica

- **Disparo**: al llegar el prop (mount) y en cada cambio del spec.
  Bound a signal (`{kind:"signal"}`) → el reconciler re-emite
  `update-props` → el backend re-ejecuta la animación (el último spec
  gana; la animación previa del elemento se cancela).
- **Web**: `element.animate(keyframes, options)` (WAAPI) directo —
  el spec es un subset JSON-compatible del KeyframeEffect. Sin WAAPI
  → no-op silencioso.
- **Android**: `ViewPropertyAnimator` first→last keyframe sobre las props
  soportadas (`opacity`→alpha, `translationX/Y` con px→dp, `scaleX/Y`,
  `rotation`). Easing `linear|ease-in|ease-out` → interpolator. Los
  keyframes intermedios, `iterations` y `fill` se ignoran en v1.
- **SSR**: `animate` es objeto → el serializador lo omite (no es markup).
  Al hidratar, el mismo update-props reproduce la animación una vez —
  paridad con el mount SPA.

### Exit animations (`animate-exit`)

El prop `animate-exit` guarda el spec en el elemento (web:
`__elurExit`; Android: `exitSpecs[id]`). Al llegar `delete-node`:

- **Web**: `playExitAnimation` — spec con `fill:"forwards"` forzado; el
  elemento se remueve en `animation.finished` (incluso si se cancela —
  el nodo ya murió en el IR; deferred-remove solo afecta al DOM).
- **Android**: `ViewPropertyAnimator.withEndAction { removeView }` —
  anima a los valores del último keyframe.

El id sale de `elementMap`/`views` en cuanto llega la op — el IR ya no
lo considera vivo; solo el píxel permanece hasta el frame final.

**Orden de ops (v2).** El reconciler emite `remove-child` ANTES de
`delete-node` en toda remoción de subárbol (diff de listas, destroy de
pantalla). Un detach inmediato haría la animación invisible: la vista ya
no está en pantalla cuando `delete-node` intenta animarla. El host debe
tratar `remove-child` como *detach lógico diferido* cuando el hijo tiene
exit-spec:

- **Web**: `remove-child` con `__elurExit` conserva el elemento en el DOM
  (el exit-anim corre sobre él). Si el `delete-node` esperado no llega en
  el batch (pool/detach real), un `queueMicrotask` post-flush remueve el
  elemento como detach normal — el flag consumido por `delete-node` es la
  barrera que distingue ambos casos.
- **Android**: `remove-child` con `exit-spec` reparentea la vista al
  `ViewOverlay` del container raíz (`exitOverlayViews`). Retenerla en su
  padre NO basta: el re-layout sin el nodo muerto colapsa los bounds del
  padre y `clipChildren` oculta la animación en seguida. El overlay no
  entra en `childCount` (no contamina la heurística top-screen de
  `applyNavTransition`, ADR-0013) y dibuja la vista en sus coordenadas
  absolutas de pantalla. `sweepPendingExitDetach` al final de cada batch
  remueve las retenidas cuyo `delete-node` nunca llegó; `insideExitOverlay`
  evita que los delete-node de descendientes descuarticen el subárbol
  antes de que termine el fundido.

Verificado on-device (Redmi Note 15 Pro, Hermes): `remove-child` →
overlay, `playExitAnimation` con `attached=true`, `endAction` a los
2516ms sobre spec de 2500ms — frame intermedio muestra el chip
semitransparente en su posición original mientras los hermanos ya
refluyeron.

### Lo que NO cubre v1

- **Animaciones por frame / springs / gesture-driven**: requieren el
  worklet context en UI thread (Phase 1.5 pendiente).
- **Parallax de dos pantallas en nav-***: la saliente está detached
  cuando llega la op (ADR-0013) — deferred-detach es trabajo posterior.
- **`iterations`/`fill` en Android**: ViewPropertyAnimator no repite;
  un spec completo necesita `ValueAnimator`/`ObjectAnimator` por prop —
  v1 anima una sola iteración al valor final.

## Alternativas descartadas

- **Animar via `update-style` diff**: interpolar entre estilos requeriría
  que el backend infiera transiciones CSS — implícito, difícil de
  controlar, y no cruza a nativo (no hay CSS transitions en Views).
- **Esperar a worklets**: dejaba Phase 1.5 entera bloqueada por trabajo
  nativo; el 80% de animaciones de apps son enter/attention que este
  contrato ya cubre.
- **`animate` como tipo IR nuevo**: innecesario — es un prop, no un nodo;
  reutilizar `update-props` mantiene el ABI intacto.

## Consecuencias

- Sin bump de versiones: props JSON, vocabulario de nodos intacto.
- Tests: `test-web-animate.test.ts` (spec estático, iterations:-1→Infinity,
  replay por signal, specs inválidos).
- Kotlin: `playAnimation` en ElurRenderer (ambos paths: binario y JSON).
