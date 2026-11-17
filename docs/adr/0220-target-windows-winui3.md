# ADR-0220 — Target Windows con host nativo WinUI 3

Fecha: 2026-11-16 · Estado: propuesto (implementación en curso)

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
