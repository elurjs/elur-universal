# Elur host para Windows — WinUI 3 + QuickJS-ng

Estado: **en implementación** (ADR-0220). Compila en Windows 10 1809+ /
Windows 11 x64 con el toolchain de abajo. `elur dev --target windows`
replica el loop de Linux: rebuild del bundle → relaunch de
`elur-windows.exe --dir generated --app elurApp.js`.

## Toolchain (una vez)

```powershell
# VS Build Tools 2022: C++ + MSBuild + Windows 11 SDK
vs_buildtools.exe --quiet --wait --norestart --installPath C:\BuildTools `
  --add Microsoft.VisualStudio.Workload.VCTools `
  --add Microsoft.VisualStudio.Workload.MSBuildTools `
  --add Microsoft.VisualStudio.Component.Windows11SDK.22621 `
  --includeRecommended
```

NuGet (`packages.config` lo resuelve `msbuild /restore`):
`Microsoft.WindowsAppSDK` 1.6+, `Microsoft.Windows.CppWinRT` 2.0+.

## Build

```powershell
msbuild elur-windows.vcxproj /p:Configuration=Release /p:Platform=x64 /restore
# → x64/Release/elur-windows.exe (+ DLLs WinAppSDK self-contained)
```

QuickJS-ng se compila como `quickjs.lib` por CMake (`cmake -B build
-DQJS_ENABLE_LIBC=ON` desde el clone `quickjs-ng/` del monorepo) y se
enlaza aquí — misma engine que Linux.

## Arquitectura (igual que targets/linux)

- `src/main.cpp` — `Microsoft.UI.Xaml.Application`+`Window`, parseo de
  args (`--dir/--app/--title/--width/--height/--trace`), embed QuickJS,
  expone el host object `ElurBridge` (mismo ABI que `src/backends/native`).
- `src/elur_win_applicator.cpp` — DisplayOps → `Microsoft.UI.Xaml.Controls`.
  Layout: **Taffy 0.14** (`elur_layout_taffy.lib`, Flexbox L1 + CSS Grid)
  detrás de la C-ABI común `native/layout/elur_layout.h` (ADR-0239).
- `src/elur_http_module_win.cpp` — WinHTTP (`ElurHttpModule`, 4 MiB, 10 s,
  `allowHosts`/`allowPrivate` — misma semántica que Android/Linux).
- `src/elur_crypto_module_win.cpp` — Ed25519 verify vía BCrypt (CNG).
- Unpackaged self-contained: `WindowsPackageType=None` +
  `WindowsAppSDKSelfContained` → output xcopy-deployable, sin MSIX.
