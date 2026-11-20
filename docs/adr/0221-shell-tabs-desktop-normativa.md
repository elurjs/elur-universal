# ADR-0221 — `shell` kind:"tabs" en desktop: `chrome:"none"` + barra propia

## Estado

Aceptada (normativa). Cierra el ítem pendiente de §14.

## Contexto

El prop `shell` con `kind:"tabs"` materializa en Android un
`BottomNavigationView` (chrome de tabs inferior). Esa metáfora es idioma
móvil: ni GTK4 ni WinUI 3 tienen un "bottom tab bar" idiomático de
escritorio.

- ADR-0177 ya declaró el gap en Linux: salida `chrome:"none"` + barra
  propia de la app.
- Windows quedó pendiente: WinUI 3 ofrece `NavigationView` (rail/lateral,
  no tab bar) y `TabView` (tabs de documentos tipo navegador, no de
  navegación de app). Mapear `kind:"tabs"` a cualquiera cambiaría el
  idioma visual que el contrato declara.

## Decisión

**Desktop (`linux`, `windows`): `chrome:"none"` + barra propia de la app**
es la vía normativa — igual que ADR-0177 en Linux.

- El modelo router/shell JS (`kind:"tabs"`, stacks por tab, `activeTab`,
  restauración) funciona completo en desktop — lo que queda `no` es solo
  el **chrome nativo** (el widget de barra).
- La app compone su barra con nodos normales (`row` + `button` con
  handlers `__elur_tab:<tabId>`) — mismo mecanismo que ya usa la web
  cuando `chrome:"none"`.
- No se introduce chrome de plataforma distinto por OS: una app con
  `kind:"tabs"` se ve igual en linux y windows (paridad visual, no
  "paridad de widget distinto").

## Consecuencias

- `shell`/`activeTab` quedan `no` en linux+windows con `warnOnce` —
  permanente, no deuda técnica.
- Si en el futuro se pide chrome desktop, la opción correcta es una prop
  nueva (`shellChrome:"rail"|"tabstrip"`) con su propio ADR — no reusar
  `kind:"tabs"` para un idioma distinto.
- La matriz (`src/ir/schema.ts`) ya declara la clase `normativa` —
  solo se actualiza la nota para reflejar que la decisión cubre ambos
  desktops.
