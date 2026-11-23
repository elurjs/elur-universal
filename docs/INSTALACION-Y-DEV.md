# Instalación y desarrollo — app consumidora

Cómo se instala `@elurjs/universal`, qué exige cada plataforma y qué
hacen exactamente `elur dev` / `elur build` sobre un proyecto creado
con `elur create`. Todo lo verificado contra `cli/elur.mjs`,
`cli/dev.mjs`, `cli/create-app.mjs`, `cli/doctor.mjs`,
`cli/package-linux.mjs` y los `targets/`.

## 1. Instalación

El paquete publica un único binario `elur` (`bin: cli/elur.mjs`,
shebang `#!/usr/bin/env bun`) — aterriza en `node_modules/.bin` y lo
invocan los scripts del proyecto o `bunx`.

```bash
# Scaffold desde npm (no hace falta tener el repo del framework):
bunx @elurjs/universal create mi-app --name "Mi App" --id com.acme.miapp --scheme miapp
cd mi-app && bun install
# En un proyecto ya creado, el paquete entra como dependencia normal:
bun add @elurjs/universal
```

`elur create <dir> [--name N] [--id com.x.app] [--scheme s]
[--template default|sdui] [--local]` (ADR-0103) materializa:

- `package.json` — dep `@elurjs/universal` (semver publicado; `--local`
  enlaza el checkout del framework) + scripts `doctor`, `dev`,
  `dev:android`, `dev:linux`, `dev:windows`, `build:web`,
  `build:android`, `build:linux`, `build:windows`, `gen:routes`.
- `elur.app.json` — identidad T-2: `name`, `applicationId`, `bundleId`,
  `scheme`, `engine` (`hermes` por defecto), `versionName`/`versionCode`.
- `src/entry.ts` — composition root único (`mountApp`, ADR-0101) y
  `src/app.ts` — pantalla raíz con el tag `` ui` ``.
- `targets/android/` — copia propia del proyecto Gradle (applicationId,
  scheme y marcadores `BEGIN/END ELUR MODULE *` sustituidos; sin outputs
  ni `local.properties`, que se genera si hay SDK detectable).
- `AGENTS.md` — contexto para agentes: prerequisitos por plataforma,
  qué hace cada script dev/build y reglas del proyecto. En `sdui`
  además: contrato MCP completo y tabla de configs por cliente
  (`.mcp.json`, `.agents/mcp_config.json`, `.cursor/mcp.json`,
  `opencode.json` + rutas globales). La documentación de referencia no
  se copia: se lee del paquete instalado
  (`node_modules/@elurjs/universal/docs/` — esta misma doc,
  `RESPONSIVE.md`, `SDUI-ARQUITECTURA.md`).
- `--template sdui` añade llaves Ed25519, `docs/home.envelope.json`
  firmado, `.mcp.json`/`.agents/mcp_config.json`/`.cursor/mcp.json`/
  `opencode.json` apuntando
  al MCP del paquete, `docs/skills/elur-sdui-mcp/` y el cliente live
  (ADR-0218).

`elur doctor` verifica el entorno tras instalar (exit ≠ 0 si falta algo
requerido): bun, JDK, `ANDROID_HOME`/SDK (+`ndk/`, `cmake/` del SDK,
`adb`), `hermesc`, alineación 16 KB de los `.so` y credenciales de
firma release (`targets/android/keystore/release.properties` o env
`ELUR_STORE_FILE`/`ELUR_STORE_PASSWORD`/`ELUR_KEY_ALIAS`/`ELUR_KEY_PASSWORD`).

## 2. Prerequisitos por plataforma

| Plataforma | Requerido | Opcional / notas |
|---|---|---|
| web | bun + navegador | node solo para vitest/playwright |
| android | JDK 17+, Android SDK (`ANDROID_HOME`/`ANDROID_SDK_ROOT` o `local.properties sdk.dir`), `cmake` del SDK (externalNativeBuild), Gradle via wrapper (nada que instalar), device/emulador + `adb` para el loop dev | NDK (C++/CESM), `hermesc` (npm `hermes-compiler`, HBC 99), credenciales release |
| linux | `libgtk-4-dev`, `libsoup-3.0` dev, `fontconfig`, `cmake`, `pkg-config`, compilador C++20, X11/Wayland | `libcrypto` (módulo `crypto` Ed25519; sin él negocia `unavailable`), `libskia.a` en `targets/linux/skia-libs` (renderer opt-in), `freetype2`/`epoxy` con Skia |
| windows | Windows 10 1809+/11 x64, VS Build Tools 2022 (workloads `VCTools` + `MSBuildTools`, componente `Windows11SDK.22621`), WindowsAppSDK 1.6+ + CppWinRT 2.0+ (NuGet vía `msbuild /restore` de `packages.config`), runtime WindowsAppSDK (host framework-dependent), clone `quickjs-ng` compilado con `cmake -B build -DQJS_ENABLE_LIBC=ON` | `msbuild /p:ElurQjsDir=<ruta>` (default `C:\elur\src\quickjs-ng` — de allí salen includes y `build\Release\{qjs,qjs-libc}.lib`) |

Linux: QuickJS-ng se toma del clone `../../../quickjs-ng` (pin BC 28,
ADR-0156); `-DELUR_QJS_DIR=` apunta a otro clone o cae a FetchContent
del tarball pineado. `elur doctor` solo comprueba web/android — los
checks de linux/windows no existen aún en `cli/doctor.mjs`.

## 3. Desarrollo diario — `elur dev`

`elur dev --target <p>` (cli/dev.mjs): build inicial + `fs.watch` por
directorio sobre `src/` del framework, `packages/`, el dir del entry y
`src/` del proyecto (debounce 400 ms, re-escaneo para dirs nuevos).
Antes de cada rebuild regenera `routes.gen.ts` si el entry tiene
`app/` con algún `page.ts` (ADR-0213). Flags comunes: `--json` (logs
NDJSON, ADR-0106), `--dev-fast` (omite ES5/HBC/QJSC y los bundles de
verificación on-device; el host cae a source JS — incompatible con
`--release`/`--require-hbc`/`--require-qjsc`, ADR-0213), `--no-serve`
(sin relanzado de host/servidor), `--full` (fuerza rebuild del host).

Scripts del scaffold (`create-app.mjs`):

- `bun run dev` → `elur dev --target web --app src/entry.ts --dev-fast`:
  rebuja `targets/web/dist/` y levanta servidor estático en
  `http://localhost:3419` con SSE de auto-reload (ADR-0214) — cada
  rebuild empuja `reload` a los navegadores conectados. `--ssr` cambia
  al servidor SSR real en `:3418` (rebuild server+client y restart del
  proceso bun). Si el puerto está ocupado el dev busca el siguiente
  libre (`3419→3420…`, hasta +20) — `--strict-port` lo fija y falla.
  Igual en el gateway SDUI (`8471→8472…`).
