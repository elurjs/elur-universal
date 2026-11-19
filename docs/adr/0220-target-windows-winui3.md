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

## Medición en vivo (2026-11-17/18 — VirtualBox Win11 26H2 retail 26300.9457 + Win10 Pro 22H2 retail 19045.2965, WinAppSDK 2.7)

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
  `focused` (Focus Programmatic)/`focusable`
  (IsTabStop), `selectable` (IsTextSelectionEnabled),
  focus/hover/pointer/contextMenu/longPress/pan/key/select events,
  `dir`, `ref` (rect Yoga relativo al padre — walk-up a ventana
  pendiente M1), `safeArea`/`keyboardAvoiding`/`layoutParams`
  (recibidas, sin insets/delegados),
  `shortcut` (registro combo canónico + PreviewKeyDown del root con
  guarda de edición — mismo modelo que GTK),
  `sticky` (Translation por ViewChanged + clamp al padre — mismo
  modelo que ElurScrollView), `live`/`invalid`/`accessible`
  (AutomationProperties.* — las propiedades no son legibles por el
  UIA gestionado de Win10; ocultamiento por AccessibilityView no
  observado).
- **Verificado exact (2026-11-18, UIA en Win10 22H2 — el subárbol
  Xaml SÍ se expone en 22H2, a diferencia de 26H2)**: la op
  `update-semantics` (ADR-0108) no estaba implementada en el host —
  las props a11y se descartaban silenciosas; tras implementarla
  (decode de `semantics` → `updateProp` por clave) el probe
  `entry-a11y.ts` mide en el árbol UIA real: `label`→Name
  (slider/button con nombre; un `text` con label se promueve a
  ControlType.Group), `hint`→HelpText, `role`→LocalizedControlType
  (`'rolpersonalizado'` leído de vuelta), `required`→
  IsRequiredForForm=true.
- **`text-input` bloqueado por defecto del OS — medido en retail
  limpio (2026-11-18)**: en Windows 11 Pro **26H2 retail**
  (`10.0.26300.9457`, `BuildLabEx=26100.1.amd64fre.ge_release` —
  instalación limpia desde ISO oficial es-MX, VirtualBox) el
  resultado difiere por control:
  - **OK (verificado en vivo)**: `ToggleSwitch`, `CheckBox`,
    `RadioButton`, `Slider`, `Button`, `TextBlock` con spans/href,
    `ScrollViewer`, `Image` con fallback — renderizan y responden
    (Space alterna el switch, flechas mueven el slider, eventos
    key/focus/blur fluyen al JS).
  - **TextBox E_FAIL**: `muxc::TextBox()` se construye sin error y
    entra al árbol visual, pero el siguiente pase de render de Xaml
    muere con `unhandled hr=0x80004005` (stowed) y el proceso sale.
    Reproducido con `<text-input>` pelado (sin props ni eventos);
    el control negativo (misma pantalla sin el input) renderiza
    estable — el resto de la familia (`placeholder`/`value`/eventos
    `input`/`select`/`composition`) queda cableada pero no
    verificable en esta build.
  - **Familia de edición completa**: `PasswordBox` y `RichEditBox`
    (probe `ELUR_EDITPROBE`, retirado tras el bisecto) mueren
    idéntico — `combase.dll 0xc0000005` unpackaged, `0x80004005`
    stowed en el pase de render. El defecto no es del TextBox
    sino del stack de edición TSF del OS.
  Descartado como solución (medido en la misma VM limpia):
  - **Empaquetado MSIX**: probado en las tres variantes —
    (a) self-contained signed → `KERNELBASE 0x80000003` (el
    bootstrap embebido choca con la activación por identidad),
    (b) framework-dependent signed (Bootstrap.dll app-local) →
    muere dentro de `Application::Start` antes de `OnLaunched`,
    (c) dev-registered staging → corre con identidad real (WER
    `MoAppCrash`, `Elur.Universal...!App`) y crashea igual con
    `0x80004005` tras montar. La identidad no aporta el proxy
    TSF que falta.
  - **`XamlControlsResources`** (el patrón code-only del template
    VS): añadido en el ctor de `ElurApp` — el propio
    `MergedDictionaries().Append()` lanza `hr=0x8000ffff`
    ("Error catastrófico") **en unpackaged y packaged por igual**.
    Tolerado con catch (los templates resuelven por la vía
    app-local sin él), pero no cura nada: TextBox sigue
    muriendo `0x80004005` con recursos mergeados o no.
  - **WASDK 2.7.0 self-contained**: Xaml 3.3.0.0 + WinUIEdit
    12.7.0.0 (x64) desplegados app-local — crash idéntico.
  Causa raíz compatible con microsoft/microsoft-ui-xaml#7321
  (`Failed to find proxy registration` de interfaces TSF —
  `0x80040155` — que desemboca en el `E_FAIL` visto): el stack
  de edición y el merge de recursos requieren un registro COM
  que ni apps unpackaged ni con identidad de paquete obtienen.
  Pipeline MSIX queda verificado para distribución: manifest
  completo, `runFullTrust`, protocolo `elur://`, firma self-signed,
  `Import-Certificate` a `TrustedPeople`, dev-mode y
  `Add-AppxPackage -Register` contra staging escribible.
