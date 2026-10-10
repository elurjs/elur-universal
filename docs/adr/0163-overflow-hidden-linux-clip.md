# ADR-0163 — overflow:hidden en Linux: ElurClip + aislamiento de kv en el runner

Estado: implementado — verificado con prueba aislada (hijo 170px
clipeado a caja 50px), app real (barras del marigram dentro de su caja
10px) y `visual-parity --linux` sin regresión (home 168/168 comunes,
6 divergentes = baseline).

## Contexto

`GtkFixed` **no clipea hijos**: cada hijo recibe su medida natural
(`size_allocate` delega al hijo) y dibuja fuera de la alocación del
padre — medido en máquina: un `GtkLabel` de 170px dentro de un fixed
de 50px dibuja completo. `GtkViewport`/`GtkScrolledWindow` tampoco
resuelven el caso general: su medida natural es la del hijo, así que
el fixed padre les asigna grande → no recortan nada (medido igual).

`overflow:hidden` es semántica real del IR (`overflow: visible|hidden|
scroll|auto`) y la usa Mareas en `gauge()` — sin clip el relleno de las
barras se dibuja cuadrado sobre el borde redondeado.

## Decisión

`ElurClip` (`elur_clip.{h,cpp}`): GtkWidget contenedor de un hijo que

1. reporta como medida la **caja Yoga almacenada** (`elur_clip_set_box`
   la alimenta en cada layout) → el `GtkFixed` padre le asigna
   exactamente la caja, no el natural del hijo;
2. aloca al hijo a su alocación completa;
3. activa `GtkWidget:overflow=hidden` → GTK clipea el subárbol del
   hijo a esa alocación.

En el applicator, `overflow:hidden` (y `scroll`/`auto` sin scroll-view,
con warn de aproximación) inserta `w → clip → innerFixed` dentro del
`w` existente: los hijos previos se re-emparentan conservando su
coordenada Yoga (`layX/layY` que el layout ya registra) y los nuevos
entran al inner vía `surfaceOf`/`n.inner` — mismo patrón que
scroll-view.

**Ampliación (post-verificación)**: el clip respeta `borderRadius` —
GTK4 recorta `overflow:hidden` a la *border box computada*, que ya
incluye el radio CSS. Basta emitir `border-radius` también en el
widget clip (`#elur-clip-<id>` desde `applyVisualCss`); verificado con
examples/cliprad (estadio r=40 y rounded-rect r=8 recortan redondeados).

## Alternativas descartadas

- **`GtkWidget:overflow=hidden` sobre el `GtkFixed` existente**: no
  recorta — la alocación del fixed ya es el natural de los hijos.
- **`GtkViewport`/`ScrolledWindow` con policy NEVER**: su medida natural
  es la del hijo → el fixed padre les asigna grande → sin clip.
- **Clip en `snapshot` del host**: exige interponer paint en cada
  contenedor; `overflow` del widget ya da el clip con la alocación
  correcta una vez la medida reporta la caja Yoga.

## Hallazgo adyacente: estado persistido contamina la paridad

Al verificar se midió una regresión falsa (6→39 divergentes, todas en
las barras de marea): el `kv` del host persiste
`XDG_DATA_HOME/elur/<app>/kv.json` y una sesión manual había guardado
`favorites:["gijon"]` → `featuredId` restauraba Gijón mientras el SSR
web arranca limpio → **puerto distinto, curva de marea distinta**. No
era el clip — la baseline stash+rebuild daba el mismo árbol.

El runner ahora fija `XDG_DATA_HOME` a un `mkdtemp` por ejecución
(`collectLinux`) — estado fresco determinista, mismo criterio que
`--now` para el reloj. Documenta que cualquier persistencia ambient
(kv, tema, idioma) debe neutralizarse en carriles de comparación.
