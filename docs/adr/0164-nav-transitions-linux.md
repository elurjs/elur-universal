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

## Corrección — la ventana crecía en cada nav (bug encontrado)

Con la animación activa, cada nav-* agrandaba la ventana y el tamaño se
acumulaba (390 → 1293 → …). Causa raíz compuesta:

1. Durante la transición la entrante queda a `+W` (push) dentro del
   fixed interno del shell → la medida natural del `GtkFixed` es la
   unión de hijos ≈ 2·W.
2. El shell se hizo `ElurClip` para reportar su caja Yoga en vez de la
   unión de hijos — pero `elur_clip_set_box` solo se alimenta desde el
   sink de `layoutIfDirty`, y `emitDfs` emitía solo **hijos** del root:
   el shell (que *es* el root Yoga) nunca recibía su caja → el clip caía
   al fallback "medida natural del hijo" → reportaba la unión inflada.
3. GTK agrandó la ventana para alojar la natural inflada;
   `notify::default-width` → `setViewport(1293)` → Yoga relayout con el
   viewport nuevo → el clip tomaba la caja agrandada → el crecimiento
   se fijaba y se acumulaba.

**Fix**: `layoutIfDirty` emite también el nodo raíz (además de sus
hijos). El sink alimenta el box del `ElurClip` del shell y lo posiciona
en el `GtkFixed` raíz — como cualquier otro nodo. Verificado: 3 ciclos
push+pop con `gtk_widget_measure` instrumentado → `shell nat=390`,
`rootFixed nat=390`, ventana 390×844 constante.

La regla general: **un widget off-canvas de transición puede existir
dentro del viewport del shell, pero nunca puede contribuir a la medida
natural que ve la ventana** — eso exige que el contenedor que lo aloja
(ElurClip) tenga su caja alimentada.

## Corrección 2 — flash/stall al inicio del push

Síntoma reportado: en el push la pantalla "se queda" ~0.1s y después
avanza. Causa: la op `nav-push` posiciona la entrante a `+W` durante el
batch, pero `relayout()` corre al final del mismo flush y re-emite la
caja Yoga de cada nodo → `gtk_fixed_move` devolvía la entrante a su
posición final visible; el primer tick (~60ms después, cuando el bucle
principal queda libre tras las ~90 medidas/posiciones del batch) la
volvía a `+W` y animaba. Resultado: flash de la pantalla final + salto
al inicio del slide.

**Fix**: `navAnimating_` (conjunto de widgets en transición) — el sink
de relayout omite `gtk_fixed_move` para los widgets animados (el
`size_request` sí se aplica); `navAnimFree` los retira al terminar el
tick, cuando ya están en su posición final. Latencia residual de ~60ms
hasta el primer tick = coste de montaje del batch (medidas Pango +
posiciones) — equivalente al montaje DOM previo a WAAPI en web; la
animación en sí corre a 60fps sin saltos (verificado: curva monotónica
390→0 por tick instrumentado).

## Actualización (2026-10-10)

Dos aproximaciones declaradas arriba quedaron superadas:

- **Easing**: la curva system ya no es `1-(1-t)³`. `bezierY` resuelve
  `cubic-bezier(.32,.72,0,1)` exacta por bisección sobre x(t) (commit
  `09e9194`) — la aproximación divergía +0.20 de la curva web a mitad
  de vuelo.
- **`custom`**: ya no cae a system. ADR-0165 interpreta el descriptor
  declarativo (`def`) con el mismo tick; una capa declarada especifica
  todo su movimiento (las props ausentes no heredan el slide system).
  Nombre desconocido → system + warnOnce, ahora resuelto en JS antes de
  emitir.

El overlay de saliente e `insert_before` sirven además al swipe-back
interactivo (ADR-0013 §6): `popPreview` monta la previa con
`insert-child index=0`, que el applicator respeta con
`gtk_widget_insert_before`.
