# ADR-0177: Gaps Linux alcanzables — `dir`, `as` (heading) y NavState persistente

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

ADR-0176 dejó tres gaps declarados en el harness Linux: `dir` y `as`
sin soporte (warn `prop-pendiente`), y NavState sin persistencia tras
muerte de proceso (el módulo `state` existía en el host pero el def JS
declaraba `platforms:["android"]` — excluido → sentinel → no-op). Este
ADR cierra los tres y documenta los que resultan genuinamente no
alcanzables en GTK4.

## Decisión

### `dir` — implementado (paridad Android)

`gtk_widget_set_direction` (LTR/RTL) + alineación del ink en hojas
`text`: `dir=rtl` ⇒ `GTK_JUSTIFY_RIGHT` (CSS `dir` ≈ `text-align:start`
que resuelve a la derecha para contenido LTR). Detalle no obvio: con
`wrap=TRUE` el PangoLayout ocupa todo el ancho asignado y `xalign` no
tiene espacio libre que mover — la alineación intra-layout la manda
`justify`. Un `textAlign` explícito gana (`n.alignSet`), igual que CSS.

En contenedores, `dir` no reordena hijos — igual que en Android, donde
`layoutDirection` tampoco reordena el flex de Yoga (las posiciones ya
vienen absolutas del engine). Paridad honesta, no divergencia nueva.

### `as` — implementado con la misma cota que Android

Android solo materializa `h1..h6` → `setAccessibilityHeading`. GTK4
permite `accessible-role` por instancia: `h1..h6` ⇒
`GTK_ACCESSIBLE_ROLE_HEADING` + `ROLE_DESCRIPTION` con la etiqueta
original ("h1"). El resto de etiquetas se ignora, idéntico a Android.
Verificado: el nodo `as="h1"` aparece con role `heading` en el árbol
AT-SPI (check `TCK-A11Y-AS`).

### NavState — persistencia a disco write-through

Android usa `savedInstanceState`; el escritorio no tiene equivalente.
El módulo Linux escribe cada `save` a
`$XDG_STATE_HOME/elur/<appId>/navstate.json` (tmp+rename atómico —
un crash a mitad de write no deja un snapshot truncado) y `getRestore`
lee el seed perezoso una vez por sesión, misma semántica que
`restoreJson` en Android. `platforms: ["android","linux"]` en
`stateModuleDef` habilita el handle real.

Decisión de producto: quit→relaunch restaura el stack — equivalente al
restore de session en desktop, no al "siga" móvil. El reader JS valida
la ventana de versiones (`STATE_SNAPSHOT_MIN/MAX`) y descarta con log
lo ilegible, así que payloads viejos o corruptos → cold boot limpio.

Verificado end-to-end en `TCK-STATE` (bundle `elurLifecycle`):
push `/detail` → SIGKILL → relaunch → árbol AT muestra
`lifecycle-detail` + `estado:saved-session` sin interacción.

### Bug bonus: tema oscuro del escritorio → texto invisible

La sesión de prueba corre `Mint-Y-Dark-Aqua`: GtkLabel resolvía su
color por defecto del tema (casi blanco) — invisible sobre los fondos
claros de la app. Elur posee su paleta (web/Android default = texto
oscuro), así que `BASE_CSS` fija `color:#111` en `.elur-node`; el
provider per-node gana siempre (misma prioridad
`GTK_STYLE_PROVIDER_PRIORITY_APPLICATION`, se añade después → misma
especificidad, posterior gana). Sin este fix el check de tinta del RTL
no podía ni medir.

## Gaps declarados no alcanzables (documentados)

| Prop | Por qué no | Salida |
| --- | --- | --- |
| `enterkey` | GTK4 no expone hint de "acción del Enter" — `input-purpose`/`input-hints` cubren tipo de contenido, no el botón de acción del IME. No hay equivalente a `imeOptions` (IME_ACTION_GO/SEARCH/…). | Warn `prop-pendiente` — sin efecto |
| `shell` (chrome tabs) | Materializa un BottomNavigationView Material — idioma móvil sin equivalente GTK de escritorio (no hay "barra inferior de tabs" idiomática). | `chrome:"none"` + barra propia de la app (el router/shell JS sí funciona) |
| `semantics.actions` | AT-SPI/GTK4 no expone acciones invocables declarativas por widget — `AtspiAction` existe solo en widgets que ya implementan acciones nativas; no hay API genérica para registrar acciones custom. | Gap declarado (igual que web: `no`) |
| Scrollbars | `GTK_POLICY_AUTOMATIC` — chrome de la plataforma como en Android; `overflow:scroll`/`auto` en nodos genéricos se aproxima con clip (`warnOnce style-aprox`, ya documentado). | Aceptado |

## Verificación

`bun cli/tck-platform-linux.mjs` → **20 PASS, 0 FAIL**:

- `TCK-RTL`: inkX ltr=149 rtl=245 (antes gap declarado).
- `TCK-A11Y-AS`: role `heading` en el árbol.
- `TCK-STATE`: stack + app-state restaurados tras kill+relaunch.
- Sin regresiones: suite normal Linux 35/35 + módulos 17/17.
