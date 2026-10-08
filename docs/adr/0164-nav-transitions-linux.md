# ADR-0164 — Transiciones nav-* en Linux: tick-callback + overlay de saliente

Estado: implementado — verificado en máquina con capturas mid-slide
(XTest): nav-pop muestra la entrante deslizando desde la izquierda y la
saliente como overlay yéndose a la derecha (lectura iOS del back, igual
que web).

## Contexto

Las ops `nav-push`/`nav-pop`/`nav-replace` llegaban al host y se
ignoraban — el cambio de pantalla era un switch instantáneo mientras
web las anima con WAAPI (ADR-0013 Phase 1.5): entrante slide 100%→0
(push) o -30%→0 (pop), saliente parallax -30%/+100%, replace = fade
180ms, `kind:"none"` = no-op, `custom` = registry JS.

GTK4 no tiene WAAPI ni `transform` CSS en widgets; el layout lo
controla `gtk_fixed_move` con posiciones Yoga.

## Decisión

**Animación por tick**: `gtk_widget_add_tick_callback` sobre la entrante
interpola `gtk_fixed_move` cada frame (~60fps), ease-out cúbico
`1-(1-t)³` ≈ `cubic-bezier(.32,.72,0,1)` del web (aproximación
declarada). Al terminar, la entrante queda en su posición Yoga exacta
y la opacidad restaurada.

**Overlay de saliente**: `remove-child` de un hijo de `shell` guarda el
widget en `detached_` (ref propia — su `delete-node` puede llegar antes
de la op nav). La nav lo re-inserta en la superficie del shell:
- **push**: `insert_before` la entrante → queda *debajo* y sale 0→-30%;
  la entrante encima entra desde +100%.
- **pop**: `fixed_put` la re-añade *encima* → sale 0→+100%; la entrante
  debajo se revela -30%→0.
- **replace**: crossfade de la entrante (opacity 0→1, 180ms).

`kind:"none"` → no-op + suelta el detached. `custom` → warnOnce y cae a
system (sin registry JS en el host — declarado).

## Alternativas descartadas

- **`GtkRevealer`**: su slide "revela" creciendo la caja, no el push
  cubriente de una pantalla completa; además exigiría envolver cada
  pantalla en un widget distinto al shell.
- **CSS `transition`**: GTK4 CSS no tiene transiciones ni transform.
- **Snapshot/paint a un `GtkPicture` animado**: copia de píxeles por
  frame y pierde interactividad — innecesario cuando el contenido real
  puede moverse por coordenada.

## Consecuencias

- El z-order en GtkFixed es orden de inserción — el mismo invariante
  que documenta insert-child.
- Durante la animación un relayout puede re-poner la posición Yoga y
  cortar el efecto — aceptable en fase 1 (los layouts no corren durante
  el push típico).
- El detached vive referenciado hasta que la nav lo consume o se
  limpia en el siguiente detach/shutdown — no se libera nunca a mano
  fuera de esos puntos.
