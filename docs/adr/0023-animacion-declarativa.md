# ADR-0023 — Prop `animate`: animación declarativa serializable

## Estado

Aceptado (v1: enter/attention animations; exit animations y worklets pendientes).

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
