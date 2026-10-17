# ADR-0190 — `semantics.actions` en Linux vía GtkActionMuxer del widget

## Estado

Aceptado e implementado (Linux).

## Contexto

`semantics.actions` (CSV `id|Etiqueta`, ADR-0152) era el único gap
certificado del vocabulario semántico en Linux: `applySemantics`
avisaba (`warnOnce`) y ADR-0171/0177 suponían que cerrarlo requería un
`AtspiObject` propio por nodo implementando `org.a11y.atspi.Action` —
ruta que el spike confirmó como callejón sin salida: GTK4 posee la
exportación AT-SPI entera (`GtkAtSpiRoot` dueño de la raíz y del
espacio `/org/a11y/atspi/accessible/*`), así que un objeto paralelo no
puede injertarse en el árbol que los AT recorren.

Hallazgo posterior: GTK4 **ya** alimenta la interfaz Action de AT-SPI
con el `GtkActionMuxer` del widget — la vtable genérica
(`widget_action_vtable` de `gtkatspiaction.c`, fallback para todo
`GTK_IS_WIDGET` sin tabla propia) lista las acciones del muxer por
D-Bus y `DoAction` las invoca con `gtk_widget_activate_action_variant`.
Es el mecanismo por el que `GtkEntry` expone hoy `clipboard.cut`/
`menu.popup` a Orca. `gtk_widget_insert_action_group()` es API pública
desde GTK 4.0 e inserta un `GActionGroup` **por instancia**.

## Decisión

`actions` materializa un `GSimpleActionGroup` por nodo insertado en el
muxer del widget con el nombre de grupo **`"elur"`**
(`gtk_widget_insert_action_group(w, "elur", group)` — el parámetro name
no admite NULL: la aserción GTK lo rechaza y el grupo nunca entra al
muxer, bug observado en TCK). AT-SPI lista entonces `elur.<id>`; el
saneador conserva el id declarado en `a11yActionMap` para el payload.

- Parse CSV `id|Etiqueta` igual que Android; el `id` se sanea a nombre
  GAction válido (`[a-zA-Z0-9.-]`, sin punto inicial; fallback
  `act-<hash>`) y `a11yActionMap` conserva el id declarado para el
  payload — el evento siempre lleva el id del contrato.
- `DoAction` → `activate` → `onA11yAction`: despacho en orden paridad
  Android — handler `action` attachado con `{action:"<id>"}` (origen
  `user`); si no hay, cae al `press` del nodo.
- `expanded` deriva además la acción invocable `expand`/`collapse`
  (paridad `ACTION_EXPAND`/`ACTION_COLLAPSE` de Android): estado true
  ofrece `collapse`, false ofrece `expand`, null retira.
- Reemplazo total por escritura (un `actions` nuevo sustituye al set;
  null/"" lo vacía) — la acción derivada de `expanded` se preserva.
- `attach-event` `action` solo guarda el bind — no hay controller GTK
  que instalar (la vía de disparo es AT-SPI, no un gesto).

**Matriz**: `actions.linux` y `action.linux` pasan `no`→`approx`
(clase `aproximacion`): la etiqueta `id|Etiqueta` no tiene canal —
`GetLocalizedName`/`GetDescription` devuelven el nombre de la acción,
así que el AT anuncia el **id**, no la etiqueta. Y el evento `action`
solo es invocable por AT (DoAction); no existe el disparo programático
equivalente al `elur:action` de web. Presupuesto `aproximacion`
23→25 en `tests/divergences/manifest.json`.

Limitación honesta: las tablas estáticas por GType ganan sobre la
vtable genérica — `button`/`text-input`/`switch` solo listan sus
acciones propias (p.ej. `button` expone `click`, que activa `press`
vía `gtk_widget_activate`). Las acciones custom solo se listan en
widgets genéricos (view/row/column/text/scroll/image/…).

## Verificación

`tests/tck/pv.ts` declara `<column label="tck-actions"
actions=["archivar"] @action=…>`; el harness T6
(`cli/tck-platform-linux.mjs`) reemplaza `TCK-GAP-ACTIONS` (que
asertaba el warn) por:

- `TCK-GAP-ACTIONS` — regresión invertida: el warn de gap debe estar
  **ausente** del log.
- `TCK-ACTIONS-LIST` — el dump AT-SPI del nodo lista la acción
  (`pyatspi queryAction().getName(i)`).
- `TCK-ACTIONS-DO` — `DoAction` real → el evento `action` llega a JS y
  el texto `act:archivar` se materializa en el árbol AT.

`cli/tck-linux-atspi.py` gana el campo `actions` por nodo en `dump` y
el comando `doaction <app> <name> <i>`.

## Alternativas descartadas

- **`AtspiObject` propio por nodo** (hipótesis de ADR-0171/0177):
  imposible — los objetos no se injertan en el árbol exportado por
  GTK4 (raíz y paths son propiedad de `GtkAtSpiRoot`); ningún AT los
  alcanzaría.
- **Acciones a nivel de clase** (`gtk_widget_class_install_action` en
  un `ElurActions` custom): sigue siendo el fallback si el listado por
  instancia fallara en algún minor de GTK4, pero fija el vocabulario
  en compile-time — el set por nodo exige la vía de instancia.
- **Buscar los `id|Etiqueta` por otro canal AT-SPI** (p.ej. describir
  las acciones en la descripción del nodo): contaminaría el texto
  anunciado del nodo con metadatos — peor UX que anunciar el id.

## Consecuencias

Sin cambio de contrato ni bump de versión: `update-semantics` ya lleva
`actions` y `attach-event` ya lleva `action`; esto es materialización
de host. `SEMANTICS_VERSION` sigue en 3. Web mantiene `no` (sin API
DOM para acciones invocables por SR) — la matriz queda
`web:no / android:exact / linux:approx`.
