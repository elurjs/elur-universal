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
- **Sesión de medición sistemática (2026-11-19, Win10 22H2 +
  Win11, harness UIA `measure*.ps1` + probes a11y/tinput)**: con
  el host ya funcional se ejercitaron en vivo las props/eventos
  cableados-sin-medición. Pasan a `exact`: `disabled`
  (IsEnabled=false en UIA), `maxlength` ('abcdef'→'abcd',
  ValuePattern), `select` (payload {start:0,end:1} real),
  `submit` (Enter → 'evt: submit'), `valueMin/Max/Now` en slider
  (RangeValuePattern min=0/max=10/cur=4 — en no-slider no hay
  attached-prop UIA, queda approx honesto). Cableado nuevo:
  `as`→HeadingLevel h1..h6, `autocomplete`→InputScope,
  `valueMin/Max/Now`→intrínsecos del Slider, `enterkey`≈linux
  (Enter físico dispara submit). Gaps confirmados sin
  equivalente UIA genérico (`no` honesto con warnOnce):
  `selected`/`expanded` (SelectionItem/ExpandCollapsePattern
  exigen provider custom), `valueText` (sin attached-prop),
  `actions` (mismo provider custom). `accessible=false`
  medido: el filtro ControlView de WinUI no retira el nodo —
  wiring sin efecto (gap de plataforma).
