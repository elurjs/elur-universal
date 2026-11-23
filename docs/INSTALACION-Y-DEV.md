# Instalación y desarrollo — app consumidora

Cómo se instala `@elurjs/universal`, cómo se agregan plataformas nativas
con `elur add` (estilo Capacitor, ADR-0223), qué exige cada plataforma y
qué hacen exactamente `elur dev` / `elur build` sobre un proyecto creado
con `elur create`. Todo verificado contra `cli/elur.mjs`, `cli/add-platform.mjs`,
`cli/lib-platforms.mjs`, `cli/dev.mjs`, `cli/create-app.mjs` y `cli/doctor.mjs`.

## 1. Instalación y arquitectura de paquetes (ADR-0223)

El ecosistema distribuye versiones sincronizadas (lockstep):

- **`@elurjs/universal`** — Core + Web + SDUI/A2UI + CLI ligero (`bin: elur`).
  No arrastra `hermes-compiler`, `@babel/*` ni plantillas nativas.
- **`@elurjs/windows`** (+ **`@elurjs/windows-x64`** automático en Windows x64) —
  host WinUI 3 precompilado (`elur-windows.exe` + `Bootstrap.dll`, ~2.1 MB) +
  fuentes MSBuild de respaldo.
- **`@elurjs/linux`** (+ **`@elurjs/linux-x64`** automático en Linux x64) —
  host GTK4 precompilado (`elur-linux`, ~3.3 MB) + fuentes CMake de respaldo.
- **`@elurjs/android`** — plantilla Gradle/Kotlin/JNI + `@babel/*` +
  `hermes-compiler` (HBC 99).

```bash
# 1. Crear proyecto limpio (solo Core + Web de entrada):
npx @elurjs/universal@latest create mi-app --name "Mi App" --id com.acme.miapp --scheme miapp
cd mi-app && npm install

# 2. Añadir únicamente las plataformas nativas necesarias:
npx elur add windows     # instala @elurjs/windows (+ prebuilt en win32-x64) y scripts *:windows
npx elur add linux       # instala @elurjs/linux   (+ prebuilt en linux-x64) y scripts *:linux
npx elur add android     # instala @elurjs/android, genera targets/android/ y scripts *:android
```

> El binario `elur` corre directamente sobre **Node.js 20+** (o Bun) sin
> requerir Bun instalado. Los scripts del proyecto (`dev`, `build:*`,
> `doctor`…) funcionan con cualquier package manager: `elur add` instala
> con el que detecte por lockfile (`package-lock.json`, `bun.lock`,
> `pnpm-lock.yaml`, `yarn.lock`).

`elur create <dir> [--name N] [--id com.x.app] [--scheme s]
[--template default|sdui] [--platforms android,linux,windows] [--local]`
materializa:

- `package.json` — dep `@elurjs/universal` + scripts base (`doctor`, `dev`,
  `build:web`, `gen:routes`, `sdui:catalog`). Los scripts nativos se
  agregan con `elur add <target>` (o pasando `--platforms`).
- `elur.app.json` — identidad T-2: `name`, `applicationId`, `bundleId`,
  `scheme`, `engine` (`hermes` por defecto), `versionName`/`versionCode`.
- `src/entry.ts` — composition root único (`mountApp`, ADR-0101) y
  `src/app.ts` — pantalla raíz con el tag `` ui` ``.
- `targets/android/` — **no** se crea en `elur create` salvo que pases
  `--platforms android`; la materializa `elur add android` (sustituyendo
  `applicationId`, `scheme` y marcadores `BEGIN/END ELUR MODULE *`).
- `AGENTS.md` — contexto para agentes con flujo `elur add`, scripts y
  reglas. En `sdui` además: contrato MCP completo y configs por cliente
  (`.mcp.json`, `.agents/mcp_config.json`, `.cursor/mcp.json`,
  `opencode.json`).
- `--template sdui` añade llaves Ed25519, `docs/home.envelope.json`
  firmado, configs MCP, `docs/skills/elur-sdui-mcp/` y el cliente live
  (ADR-0218).

`elur doctor` verifica únicamente las plataformas instaladas en el
proyecto (`--target web|android|linux|windows` fuerza una específica). En
Linux y Windows, si el binario prebuilt está presente, no exige tener
instalado CMake ni Visual Studio / MSBuild.

## 2. Prerequisitos por plataforma

| Plataforma | Con binario prebuilt (por defecto en x64) | Compilación desde fuente (`--compile-host` / Android) |
| --- | --- | --- |
| web | Node.js 20+ (o Bun) + navegador | — |
| windows (`elur add windows`) | Windows 10 1809+/11 x64 + Windows App Runtime instalado (usa `@elurjs/windows-x64` directo, **sin Visual Studio**) | VS Build Tools 2022 (`VCTools` + `MSBuild` + Windows 11 SDK), NuGet restore + clone `quickjs-ng` (`ElurQjsDir`) |
| linux (`elur add linux`) | Linux x64 con librerías runtime `gtk4`, `libsoup-3.0`, `fontconfig` y X11/Wayland (usa `@elurjs/linux-x64` directo) | `libgtk-4-dev`, `libsoup-3.0-dev`, `libfontconfig-dev`, `cmake`, `pkg-config`, `g++`/`clang++` C++20 |
| android (`elur add android`) | — (Gradle compila el APK `.dev` una vez y `dev:android` hace push caliente del JS) | JDK 17+, Android SDK (`ANDROID_HOME`/`ANDROID_SDK_ROOT` o `local.properties`), `cmake` del SDK, NDK, `adb` |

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

- `npm run dev` → `elur dev --target web --app src/entry.ts --dev-fast`:
  rebuja `targets/web/dist/` y levanta servidor estático en
  `http://localhost:3419` con SSE de auto-reload (ADR-0214) — cada
  rebuild empuja `reload` a los navegadores conectados. `--ssr` cambia
  al servidor SSR real en `:3418` (rebuild server+client y restart del
  proceso Node/Bun). Si el puerto está ocupado el dev busca el siguiente
  libre (`3419→3420…`, hasta +20) — `--strict-port` lo fija y falla.
  Igual en el gateway SDUI (`8471→8472…`).
