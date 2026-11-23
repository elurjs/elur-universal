# ADR-0223 — Distribución modular por plataforma (`elur add`) y binarios prebuilt por SO/CPU

## Estado

Aceptada. Implementada en `cli/add-platform.mjs`, `cli/lib-platforms.mjs`,
`cli/sync-platform-packages.mjs`, `packages/{android,linux,linux-x64,windows,windows-x64}`
y `.github/workflows/build-hosts.yml`. Sin cambio en `IR_VERSION`,
`DL_ABI_VERSION`, `NATIVE_ABI_VERSION` ni `SDUI_VERSION` (la partición es de
distribución npm y resolución de toolchain, no de protocolo de runtime).

## Contexto

Hasta `0.1.16` el paquete `@elurjs/universal` concentraba todo en un único
tarball (829 archivos, ~5.7 MB comprimido, ~180 MB en `node_modules` tras
instalar):

1. `hermes-compiler` (47 MB) y `@babel/*` (17 MB) viajaban como dependencias
   de `@elurjs/universal` aunque el proyecto consumidor solo compilara Web.
2. `elur create` copiaba incondicionalmente `targets/android/` (~8 MB en
   fresco, >300 MB tras Gradle) a la raíz del proyecto.
3. En Windows y Linux los paquetes publicaban solo el código fuente C++ de
   los hosts (`targets/windows`, `targets/linux`), exigiendo al desarrollador
   instalar ~7 GB de Visual Studio / Windows SDK o `libgtk-4-dev` solo para
   abrir la ventana de `dev:windows` o `dev:linux` — pese a que el ejecutable
   del host es agnóstico de la app (carga `generated/elurApp.js` en caliente)
   y pesa ~2.1 MB en Windows (`elur-windows.exe` + `Bootstrap.dll`, framework-dependent)
   y ~3.3 MB en Linux (`elur-linux`).

## Decisión

1. **Separación de paquetes al estilo Capacitor con versión lockstep (`0.2.0+`):**
   - `@elurjs/universal` conserva únicamente `src/`, `cli/`, `targets/web/`,
     `native/` (Yoga/layout/ed25519 compartidos + `layout-oracle` de SDUI,
     ~750 KB sin artefactos de build) y la documentación de usuario.Sus únicas
     `dependencies` de producción son `@elurjs/core` y `@elurjs/kit`.
   - `@elurjs/android`: plantilla Gradle/Kotlin/JNI (`template/`), `@babel/*`
     y `optionalDependencies.hermes-compiler`.
   - `@elurjs/linux`: fuentes CMake/GTK4 (`host/`), `@babel/*` y
     `optionalDependencies["@elurjs/linux-x64"]`.
   - `@elurjs/windows`: fuentes MSBuild/WinUI 3 (`host/`), `@babel/*` y
     `optionalDependencies["@elurjs/windows-x64"]`.
2. **Paquetes binarios filtrados por SO/CPU (`os` + `cpu` en `package.json`):**
   - `@elurjs/linux-x64` (`os: ["linux"], cpu: ["x64"]`) → `bin/elur-linux`.
   - `@elurjs/windows-x64` (`os: ["win32"], cpu: ["x64"]`) →
     `bin/elur-windows.exe` + `bin/Microsoft.WindowsAppRuntime.Bootstrap.dll`
     (sin `.pdb` ni residuos `WebView2` de NuGet).
   - `npm`/`bun` descargan automáticamente solo el binario correspondiente al
     SO/arquitectura activa y omiten el resto sin scripts `postinstall`.
3. **Flujo consumidor (`elur create` + `elur add`):**
   - `elur create <dir>` materializa solo el proyecto base + Web (`src/`,
     `elur.app.json`, `package.json`), aceptando `--platforms` opcional.
   - `elur add <android|linux|windows|all>` añade `@elurjs/<target>` en
     `devDependencies`, inyecta `dev:<target>` y `build:<target>` en
     `package.json`, y materializa `targets/android/` cuando corresponde.
   - `elur build --target linux|windows` usa el binario prebuilt para emitir
     `dist/<target>/` listo para ejecutar sin invocar CMake/MSBuild salvo que
     se pase `--compile-host`, no exista prebuilt o haya proyecto nativo local
     en `targets/<target>/`.
4. **Fuente única en Git (`cli/sync-platform-packages.mjs`):**
   - `targets/*` sigue siendo la única fuente versionada en el monorepo;
     `sync-platform-packages.mjs` sincroniza versiones en lockstep (incluyendo
     `peerDependencies` y `optionalDependencies`) y puebla los directorios
     ignorados `packages/*/template|host|bin` en `prepack`/CI.

## Alternativas descartadas

- **Todo en `@elurjs/universal` con binarios prebuilt dentro:** obligaría a
  descargar los binarios de todos los sistemas operativos y el compilador
  Hermes/Babel en cualquier `elur create`.
- **Descarga en `postinstall` desde GitHub Releases:** falla con repositorios
  privados, proxies corporativos y gestores que bloquean lifecycle scripts por
  defecto (Bun / pnpm). Los paquetes npm con `os`/`cpu` usan el caché y
  registro estándar.
