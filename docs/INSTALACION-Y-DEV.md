# Instalación y desarrollo — app consumidora

Cómo se instala `@elurjs/universal`, cómo se agregan plataformas nativas
con `elur add` (estilo Capacitor), qué exige cada plataforma y
qué hacen exactamente `elur dev` / `elur build` sobre un proyecto creado
con `elur create`. Todo verificado contra `cli/elur.mjs`, `cli/add-platform.mjs`,
`cli/lib-platforms.mjs`, `cli/dev.mjs`, `cli/create-app.mjs` y `cli/doctor.mjs`.

## 1. Instalación y arquitectura de paquetes

El ecosistema distribuye 7 paquetes npm en versiones sincronizadas (lockstep, `0.4.x`) más los SDKs oficiales de servidor en **Go** y **Python** (todos certificados en **`GW-T3`** contra `elur sdui tck-server`):

- **`@elurjs/universal`** — Core + Web + SDUI/A2UI v2 (`<surface-slot>`,
  preservación de borradores/foco/selección en `updateComponents`,
  oráculo Taffy 0.14 `layout_oracle.wasm` ~422 KB con Flexbox + CSS Grid Level 1
  y auditoría WCAG 2.1 AA embebidos) + CLI ligero (`bin: elur`). No arrastra
  `hermes-compiler`, `@babel/*` ni plantillas nativas.
- **`@elurjs/sdui-server`** — SDK de servidor SDUI/A2UI v2 para **TypeScript y JavaScript**
  (Node.js 20+ y Bun: Gateway HTTP/SSE, Control Plane RFC 9421 / Bearer / JWT,
  stores Memory/File/SQLite WAL/Postgres/Redis, signers PEM + AWS/GCP/Vault KMS,
  HPKE RFC 9180, MCP Streamable HTTP `/mcp` con `GW-T3+verify`, AG-UI y A2A).
- **`server-sdks/go`** (`github.com/elurjs/elur-universal/server-sdks/go@v0.4.x`) —
  SDK de servidor en **Go 1.23+** con paridad de wire v2 (RFC 8785 JCS, Ed25519,
  SSE, `/serve`, `/publish`, `/action`, MCP Streamable HTTP `/mcp`, A2A y AG-UI;
  certificado `GW-T3`).
- **`server-sdks/python`** (`elur-sdui-server`, Python 3.10+) —
  SDK de servidor en **Python** con adaptador **ASGI 3.0** (FastAPI / Starlette /
  Uvicorn) y servidor HTTP/SSE integrado, paridad Crypto v2 (RFC 8785 JCS +
  Ed25519), PoP/WYSIWYS, RFC 9421, MCP Streamable HTTP `/mcp`, A2A y AG-UI
  (certificado `GW-T3`).
- **`@elurjs/windows`** (+ **`@elurjs/windows-x64`** automático en Windows x64) —
  host WinUI 3 + Taffy 0.14 precompilado (`elur-windows.exe` + `Bootstrap.dll`,
  incluye `realtime` SSE, `crypto` v1.1 y `Slider.step`) + fuentes MSBuild de respaldo.
- **`@elurjs/linux`** (+ **`@elurjs/linux-x64`** automático en Linux x64) —
  host GTK4 + Taffy 0.14 precompilado (`elur-linux`, incluye `libsoup-3.0` SSE,
  OpenSSL `crypto` v1.1 con HPKE y `Slider.step`) + fuentes CMake de respaldo.
- **`@elurjs/android`** — plantilla Gradle/Kotlin/JNI con **Taffy 0.14**,
  `ElurListView` (`RecyclerView` nativo), `OkHttp` SSE, `crypto` v1.1,
  reglas R8 para `fbjni`/`SoLoader` + `@babel/*` + `hermes-compiler` (HBC 99).

```bash
# 1a. Crear proyecto universal estándar (solo Core + Web de entrada):
npx @elurjs/universal@latest create mi-app --name "Mi App" --id com.acme.miapp --scheme miapp
cd mi-app && npm install

# 1b. Crear workspace AI-Native (app cliente + servidor SDUI/A2UI v2 en TS, JS, Go o Python):
npx @elurjs/universal@latest create mi-app-ai \
  --mode universal-ai --server ts --auth rfc9421 --store sqlite
# O con otro lenguaje de servidor:
#   --server js       (Node.js / Bun JavaScript)
#   --server go       (Go 1.23+ — server-sdks/go)
#   --server py       (o --server python — Python 3.10+ ASGI / HTTP)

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
[--mode universal-ai|hybrid|static] [--server ts|js|go|py|python|none]
[--auth dev-token|rfc9421|jwt] [--store memory|sqlite|postgres|redis]
[--template default|sdui] [--platforms android,linux,windows] [--local]`
materializa:

- **En modo app (`--server none`)**: `package.json`, `elur.app.json`,
  `src/entry.ts` (composition root `mountApp`), `src/app.ts` y `AGENTS.md`.
  Con `--template sdui` (o `--mode universal-ai|hybrid`) añade llaves Ed25519
  (`keys/`), `docs/home.envelope.json` firmado, configs MCP (`.mcp.json`,
  `.vscode/mcp.json`, `.agents/mcp_config.json`, `.cursor/mcp.json`,
  `opencode.json`), `docs/skills/elur-sdui-mcp/` y el cliente live.