- `bun run dev:android` → `elur dev --target android --app src/entry.ts`
  (sin `--dev-fast`: cada ciclo genera además HBC/QJSC y los bundles de
  verificación). Path caliente: `elur build --target android` →
  `adb push generated/elurApp.js /data/local/tmp/elurApp.dev.js` →
  `am start -n <applicationId>.dev/com.elur.universal.MainActivity
  -e appAsset elurApp.dev.js -e devSeq <ms>` — sin Gradle ni reinstall:
  el host lee el asset de `/data/local/tmp` primero y `devSeq` dispara
  hot reload con el snapshot nav+app preservado (ADR-0111). Exige el
  APK `.dev` instalado una vez (`bun run build:android` +
  `adb install`, o `elur dev --target android --full` que compila el
  APK, instala y lanza); sin device online el bundle queda generado y
  no hay push.
- `bun run dev:linux` → `elur dev --target linux --app src/entry.ts
  --dev-fast`: emite solo `generated/elurApp.js` (dev-fast borra el
  `.qjsc` stale) y relanza `targets/linux/build/elur-linux --dir
  generated --app elurApp.js` — con display (DISPLAY/WAYLAND_DISPLAY) y
  binario presente. El binario se busca en
  `<proyecto>/targets/linux/build/elur-linux` y luego en el paquete
  instalado; el scaffold **no** copia `targets/linux` — el host se
  compila aparte (§4). Sin binario/display el bundle queda en
  `generated/` sin lanzar. `--full` además corre `cmake --build
  targets/linux/build -j4`. Sin dev-fast el host carga
  `elurApp.es5.qjsc` (bytecode) si existe.
