# ADR-0220 — Target Windows con host nativo WinUI 3

Fecha: 2026-11-16 · Estado: aceptado (columna windows medida 2026-11-17)

## Contexto

El framework tiene hosts verificados en Web (DOM), Android (Kotlin/Views,
Hermes/QuickJS) y Linux (GTK4, QuickJS). `Platform.OS` ya declara
`"windows"` en la unión y `Platform.isNative`/`select` ya lo tratan como
nativo, pero no existe host: `elur dev --target windows` no lanza nada y
`CAPABILITY_PLATFORMS` no tiene columna windows.

## Decisión

**Host nativo WinUI 3** (`targets/windows/`), no WebView2 ni Skia:

- `Microsoft.UI.Xaml.Application` + `Window` como shell; el aplicador
  traduce DisplayOps a `Microsoft.UI.Xaml.Controls` (StackPanel,
  TextBlock, Button, ScrollViewer, TextBox, ToggleSwitch…), siguiendo el
  patrón del aplicador GTK (`elur_applicator.cpp`).
- Se reutiliza la capa nativa compartida: `native/css` (CESM),
  `native/layout` (tabla estilo→Yoga) y QuickJS-ng embebido — mismo
  modelo que Linux (`ElurBridge` host object, `src/backends/native`
  intocado).
- Módulos nativos por plataforma: HTTP sobre WinHTTP, verificación
  Ed25519 sobre BCrypt/CNG, input/state según ABI vigente.
- Empaquetado **unpackaged self-contained**: `WindowsPackageType=None` +
  `WindowsAppSDKSelfContained=true` → `elur-windows.exe` xcopy-deployable
  con `--dir generated --app elurApp.js`, mismo contrato CLI que
  `elur-linux` (dev watch → rebuild → relaunch).

## Alternativas descartadas

- **WebView2**: `.exe` en días pero es el backend web dentro de un
  webview — no prueba nada del contrato nativo ni da widgets reales;
  queda como opción de distribución "web-shell" documentada, no como
  host de paridad.
- **Skia self-drawn**: port de `elur_skia_app.cpp`; look idéntico pero
  controles dibujados, no nativos del SO — el criterio del proyecto es
  paridad con controles de plataforma.

## Consecuencias

- La columna `windows` en `CAPABILITY_PLATFORMS` NO se añade hasta que el
  host compile y se midan niveles reales por prop — la matriz declara el
  aplicador, no la intención (consistente con `CapabilityEntry.linux`).
- `profile.ts`/`sdui` seguirá rechazando `platform:"windows"` hasta ese
  punto — diagnóstico honesto, no perfil inventado.
- Verificación inicial en Windows 11 x64 dentro de VirtualBox (headless +
  SSH + capturas); el host requiere Win10 1809+ / WinAppSDK 1.6+ en la
  máquina destino, documentado para consumidores.

## Medición en vivo (2026-11-17 — VirtualBox Win11, WinAppSDK 1.6)

Host compilado con MSVC 14.44 / SDK 10.0.26100 / QuickJS-ng en proceso;
natprobe (`examples/natprobe`) ejecutado con `--dir` absoluto y captura
`--shot` (PrintWindow→BMP, síncrono en el hilo UI):

- **Verificado exact**: `press` (Space→Click→handler JS), `change`
  (ToggleSwitch Toggled→checked round-trip con pill azul), `scroll`
  (ViewChanged→payload `{y,x,vh,vw,ch,cw,node}` completo),
  `endReached`/`listEnd` (sintetizados por el reconciler desde las
  métricas — disparados ×1), `checked`, `endReachedThreshold`,
  `measureInWindow` (rect real `x=14 y=43 w=362 h=19`),
  `--shot` BMP 390×595 con contenido nativo.
- **approx (cableado, sin medir)**: `placeholder`/`value`/`readOnly`
  (TextBox), `src` (BitmapImage+Uri), `input`/`submit` (TextChanged /
  Enter), `dir`, `horizontal` (scroll-view sin barra horizontal; list
  compone), `inverted` (render correcto, anclaje sin verificar),
  `variant` (los tres valores → ToggleSwitch; checkbox/radio no tienen
  visual propio), `ref` (rect Yoga relativo al padre — walk-up a ventana
  pendiente M1), `safeArea`/`keyboardAvoiding`/`layoutParams`
  (recibidas, sin insets/delegados), `error` (solo fallo de Uri).
- **no**: `refresh` (ScrollViewer sin overshoot/pull — RefreshContainer
  no montado), `paging`, `refreshing`, `scrollTop`/`scrollLeft`,
  `columns`, `spans`, `sticky`, canvas (`draw`), `url` (sin WebView),
  `platform-view`, `shell` material (sin swipe-back), a11y completa
  (`label`/`role`/`live`/`hint`/`valueNow`… sin AutomationProperties),
  `focused`/`focusable`, selection/`maxlength`/`enterkey`/`keyboard`,
  pointer/hover/contextMenu/pan/key/composition/select/action/pinch,
  `shortcut`, `load`, text-input avanzado (multiline/rows/autoCapitalize/
  spellcheck/selectable), `animate*`/`stateStyle`, `fallbackSrc`,
  `href`/`as`, `min`/`max`, `slider`.
- **Efectos colaterales conocidos**: el presupuesto de aproximaciones
  sube 41→82 (fichas ADR-0146 por nivel windows divergente) y el set
  VERIFIED de ADR-0196 se reduce al espinazo medido — ambos son la
  deuda declarada del host M1, solo puede bajar cableando el aplicador.
- **Operación headless**: WinUI exige sesión interactiva (Application::Start
  falla en sesión 0/SYSTEM con STATUS_STOWED_EXCEPTION); las pruebas
  corren en sesión 1 via scheduled task `/it` + input por
  `keyboardputscancode` de VirtualBox o SendInput local.