- **`text-input` FUNCIONA — resuelto 2026-11-18/19** (verificado
  en vivo en Win10 22H2 `19045.2965` y Win11, VirtualBox): el
  crash `0x80004005` de la familia de edición **no era un defecto
  del OS ni de proxies COM** — era el requisito `IXamlMetadataProvider`
  que toda app WinUI 3 code-only debe implementar en el
  `Application` (el compilador XAML del template VS lo genera
  automático; en apps sin XAML hay que declararlo a mano).
  Combinación que cura — las tres piezas son necesarias:
  1. `class ElurApp : public ApplicationT<ElurApp,
     Markup::IXamlMetadataProvider>` — la interfaz como parámetro
     de template, con `GetXamlType`/`GetXmlnsDefinitions`
     reenviados a un `XamlControlsXamlMetaDataProvider` perezoso
     (construirlo en el ctor cae en el mismo host-no-listo que el
     merge de recursos).
  2. `XamlControlsXamlMetaDataProvider::Initialize()` +
     `MergedDictionaries().Append(XamlControlsResources())` en
     **`OnLaunched`, no en el ctor** — en el ctor el host Xaml aún
     no está listo y el merge lanza `0x8000ffff` (documentado en
     microsoft-ui-xaml#7606); en `OnLaunched` mergea limpio
     (`resources merged` en el log).
  3. Deploy: `WindowsAppSdkUndockedRegFreeWinRTInitialize=false` —
     el auto-init de regfree-WinRT crashea en `combase` bajo
     identidad de paquete antes de `wWinMain`. Unpackaged corre
     con `MddBootstrapInitialize2` explícito (framework en el
     grafo, `bootstrap hr=0`); packaged declara
     `PackageDependency` a `Microsoft.WindowsAppRuntime.2`.
  Medido (ambos con bundle `entry-tinput.ts`):
  - **Win10 22H2 unpackaged**: `TextBox` en el árbol UIA
    (`ControlType.Edit`, rect real 358x704), tecleo real vía
    SendKeys escribe, `evt: focus` y `value: abc` llegan al JS.
  - **Win11 empaquetado** (`Add-AppxPackage -Register`,
    `shell:AppsFolder`): `bootstrap skip (package identity)`,
    `resources merged`, `hostInit ok`, `Edit` con placeholder
    'escribe aqui', `value: win11` tras SendKeys.
  - Sin el provider el `<text-input>` pelado crasheaba
    `0x80004005` idéntico en ambos OS — el veredicto anterior
    ("defecto sistémico WASDK", #7321) queda corregido: los
    proxies TSF sí resuelven una vez el metadata provider está
    declarado.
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

## AutomationPeer por nodo (2026-11-19)

`selected`, `expanded`, `valueText` y las acciones derivadas no tienen
attached-prop UIA — se resolvieron con un peer propio:

- **`elur_uia_host.h`**: `ElurPeer : FrameworkElementAutomationPeerT<
  ElurPeer, ISelectionItemProvider, IExpandCollapseProvider,
  IValueProvider>` + `ElurHost : ContentControlT<ElurHost>` (wrapper
  transparente con `OnCreateAutomationPeer` override — los controles
  concretos son sealed y no admiten peer propio sin envolver).
- **Modelo**: todo nodo lleva un `ElurHost` como `el` externo y el
  control real (o el `Border` de chrome) dentro como `Content`. El
  estado a11y vive en `ElurA11y` compartido (applicator lo muta; el
  peer lo lee sin rehacer el árbol UIA). `invoke` despacha al evento
  `action` — mismo contrato que `onA11yAction` en GTK (ADR-0190).
- **`GetPatternCore`** solo expone el patrón si el nodo declaró la
  prop (`hasSel`/`hasExp`/`hasVal`), igual que android/linux.
- **`accessible=false`**: `AccessibilityView::Raw` en el host **más**
  `GetChildrenCore → vacío` — los descendientes conservan su propia
  vista y sin poda seguían en ControlView (medido antes del fix).
- **Pitfall C++/WinRT**: `commdlg.h`/`winuser.h` definen
  `FindText→FindTextW` y `GetClassName→GetClassNameW` tras
  `windows.h`; los headers UIA generados deben procesarse con las
  macros OFF en todos los TUs o la ortografía decl/uso diverge
  (C2039). `elur_host_win.h` normaliza: `#include <windows.h>` →
  `#undef` → forzar la cadena `Automation.Provider.h`/`Peers.h`
  antes que cualquier otro include. Y `get_self` no aplica a
  objetos composable (el `IContentControl` proyectado apunta al
  inner) — el impl queda retenido como `com_ptr` al crearlo.
- **Verificación en vivo (Win10 22H2, UIA managed)**:
  `IsSelected=True`, `ExpandCollapseState=Collapsed` + `Expand()`
  invocado → `emit action` en el run-log (evento `action` al JS),
  `Value='cuarenta y dos por ciento'` `IsReadOnly=True`,
  `accessible=false` → nodo+subárbol fuera de ControlView.
  Regresión de input: `SetFocus`+`SendKeys` sobre el TextBox dentro
  del host sigue truncando a `maxlength` (`'abcd'`).
- **`actions` con nombre sigue `no`**: UIA no tiene patrón de
  acciones arbitrarias — solo entran las derivadas de `expanded`
  (expand/collapse vía ExpandCollapsePattern → `action`).

### Gestos (sesión UIA gestual 2026-11-19, Win11)

Medido en vivo por `mouse_event` + árbol UIA + run-log instrumentado:

- **`longPress`**: `Holding` cubre touch/pen pero **no dispara con
  ratón** en WinUI3 — lleva `DispatcherTimer` 500ms armado desde
  `PointerPressed` via `AddHandler(handledEventsToo)` (Button marca
  el evento handled — `+=` nunca lo vería). Cancela a >8px, release,
  exit o capture-loss. `lpFired` suprime el `press` del release
  (`consumeGesture` — paridad GTK `suppressPress`).
- **El gesture recognizer lo posee el elemento más profundo** bajo el
  puntero con `ManipulationMode ≠ None`: `Started`/`Completed`
  burbujean al wrapper pero `Delta` **no**, y con `System` (default)
  los completados traen `Cumulative=0`. Pan/pinch escuchan
  `gestureEl()` (button>input>swEl>slider>image>el) con modos
  `TranslateX|TranslateY|Scale` en OR — `System` no se puede
  combinar con ningún flag (0x80070057, mataba el mount).
- **`pan`**: delta cumulativo >8px → `start`, siguientes `move`,
  completed → `end`; `panMoved` suprime el press del release.
- **`pinch`**: gateado a ≥2 contactos activos (PointerPressed/Released
  via AddHandler — un drag de un puntero no es pinch).
- **Limitación de medición**: el input inyectado (`mouse_event`,
  `InjectTouchInput`) no produce `ManipulationDelta` — la
  manipulación reclama el contacto y entrega solo
  Started/Completed; los PointerMoved enrutados durante un drag
  capturado llegan con PointerPoint cacheado (o no llegan). `pan`/
  `pinch` quedan `approx` pendientes de hardware táctil/ratón real;
  el wiring sigue la semántica de plataforma documentada.

### Props (sesión UIA `examples/uiprops` 2026-11-19, Win11)

Medido en vivo por UIA (BoundingRectangle, ValuePattern,
RangeValuePattern, FocusedElement), clicks físicos por
`SetCursorPos`+`mouse_event` y SendKeys, contra el run-log `dlog`:

- **`dir` (bug real — doble volteo)**: `dir="rtl"` aplicaba
  `YGDirectionRTL` en Yoga **y** `FlowDirection=RightToLeft` en el
  contenedor. Yoga ya invierte los rects (`x=317`/`x=255` en un row
  de 366); al posicionar por `Canvas.Left` absoluto, FlowDirection
  re-interpreta la coordenada desde el borde derecho y cancela el
  RTL — los hijos quedaban LTR. Fix: `FlowDirection` solo en hojas
  (`!n.inner`) — bidi del texto y alineación start; los contenedores
  reciben solo la dirección de Yoga. Verificado: primero.x=415 >
  segundo.x=353 → RTL-OK.
- **`shortcut` (bug real — API UWP)**: `modDown` leía
  `CoreWindow::GetForCurrentThread`, que devuelve `nullptr` en
  WinUI 3 desktop (solo existe en UWP) → modificadores siempre
  false → `comboOf(S)` producía `"s"`, nunca `"ctrl+s"`. Fix:
  `InputKeyboardSource::GetKeyStateForCurrentThread`. Verificado:
  SendKeys `^s` → `combo='ctrl+s'` → `emit shortcut`. Nota: el
  `^s` enruta solo con un control XAML bajo el foco — dependía del
  fix de `focused`.
- **`focused` (bug real — timing)**: `Focus(Programmatic)` durante
  `update-props` devuelve false si el elemento aún no está en el
  árbol/cargado (el op puede preceder al insert+Loaded). Fix:
  fallback `DispatcherQueue.TryEnqueue(Low)` tras el intento
  inmediato. Verificado: deferred `ok=1` y click físico mueve el
  foco al Edit (`FOCUS 'escribe' Edit`).
- **`src` data-URI (bug real — UriSource + deadlock)**: `data:`
  URIs no cargan por `BitmapImage.UriSource` en WinUI 3 (→
  `ImageFailed` → `error` — ese path ya medido). Fix: decodifica
  base64 → `InMemoryRandomAccessStream` → `SetSourceAsync` **sin
  `.get()`** — bloquear el hilo UI en un await que necesita el
  dispatcher congela la app entera (UIA solo ve el Pane raíz).
  Verificado: `emit load` para un PNG 1px.
- **`scrollTop`**: `ChangeView(nullptr, 120, …)` tras press →
  scrollbar vertical `RangeValuePattern v=120` (max=696).
- **`scrollLeft`**: `scroll-view horizontal` + `ChangeView(150,…)`
  tras press → scrollbar horizontal `v=150` (max=352).
- **`readOnly`**: `IsReadOnly` → `ValuePattern.IsReadOnly=True`
  con `Value='solo lectura'` en el Edit interno.

Las siete quedan `exact` en la matriz con fecha/entorno.
