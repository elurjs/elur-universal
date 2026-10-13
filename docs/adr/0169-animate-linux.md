# ADR-0169 — `animate` en Linux: curvas por keyframe sobre tick + overlay zombie para exit

## Estado

Aceptado e implementado (Linux).

## Contexto

ADR-0023 define `animate`/`animate-exit` como spec serializable que cada
target interpreta: web → WAAPI completo; Android →
`ViewPropertyAnimator` first→last (keyframes intermedios, iterations y
fill ignorados). GTK4 no expone ni WAAPI ni animador de propiedades —
solo el frame clock del widget.

## Decisión

### Motor: tick propio con curvas por propiedad

`gtk_widget_add_tick_callback` (la misma maquinaria del nav, ADR-0164)
conduce la animación por frame. La spec se compila a **curvas por
propiedad**: para cada prop animable (`opacity`, `translateX`,
`translateY`, `scaleX`, `scaleY`, `rotate` — se aceptan los alias WAAPI
`translationX/Y`, `rotation`) se construye la lista ordenada de puntos
`(offset, valor)` tomando `offset` del keyframe o reparto uniforme. El
valor en cada instante es interpolación lineal entre los puntos
adyacentes de esa prop.

Esto es **más fiel a WAAPI que el first→last de Android**: keyframes
intermedios (`{opacity:0},{translateX:20},{opacity:1,translateX:0}`) se
respetan por tramos.

- **Valores**: número → px/deg directo; string `"Npx"`/`"Ndeg"` vía
  `g_ascii_strtod` (locale-independiente — `strtod` bajo es_ES
  truncaría `"1.4"`→1, mismo pozo ya visto en transforms).
- **Easing** mapeado a cúbicas: `linear`, `ease-in`, `ease-out`,
  `ease-in-out`, `ease`/desconocido→ease-out cúbico. Aplicado al
  progreso de la iteración completa (WAAPI lo aplica por intervalo
  entre keyframes — aproximación declarada).
- **iterations** (−1 = ∞), **delay**, **direction**
  (`normal|reverse|alternate|alternate-reverse`) y **fill**
  (`none|forwards|backwards|both`) soportados — superan a Android.
- **opacity** → `gtk_widget_set_opacity`; las partes de transform →
  `n.animTf`, mapa que **pisa** las claves de `n.transform` al
  recomponer el CSS del nodo (como WAAPI/VPA sobre el estilo base).
- **Replay**: un `animate` nuevo cancela el tick anterior
  (`remove_tick_callback` corre el free síncrono) — último spec gana,
  igual que `el.getAnimations().cancel()` en web.
- **fill:none** al terminar restaura la base (`animTf` limpio +
  `baseOpacity` guardada al lanzar); `forwards`/`both` retienen el
  último frame en `animTf`.
- Frame inicial aplicado al recibir el spec (paridad Android: fija el
  primer keyframe ya — sin él, el estado final aparece ~16ms).

### Exit: widget zombie retenido como overlay

ADR-0023 v2 exige `remove-child` antes que `delete-node` en toda
remoción. En Linux:

- `remove-child` sobre nodo con `exitSpec` **omite el detach GTK**: el
  widget queda parenteado en su `GtkFixed` en la última posición —
  Yoga ya lo sacó, los hermanos refluyen a su alrededor y él sigue
  donde estaba. Es exactamente el `ViewOverlay` de Android (posición
  absoluta congelada) sin necesidad de re-parenting: `GtkFixed` no
  recoloca hijos por sí solo.
- `delete-node` mueve el `AppNode` a `exiting_` (mapa zombie por id) y
  lanza la animación con `fill` forzado; el free del tick lo destruye
  (unparent + unref + providers).
- **Barrido**: `exitPending` sin `delete-node` en el mismo batch =
  detach real (pool/diff) → se destruye al final del `applyFrame`,
  equivalente al `queueMicrotask` web y al `sweepPendingExitDetach`
  Android.
- Reentrancia: siempre `move` → `erase` → `destroy` (el free del tick
  no reencuentra el nodo en ningún mapa y solo suelta su `NodeAnim`).

## Verificación

`examples/anim` (auto-dirigido con `setTimeout` ADR-0134):

- enter `{opacity:0,translateX:-60}→{1,0}` 700ms ease-out: CSS
  `translateX(-60→0)` monotónico por tick; `fill:none` restauró base.
- pulso `scale 1→1.25` 500ms `iterations:-1` `alternate` `ease-in-out`:
  oscilación continua >80s.
- chip con `animate-exit` `{opacity:1,ty:0}→{0,30}` 450ms ease-in:
  `remove-child`+`delete-node` → zombie animó `translateY 0→30` en
  ~450ms exactos y desapareció (destruido por el free). Remount limpio.
- Sin GTK criticals ni leaks visibles.

## Limitaciones declaradas

- Solo las 6 props del subset (Android idéntico; el resto de keyframes
  se ignoran en silencio — divergencia clase `aproximacion`).
- Easing por iteración, no por intervalo de keyframe.
- `transform-origin` es el centro (default GTK = default CSS) — no
  configurable por spec.
- Animaciones por frame/spring/gesture siguen siendo terreno de
  `uiWorklet` (ADR-0087/0089), fuera de alcance aquí.

## Consecuencias

Sin cambio de contrato: `animate` viaja por `update-props` como prop
JSON — sin bump de ABI. El divergences de schema para linux pasa a
`approx` con esta nota.

## Actualización (2026-10-10)

`animEase` acepta además el literal `cubic-bezier(a,b,c,d)` (resuelto
exacto con `bezierY`, parseo `g_ascii_strtod`) y `spring` ≈
`cubic-bezier(.34,1.56,.64,1)` — la misma curva que emite el backend
web (ADR-0165). Los nombres `ease`/`ease-in`/`ease-out`/`ease-in-out`
siguen como polinomios aproximados; web usa las curvas CSS exactas.
Hallazgo transversal: Android (`Accelerate`/`Decelerate*Interpolator`)
y el runner JS (`runner.ts`, cuadráticas) aproximan con curvas
distintas entre sí — mismo nombre, tres familias. Pendiente declarado:
curvas normativas = definiciones CSS cubic-bezier en los tres hosts.