- **En modo workspace (`--server ts|js|go|py|python`)**: genera
  `elur.workspace.json`, `contracts/` (llaves/catálogos compartidos), `app/`
  (shell universal con `<surface-slot>`) y `server/` (servidor listo en
  TypeScript/JS con `@elurjs/sdui-server`, en Go con `server-sdks/go` o en
  Python con `server-sdks/python`, configurado con `--auth` y `--store`, y
  certificable vía `elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3`,
  añadiendo `--verify-tools` para `GW-T3+verify`).
- `targets/android/` — **no** se crea en `elur create` salvo que pases
  `--platforms android`; la materializa `elur add android` (sustituyendo
  `applicationId`, `scheme` y marcadores `BEGIN/END ELUR MODULE *`).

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
| server TS / JS (`--server ts\|js`) | Node.js 20+ (o Bun) — usa `@elurjs/sdui-server` | — |
| server Go (`--server go`) | Go 1.23+ (`go run ./cmd/server`) | — |
| server Python (`--server py\|python`) | Python 3.10+ + `pip install cryptography` (y `uvicorn` opcional para modo ASGI) | — |

## 3. Desarrollo diario — `elur dev`

`elur dev --target <p>` (cli/dev.mjs): build inicial + `fs.watch` por
directorio sobre `src/` del framework, `packages/`, el dir del entry y
`src/` del proyecto (debounce 400 ms, re-escaneo para dirs nuevos).
Antes de cada rebuild regenera `routes.gen.ts` si el entry tiene
`app/` con algún `page.ts`. Flags comunes: `--json` (logs
NDJSON), `--dev-fast` (omite ES5/HBC/QJSC y los bundles de
verificación on-device; el host cae a source JS — incompatible con
`--release`/`--require-hbc`/`--require-qjsc`), `--no-serve`
(sin relanzado de host/servidor), `--full` (fuerza rebuild del host).

Scripts del scaffold (`create-app.mjs`):

- `npm run dev` → `elur dev --target web --app src/entry.ts --dev-fast`:
  regenera `targets/web/dist/` y levanta servidor estático en
  `http://localhost:3419` con SSE de auto-reload — cada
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
  hot reload con el snapshot nav+app preservado. Exige el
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
  windows --app src/entry.ts --dev-fast`: en Windows
  relanza localmente `elur-windows.exe` desde `@elurjs/windows-x64` (sin
  necesidad de Visual Studio ni MSBuild) o desde `targets/windows/` si
  existe build propio. Desde Linux/macOS hacia un host remoto,
  `ELUR_WIN_SSH=user@host[:port]` habilita `scp` a `ELUR_WIN_DIR` +
  `schtasks /run /tn ELUR_WIN_TASK`.

## 4. Build y distribución

`elur build --target <p> [--app src/entry.ts]` (`cli/elur.mjs`):

- **web** → `targets/web/dist/` (`app.js` IIFE + `index.html`; plugin
  `X.web.ts` + `__ELUR_PLATFORM__="web"`). `--ssr` →
  `dist/ssr/` autocontenido (`server.js` Node/Bun); `--ssg` →
  sitio estático con `generateStaticParams`.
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
  Distribución: `node node_modules/@elurjs/universal/cli/package-linux.mjs
  --format appimage|deb|rpm|flatpak|all --name n --title T --version X.Y.Z`.
- **windows** *(exige `@elurjs/windows`)* → `generated/elurApp.{js,es5.qjsc}`
  `+` con `@elurjs/windows-x64` genera `dist/windows/` listo para ejecutar
  (`elur-windows.exe` + `Microsoft.WindowsAppRuntime.Bootstrap.dll` +
  `generated/`, sin requerir MSBuild). Con `--compile-host` (o sin prebuilt)
  invoca `msbuild elur-windows.vcxproj /p:Configuration=Release /p:Platform=x64 /restore`.
- **ios** → solo el bundle `generated/elurApp.*` (host futuro).

## 5. Referencia

- Toolchain completo: `node_modules/@elurjs/universal/cli/commands.mjs`
  (catálogo de comandos y flags, incluyendo `elur sdui schema|tck-server|eject|promote|mcp|gateway`).
- Arquitectura SDUI/A2UI v2 y producción (Control Plane, KMS, stores, HPKE):
  `docs/SDUI-ARQUITECTURA.md`, `spec/elur-sdui-spec/CONFORMANCE.md` y
  `docs/skills/elur-sdui-mcp/SKILL.md`.
- Benchmarks reproducibles y suite de performance:
  `benchmarks/README.md` y `docs/PERFORMANCE-SUITE.md`.
- Loop dev y hot reload: el watcher preserva el snapshot de navegación
  y estado entre rebuilds; `--dev-fast` omite la generación de
  bytecode; web recarga sola por SSE.
- Packaging Linux y host Windows: los README de los paquetes de
  plataforma correspondientes (`@elurjs/linux`, `@elurjs/windows`).