- `bun run dev:windows` → `elur dev --target windows` (ADR-0220): en
  Windows el loop es **nativo local** — relanza `elur-windows.exe`
  (`node_modules/@elurjs/universal/targets/windows/x64/{Release,Debug}/`)
  igual que el loop GTK en Linux. Toolchain: VS Build Tools 2022
  (VCTools + MSBuild + Windows 11 SDK) + clone de `quickjs-ng` (el host
  enlaza `qjs.lib`/`qjs-libc.lib` — `cmake -B build -DQJS_ENABLE_LIBC=ON`
  dentro del clone); `msbuild node_modules/@elurjs/universal/targets/
  windows/elur-windows.vcxproj /restore /p:ElurQjsDir=<clone>` compila
  el exe y resuelve los NuGet (WindowsAppSDK 1.6+, CppWinRT 2.0+). Desde
  Linux/macOS el host corre remoto: `ELUR_WIN_SSH=user@host[:port]`
  habilita `scp` de `elurSignals.js`+bundle a `ELUR_WIN_DIR` (default
  `C:/elur/generated`) + `schtasks /run /tn ELUR_WIN_TASK` (default
  `elur-app-dev`; la tarea debe existir y lanzar `elur-windows.exe`).

## 4. Build y distribución

`elur build --target <p> [--app src/entry.ts]` (cli/elur.mjs; sin
`--app` cae a `src/entry.ts` si existe):

- **web** → `targets/web/dist/` (`app.js` IIFE + `index.html`; plugin
  `X.web.ts` + `__ELUR_PLATFORM__="web"`, ADR-0101). `--ssr` →
  `dist/ssr/` autocontenido (`server.js` Bun, ADR-0142); `--ssg` →
  sitio estático con `generateStaticParams` (ADR-0137).
- **android** → integración de host (`gen-host-integration`: merge de
  permisos, `ElurModuleRegistrar.kt`, keep-rules, fuentes), bundles
  `elurSignals.js`/`elurApp.js` (+`elurEncParity`/`elurStress` salvo
  dev-fast), ES5→`.hbc` (HBC 99) y `.qjsc` (BC 28) staging atómico en
  `targets/android/app/src/main/assets/` + manifiesto sha256.
  `--apk`→`assembleDebug`, `--aab`→`bundle*`; `--release` exige
  `--engine hermes|quickjs` e implica `--require-*` del engine;
  `--splits` (APK por ABI + universal), `--minify` (R8 +
  shrinkResources). Sin credenciales release firma debug.
- **linux** → `generated/elurApp.js` + `elurApp.es5.qjsc` +
  `targets/linux/generated/` (registrar/sources de módulos) **+ el
  binario del host**: en Linux `build:linux` corre `cmake -B
  node_modules/@elurjs/universal/targets/linux/build -S …/targets/linux`
  `+` `cmake --build … -j4` → `node_modules/@elurjs/universal/targets/
  linux/build/elur-linux`.
  Distribución (ADR-0186): `bun cli/package-linux.mjs --format
  appimage|deb|rpm|flatpak|all --app <bundle.js> --name n --title T
  --version X.Y.Z` → AppDir autocontenido (pila GTK4 por `ldd`, loaders
  gdk-pixbuf, módulos GIO, fuentes, `.desktop`) → `dist/`: AppImage
  (o tarball+install.sh sin appimagetool), `.deb` real por `dpkg-deb`,
  receta `.spec`+staging para `rpmbuild`, manifest Flatpak+metainfo.
- **windows** → `generated/elurApp.{js,es5.qjsc}`; el host:
  `msbuild elur-windows.vcxproj /p:Configuration=Release
  /p:Platform=x64 /restore` → `x64/Release/elur-windows.exe`
  unpackaged framework-dependent (`WindowsPackageType=None`,
  `WindowsAppSDKSelfContained=false` — exige el runtime WASDK
  instalado). `Package.appxmanifest` está presente pero el pipeline
  MSIX (firma + dev-register) queda declarado pendiente
  (ADR-0180/0220, PENDIENTES T-10).
- **ios** → solo el bundle `generated/elurApp.*` (host futuro,
  ADR-0010).

## 5. Referencia

- Toolchain completo: `cli/commands.mjs` (catálogo ADR-0178) +
  `AGENTS.md` §Comandos.
- Loop dev y hot reload: ADR-0111 (devSeq/snapshot), ADR-0213
  (dev-fast + auto gen-routes), ADR-0214 (SSE reload web).
- Packaging Linux: `targets/linux/README.md` + ADR-0177/0186.
- Host Windows: `targets/windows/README.md` + ADR-0220.