- **Reproducido en Windows 10 — NO es regresión de 26H2**
  (2026-11-18, VM Win10 Pro 22H2 retail limpia `10.0.19045.2965`,
  VirtualBox, mismo exe self-contained x64 + CRT app-local):
  - `tinput` STAGE=1 (TextBox pelado): misma secuencia — init
    completo, mount OK, `unhandled hr=0x80004005` en el pase de
    render, proceso sale con `0xC0000005`. Firma idéntica a 26H2.
  - El merge `XamlControlsResources` también lanza `0x8000ffff`
    — el defecto de proxies COM es transversal, no de la build.
  - Control negativo: natprobe completo corre estable (misma
    superficie que en 26H2 — templated controls, spans, scroll,
    imagen+fallback, medición).
  - Requisito de despliegue medido: Win10/11 limpios exigen el
    CRT app-local (`msvcp140*.dll`, `vcruntime140*.dll` junto al
    exe) — el VCRedist no viene en la instalación base.
  Conclusión revisada: el defecto es **sistémico del deployment
  self-contained de WASDK**, no específico de 26H2 ni de
  empaquetado — cualquier app WinUI 3 code-only sin cert store
  choca con los proxies TSF/COM sin registrar. `text-input`
  queda `approx` cableado; candidatos restantes para revivirlo:
  app publicada por Store (firma real), WASDK framework-dependent
  con runtime instalado del canal oficial (la variante fd
  app-local murió en `Application::Start` antes de `OnLaunched`
  — distinto del crash de render, quizá despliegue incompleto).
- **La VM vieja estaba corrupta, no era defecto del OS**: la
  referencia anterior ("todos los templated hacen fail-fast en el
  ctor") era servicio dañado — en la instalación limpia de la
  misma build 26300.9457 solo TextBox falla; el resto de controles
  templated funciona. `0x80073b01`/stowed `0xc000027b` en el ctor
  de `ToggleSwitch()` era síntoma de la corrupción, no de 26H2.
- **no**: canvas (`draw`), `url` (sin WebView),
  `platform-view`, `shell` material (sin swipe-back), a11y de
  formulario/rango (`selected`/`expanded`/`valueMin`/`valueMax`/
  `valueNow`/`valueText`/`actions`), `action`/`pinch`,
  `autoCapitalize`, `enterkey`,
  `animate*`/`stateStyle`, `autocomplete`.
- **UIA diverge entre OS**: en 26H2 el árbol UIA (ControlView y
  RawView, lanzado con la misma IL que la app) expone solo
  `Window→Pane→Pane` — el subárbol Xaml no registra peers. En
  **22H2 sí se expone completo** (todos los ControlTypes +
  ScrollBar `Vertical` con automationId) y las props a11y aterrizan
  (ver arriba). Es un segundo defecto, específico de 26H2 y
  distinto del crash de edición: en 22H2 UIA funciona y TextBox
  crashea igual.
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
- **Entorno**: la verificación corre en VMs **retail limpias**
  (Win11 Pro 26H2 26300.9457 y Win10 Pro 22H2 19045.2965, ISOs
  oficiales es-MX, autologon + Guest Additions). Win10 pedía
  CRT app-local (sin VCRedist de base) — el despliegue copia
  `msvcp140*.dll`/`vcruntime140*.dll` junto al exe. La VM
  Canary anterior quedó
  descartada como referencia (servicing borró workspace, sshd y
  usuarios dos veces — el fail-fast masivo de templated era
  corrupción suya, no del OS). Lección operativa: desmontar la
  ISO de instalación tras el setup — un abort + boot desde CD
  dispara el autounattend y reinstala el disco encima.
- **OpenSSH en 26H2**: `Add-WindowsCapability` falla con
  `0x80070002` (el paquete OpenSSH.Server no está en el component
  store de esta build) y `winget` no resuelve el paquete — el
  canal remoto queda en Guest Additions `guestcontrol` + consola
  elevada en el escritorio hasta instalar Win32-OpenSSH desde el
  release de GitHub.
- **Dependencias**: Windows App SDK **2.7.0** (desde 1.6.250402001 —
  la línea 1.x quedó atrás de la build 26H2; layout de paquetes
  componentizado Foundation/WinUI/Runtime/Base/
  InteractiveExperiences, excluido el winmd OAuth sin referencias
  resolubles). CppWinRT 2.0.250303.1, WebView2 1.0.4314.35.
