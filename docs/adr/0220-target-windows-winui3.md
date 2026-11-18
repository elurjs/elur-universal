# ADR-0220 — Target Windows con host nativo WinUI 3

Fecha: 2026-11-16 · Estado: aceptado (columna windows medida 2026-11-17/18)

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

## Medición en vivo (2026-11-17/18 — VirtualBox Win11 Insider, WinAppSDK 1.6)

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
- **Verificado exact (2026-11-18, segunda medición)**: `variant`
  (ToggleSwitch/CheckBox/RadioButton nativos reales vía swapVariant),
  `columns` (grid columns=3 renderizado), `inverted` (chat msg 9→1),
  `horizontal` (list horizontal paginada), `maxLines` (truncación a 1
  línea), `textOverflow` (CharacterEllipsis visible), `fallbackSrc` +
  `error` (ImageFailed → `{message, fallback:true}` emitido y fallback
  pintado).
- **Verificado exact (2026-11-17, tercera medición)**: `spans`
  (TextBlock.Inlines con Run/Span/Hyperlink nativos — negrita+color
  renderizados, Hyperlink focusable por Tab y Enter → Click →
  `__elur_span_href` → linkNavigator → `openUrl` → Edge en la URL;
  backgroundColor sin equivalente en Span). El camino `href` externo
  (ShellExecuteW) queda verificado por el mismo flujo; `as` queda sin
  efecto (ProtectedCursor no existe en el WASDK en uso).
- **approx (cableado, sin medir)**: `min`/`max`/`value` (Slider),
  `src` (BitmapImage+Uri; path de error verificado, carga OK no),
  `load` (ImageOpened), `submit` (Enter→submit), `scrollTop`/
  `scrollLeft` (ScrollViewer.ChangeView), `paging` (páginas renderizan,
  snap sin verificar), `refresh`/`refreshing` (RefreshContainer monta;
  pull requiere gesto táctil), `disabled` (IsEnabled/IsHitTestVisible),
  a11y básica (`label`/`hint`/`live`/`required`/`accessible` →
  AutomationProperties.*), `focused` (Focus Programmatic)/`focusable`
  (IsTabStop), `selectable` (IsTextSelectionEnabled),
  focus/hover/pointer/contextMenu/longPress/pan/key/select events,
  `dir`, `ref` (rect Yoga relativo al padre — walk-up a ventana
  pendiente M1), `safeArea`/`keyboardAvoiding`/`layoutParams`
  (recibidas, sin insets/delegados), `role`
  (AutomationProperties.LocalizedControlType).
- **Controles templated bloqueados por defecto del OS (2026-11-18)**:
  la familia `text-input` completa (`placeholder`/`value`/`readOnly`/
  `editable`/`maxlength`/`multiline`/`rows`/`spellcheck`/`keyboard`/
  `selection`, eventos `input`/`select`/`composition`) está cableada
  en el aplicador pero NO verificable en la VM. El defecto no es
  solo `TextBox`: el dump de ops muestra fail-fast dentro de
  `muxc::ToggleSwitch()` ctor en `create-node` — todo control con
  template rico (TextBox, ToggleSwitch, Slider) muere en la build
  Canary 26H2 26300.9457 con `0x80073b01` (stowed `0xc000027b`
  unpackaged). Descartado como solución:
  - **Empaquetado MSIX**: la app dev-registered activa con identidad
    (`Elur.Universal_5ya0txd03r6t4!App`, WER `praid:App`), crea la
    ventana y evalúa el bundle — pero crashea en el mismo ctor. El
    defecto está en la interacción WASDK↔OS, no en la identidad.
    Pipeline MSIX queda verificado para distribución (manifest,
    runFullTrust, `Invoke-CommandInDesktopPackage`, protocolo
    `elur://` declarado).
  - **WASDK 2.7.0**: el host migró 1.6→2.7 (paquetes Foundation/
    WinUI/Runtime/Base/InteractiveExperiences; compiló sin cambios
    de código) — el ctor sigue haciendo fail-fast. No es un bug
    del framework 1.6.
  Coincide con microsoft/WindowsAppSDK issue #7321. El código se
  mantiene y queda `approx` pendiente de verificación en un OS
  retail (Win11 24H2 en preparación).
- **no**: `sticky`, canvas (`draw`), `url` (sin WebView),
  `platform-view`, `shell` material (sin swipe-back), a11y de
  formulario/rango (`selected`/`expanded`/`invalid`/`valueMin`/
  `valueMax`/`valueNow`/`valueText`/`actions`), `action`/`pinch`/
  `shortcut`, `autoCapitalize`, `enterkey`,
  `animate*`/`stateStyle`, `autocomplete`.
- **Efectos colaterales conocidos**: el presupuesto de aproximaciones
  sube (fichas ADR-0146 por nivel windows divergente) y el set
  VERIFIED de ADR-0196 se reduce al espinazo medido — ambos son la
  deuda declarada del host M1, solo puede bajar cableando el aplicador.
- **Operación headless**: WinUI exige sesión interactiva (Application::Start
  falla en sesión 0/SYSTEM con STATUS_STOWED_EXCEPTION); las pruebas
  corren en sesión 1 via scheduled task `/it`, `--shot` desde consola
  interactiva, o input por `keyboardputscancode` de VirtualBox.
  Scheduled tasks `InteractiveToken` en una sesión sin token renovable
  quedan "En cola" — lanzar por Win+R/launcher directo en ese caso.
- **Entorno**: la VM corre una build Windows Insider Canary que
  intentó un upgrade in-place que borró el workspace una vez
  (instalación limpia): mantener snapshot del toolchain, deshabilitar
  Windows Update/wisvc y NO restaurar snapshots tomados con servicing
  pendiente. El servicing Insider además borró sshd/usuarios/firewall
  dos veces; la verificación de controles templated queda delegada a
  una VM Windows 11 retail (24H2) — la Canary se mantiene para
  desarrollo rápido pero no es referencia de verdad para lo que
  crashea a nivel OS.
- **Dependencias**: Windows App SDK **2.7.0** (desde 1.6.250402001 —
  la línea 1.x quedó atrás de la build 26H2; layout de paquetes
  componentizado Foundation/WinUI/Runtime/Base/
  InteractiveExperiences, excluido el winmd OAuth sin referencias
  resolubles). CppWinRT 2.0.250303.1, WebView2 1.0.4314.35.
