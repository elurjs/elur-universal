# ADR-0197 — Cableado de `viewport`, `windowInsets` y `reducedMotion`

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`src/runtime/environment.ts` expone tres señales públicas (`viewport`,
`windowInsets`, `reducedMotion`) y `safeArea`/`keyboardAvoiding` las
consumen en el reconciliador. Ningún host llamaba a `setViewport`,
`setWindowInsets` o `setReducedMotion`: las señales se quedaban en sus
defaults (390×844, insets 0, reducedMotion false). `safeArea` y
`keyboardAvoiding` aplicaban padding 0; `viewport.width` no reaccionaba
a rotación/resize. Era una API pública “de papel”.

## Decisión

1. **Handlers reservados en el mount embebido** (`src/app/embedded.ts`):
   - `__elur_viewport` — payload JSON `{width,height,fontScale?}`.
   - `__elur_insets` — payload JSON `{top,right,bottom,left,imeBottom}`.
   - `__elur_reduced_motion` — `"1"`/`"0"`.
   Los handlers llaman a los setters de `runtime/environment.ts`. Son
   aditivos: no cambian el wire ni el ABI; el host que no los emite deja
   los defaults.
2. **Web** (`mountWebApp`): `resize` → `setViewport(innerWidth,
   innerHeight)` al montar y en cada resize; `matchMedia
   (prefers-reduced-motion: reduce)` → `setReducedMotion`; los listeners
   se retiran en `dispose`. Los insets web quedan en 0 (el navegador
   gestiona el viewport).
3. **Android**: `ElurRenderer` emite `__elur_viewport` (unidades lógicas)
   en el listener de layout y `__elur_insets` en
   `setOnApplyWindowInsetsListener` (system bars + IME, en dp).
4. **Linux**: `main.cpp` emite `__elur_viewport` en `notify::default-width/
   height` (GTK ya usa píxeles lógicos). Insets 0 (sin barras de sistema).
   `GdkToplevel:state` (`MINIMIZED | SUSPENDED`, nunca pérdida de foco
   `is-active` — en desktop una ventana sin foco sigue visible) emite
   `__elur_suspend`/`__elur_resume` (appState) y
   `GtkSettings:gtk-enable-animations` emite `__elur_reduced_motion` al
   arrancar y en cada cambio.
5. La matriz de `safeArea`/`keyboardAvoiding` sigue en `approx` hasta
   que la verificación on-device de IME/rotación cierre el carril; el
   cableado existe y es observable por tests.

## Alternativas descartadas

- **Que la app lea `window.innerWidth`**: no es universal (QuickJS/Hermes
  no tienen `window`) y duplicaría la fuente de verdad.
- **Un módulo nativo `window`**: sobredimensionado para tres señales;
  los handlers reservados ya son el canal del contrato embebido.
- **Bump de `BRIDGE_ABI_VERSION`**: los canales son aditivos y
  opcionales; un host que no los emite no rompe.

## Consecuencias

- `safeArea`/`keyboardAvoiding` dejan de ser no-ops en Android cuando el
  inset llega; en web/Linux el padding es 0 (correcto).
- `viewport` reacciona a resize/rotación en web/Android/Linux.
- `reducedMotion` reacciona en web y Linux (GTK); Android puede
  emitirlo desde animator duration scale en una fase siguiente.
- `NodeRef.measureInWindow` se cablea por resolver de backend (ADR-0202).

## Verificación

- `tests/unit/test-environment.test.ts` — setters y clamp de breakpoint.
- `tests/unit/test-host-abi.test.ts` — canales tabulados y vivos.
- Web: resize en Playwright/jsdom actualiza `viewport`.
- Linux: `notify::is-active`/`gtk-enable-animations` conectados en
  `main.cpp`; el TCK del host sigue verde (42/42).
- Android: los canales se emiten en layout/insets; verificación
  funcional on-device pendiente de hardware.