- `npm run dev:android` → `elur dev --target android --app src/entry.ts`
  (sin `--dev-fast`: cada ciclo genera además HBC/QJSC y los bundles de
  verificación). Path caliente: `elur build --target android` →
  `adb push generated/elurApp.js /data/local/tmp/elurApp.dev.js` →
  `am start -n <applicationId>.dev/com.elur.universal.MainActivity
  -e appAsset elurApp.dev.js -e devSeq <ms>` — sin Gradle ni reinstall:
  el host lee el asset de `/data/local/tmp` primero y `devSeq` dispara
  hot reload con el snapshot nav+app preservado (ADR-0111). Exige el
  APK `.dev` instalado una vez (`npm run build:android` +
  `adb install`, o `elur dev --target android --full` que compila el
  APK, instala y lanza); sin device online el bundle queda generado y
  no hay push.
- `npm run dev:linux` *(tras `elur add linux`)* → `elur dev --target linux
  --app src/entry.ts --dev-fast`: emite `generated/elurApp.js` y relanza
  `elur-linux --dir generated --app elurApp.js` resolviendo primero
  `targets/linux/build/elur-linux` del proyecto y después el binario
  prebuilt de `@elurjs/linux-x64` (o `host/build/elur-linux` de
  `@elurjs/linux`). `--full` recompila si hay build CMake local.
- `npm run dev:windows` *(tras `elur add windows`)* → `elur dev --target
  windows --app src/entry.ts --dev-fast` (ADR-0220 / ADR-0223): en Windows
  relanza localmente `elur-windows.exe` desde `@elurjs/windows-x64` (sin
  necesidad de Visual Studio ni MSBuild) o desde `targets/windows/` si
  existe build propio. Desde Linux/macOS hacia un host remoto,
  `ELUR_WIN_SSH=user@host[:port]` habilita `scp` a `ELUR_WIN_DIR` +
  `schtasks /run /tn ELUR_WIN_TASK`.

## 4. Build y distribución

`elur build --target <p> [--app src/entry.ts]` (`cli/elur.mjs`):

- **web** → `targets/web/dist/` (`app.js` IIFE + `index.html`; plugin
  `X.web.ts` + `__ELUR_PLATFORM__="web"`, ADR-0101). `--ssr` →
  `dist/ssr/` autocontenido (`server.js` Node/Bun, ADR-0142); `--ssg` →
  sitio estático con `generateStaticParams` (ADR-0137).
- **android** *(exige `@elurjs/android`)* → integración de host
  (`gen-host-integration`: merge de permisos, `ElurModuleRegistrar.kt`,
  keep-rules, fuentes), bundles `elurSignals.js`/`elurApp.js`, ES5→`.hbc`
  (HBC 99) y `.qjsc` (BC 28) en `targets/android/app/src/main/assets/` +
  manifiesto sha256. `--apk`→`assembleDebug`, `--aab`→`bundle*`;
  `--release` exige `--engine hermes|quickjs`; `--splits`, `--minify`.
- **linux** *(exige `@elurjs/linux`)* → `generated/elurApp.{js,es5.qjsc}`
  `+` si está presente el prebuilt `@elurjs/linux-x64`, genera
  `dist/linux/` autocontenido (`elur-linux` + `generated/`). Con
  `--compile-host` (o sin prebuilt) compila desde `host/` vía `cmake`.
  Distribución (ADR-0186): `node node_modules/@elurjs/universal/cli/package-linux.mjs
  --format appimage|deb|rpm|flatpak|all --name n --title T --version X.Y.Z`.
- **windows** *(exige `@elurjs/windows`)* → `generated/elurApp.{js,es5.qjsc}`
  `+` con `@elurjs/windows-x64` genera `dist/windows/` listo para ejecutar
  (`elur-windows.exe` + `Microsoft.WindowsAppRuntime.Bootstrap.dll` +
  `generated/`, sin requerir MSBuild). Con `--compile-host` (o sin prebuilt)
  invoca `msbuild elur-windows.vcxproj /p:Configuration=Release /p:Platform=x64 /restore`.
- **ios** → solo el bundle `generated/elurApp.*` (host futuro,
  ADR-0010).

## 5. Referencia

- Toolchain completo: `cli/commands.mjs` (catálogo ADR-0178) +
  `AGENTS.md` §Comandos.
- Loop dev y hot reload: ADR-0111 (devSeq/snapshot), ADR-0213
  (dev-fast + auto gen-routes), ADR-0214 (SSE reload web).
- Packaging Linux: `targets/linux/README.md` + ADR-0177/0186.
- Host Windows: `targets/windows/README.md` + ADR-0220.
