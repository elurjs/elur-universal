# ADR-0171 — update-semantics → AT-SPI en Linux (GTK4 a11y por instancia)

## Estado

Aceptado e implementado (Linux).

## Contexto

`update-semantics` (op 24, ADR-0108/0117/0152, `SEMANTICS_VERSION=3`)
llegaba a Linux y solo advertía — ningún nodo era accesible para Orca/
AT-SPI. El contrato define el vocabulario escalar
(`label accessible role live checked selected disabled hint focused
focusable expanded invalid required valueMin/Max/Now/Text actions`);
cada host materializa en su toolkit a11y.

GTK4 expone a11y **por instancia** sin subclassing: propiedad GObject
`accessible-role` + `gtk_accessible_update_state/property` +
`reset_state/property` sobre `GtkAccessible`. El bridge AT-SPI del
propio GTK exporta el árbol al bus a11y de la sesión
(`org.a11y.atspi.*`) — no hay capa de traducción propia.

## Decisión

Materialización directa clave→API en `Applicator::applySemantics`:

- `label`→`PROPERTY_LABEL`, `hint`→`PROPERTY_DESCRIPTION`,
  `required`→`PROPERTY_REQUIRED`, `valueMin/Max/Now`→`PROPERTY_VALUE_*`,
  `valueText`→`VALUE_TEXT`; `null` → `reset_property` (retirada real,
  mismo tag semántico que update-style).
- `role`→prop `accessible-role` de la instancia (mapa ARIA→
  `GTK_ACCESSIBLE_ROLE_*` cerrado) + `ROLE_DESCRIPTION` con el nombre
  ARIA original — paridad con el `roleDescription` de Android para
  roles sin equivalente.
- `accessible=false`→`accessible-role=NONE`. Hallazgo:
  `STATE_HIDDEN` es solo un flag informativo — el bridge siguió
  publicando el nodo al árbol (verificado con pyatspi). ROLE_NONE es
  la exclusión real (`aria-hidden`). Se conserva el rol natural
  (`savedRole`) y el declarado (`roleDecl`) para restaurar al salir.
- `checked`→`STATE_CHECKED` con tristate real
  (`GTK_ACCESSIBLE_TRISTATE_MIXED` — exacto; Android aproxima con
  `isChecked`). Además materializa el widget (`gtk_switch_set_active`)
  como en ADR-0117: el estado no es solo informativo.
- `disabled`→`STATE_DISABLED` + `gtk_widget_set_sensitive` (misma
  decisión Android: la semántica afecta a la interacción).
- `selected`/`expanded`/`invalid`→sus `STATE_*`; `invalid` soporta
  `grammar`/`spelling` (`GtkAccessibleInvalidState`, más fino que
  Android).
- `focused`→`gtk_widget_grab_focus`/`root_set_focus(NULL)`;
  `focusable`→`set_focusable` (null restaura el default del tipo).
- `live`→`n.liveLevel`; en `updateText`, `gtk_accessible_announce`
  (polite→MEDIUM, assertive→HIGH). Dos reglas halladas verificando el
  bus a11y con `dbus-monitor`:
  1. GTK descarta el announce si el contexto AT del widget no está
     realizado (los contextos se crean perezosamente cuando un AT
     consulta el árbol) — sin AT, la señal ni siquiera sale al bus.
  2. El texto del frame de montaje **no** anuncia (`bornCycle` del
     nodo == ciclo de applyFrame) — paridad ARIA: solo mutaciones
     posteriores a la región ya presente anuncian.
- `actions`→gap declarado (warnOnce): `GtkAccessible` no expone
  acciones arbitrarias en widgets genéricos — requeriría un
  `AtspiObject`/interfaz propia por nodo.

## Verificación

`examples/a11ysem` + `pyatspi` sobre el proceso real: el árbol AT-SPI
materializa `push button`/`check box`/`text`/`label` con
`name`/`description` correctos; `CHECKED+CHECKABLE` en el switch,
`SELECTED+SELECTABLE`, `SENSITIVE` ausente en `disabled`, `EDITABLE`
en el input, y el nodo `accessible=false` **fuera** del árbol.

`examples/a11ylive` + `dbus-monitor --address <bus a11y>`: el cambio
de texto emite `org.a11y.atspi.Event.Object Announcement` con el
mensaje en variant y prioridad en detail1; el texto de montaje no
emite nada.

## Consecuencias

Sin cambio de contrato ni bump de versión: la op y el vocabulario ya
existían; esto es materialización de host. La app de referencia (y
toda app con `label`/`role`) se vuelve navegable por Orca en Linux.
`actions` queda en la lista de pendientes declarados del applicator.
