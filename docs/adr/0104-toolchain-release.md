# ADR-0104 — Toolchain de release: signing, AAB, splits, keep-rules, 16 KB, motores AAR, `elur dev`, `plugin create/add`

Estado: implementado — 2026-10-01

## Contexto

El documento de toolchain (`docs/propuestas/toolchain-y-distribucion.md`)
listaba como propuesta las piezas T-2 (consumo de `elur.app.json`),
T-5 (motores como artefacto versionado), T-6 (release: signing, 16 KB,
splits, R8) y T-8 (`elur dev`). Además `elur plugin create`/`add`
estaban diferidos por ADR-0097 a la espera de ecosistema — pero el
usuario pidió cerrar el ciclo completo de autoría ya.

## Decisión

### T-2 — `elur.app.json` consumido por el build

`elur build`/`gen-host-integration` leen `elur.app.json` del cwd (raíz
de la app consumidora) o de `--config <path>` y aplican
`applicationId`, `versionCode`, `versionName`, `name` (→ `app_name`) y
`scheme` (→ el `<data android:scheme>` del deep-link `host="app"`) a
`build.gradle.kts`, `strings.xml` y `AndroidManifest.xml` via
`src/native/hostArtifacts.ts`. `engine` alimenta el default de
`--engine` (ADR-0083). Sin el archivo — el repo del framework no lo
tiene — todo es no-op y vale el template. Las funciones son puras e
idempotentes; aplicar una config no restaura el template al quitarla
(la config vive en la raíz del consumidor de forma permanente).

### T-6a — signing de release + AAB

`build.gradle.kts` define `signingConfigs.release` alimentado por
`keystore/release.properties` (gitignored) o env
`ELUR_STORE_FILE`/`ELUR_STORE_PASSWORD`/`ELUR_KEY_ALIAS`/
`ELUR_KEY_PASSWORD`. Sin credenciales, release queda firmado debug —
perfil medible on-device, nunca un secreto en el repo. `--aab` selecciona
`bundleRelease`/`bundleDebug`; `--release` + `--engine` (ADR-0083) es
obligatorio.

### T-6b — ABI splits + keep-rules generadas

`--splits` pasa `-Pelur.splits=true` → `splits.abi` (universal +
`arm64-v8a` + `x86_64`). `--minify` → `-Pelur.minify=true` activa R8 +
`shrinkResources` en release con `proguard-rules.pro` +
`proguard-rules-elur.pro` **generado** desde los `bindings.android.class`
del grafo de `elur.plugin.json` (más el keep del shell
`com.elur.universal.**` — el registrant instancia por nombre). Debug no
se toca.

### T-6c — 16 KB page-size

Dos mitades:

1. **Prevención**: `-Wl,-z,max-page-size=16384` en `CMakeLists.txt`
   para los `.so` que compila el repo (`elur-bridge*`, `jsi`) — los
   vendored (`libhermesvm`, `libfbjni`, `libc++_shared`) ya vienen
   alineados upstream.
2. **Verificación**: `elur doctor` parsea los program headers ELF de
   cada `.so` que entra al APK (vendored + `merged_native_libs`,
   filtrado por los ABIs declarados) y reporta `p_align`: ≥16384 verde,
   menor falla — sin depender de `readelf`. Archivos ausentes/no
   construidos se reportan como no-verificados, nunca como éxito.

### T-5 — motores como AAR publicable

Nuevo módulo Gradle `:engines:hermesvm` (`com.android.library` +
`maven-publish`) que empaqueta los `libhermesvm.so` vendored por ABI y
publica a `dist/maven/` (repo-dir local, gitignored) como
`com.elur.engines:hermesvm:260318099.0.2` — el pin ya existente del
runtime (ADR-0016). Comando: `elur engines`. La app principal sigue
consumiendo los `.so` por `jniLibs.srcDir` — el AAR es artefacto para
consumidores externos; el remoto (Maven Central/Sonatype) queda como
deuda de publicación, no de diseño.

### T-8 — `elur dev`

`cli/dev.mjs`: watch (`fs.watch` sobre `src/`, `examples/`, `packages/`,
`targets/web`) → rebuild → relanzar. Web: rebuild del bundle a
`targets/web/dist` y aviso de refresco. Android: rebuild + push de
assets a `/data/local/tmp` (canal dev ya existente del host —
relaunch de JS sin reinstalar el APK) + `am start`. Debounce de 300 ms,
un rebuild a la vez, `SIGINT` limpio. Nota: `fs.watch` de Bun reporta
escrituras reales, no `touch` de solo-mtime en este entorno.

### `plugin create`/`add` (supera parcialmente ADR-0097)

- `elur plugin create <dir> --name @scope/x --module x
  [--class FQN]` — scaffold completo: `src/index.ts` (def tipado
  `NativeModuleDef` + `declareModule` + facade `resolveModule`),
  `src/index.web.ts`, `elur.plugin.json`, `package.json` (con
  `sideEffects: true` — ADR-0100 — y `@elurjs/universal` como `file:`
  al framework local, a cambiar por semver al publicar) y el módulo
  Kotlin `android/src/main/java/...` con ctor `(Context)` — la firma
  que el registrant espera (corregido en `codegen.ts`).
- `elur plugin add <spec>` — `bun add <spec>` en el cwd del consumidor
  (nunca en el repo del framework) + re-corre `gen-host-integration`
  si existe `targets/android`. Acepta semver (cuando exista
  publicación) o `file:`/`link:` locales — el camino hoy.

**Debugger interactivo y codec binario siguen diferidos** — ADR-0097
los mantiene con sus criterios de reactivación.

## Alternativas descartadas

- **Remoto Maven de una vez**: sin cuenta de publicación ni política de
  firmas de artefactos; repo-dir local cubre el caso "consumidor en la
  misma máquina" y fija el layout final.
- **`watch` por polling**: más código y peor latencia que el `fs.watch`
  nativo ya disponible.
- **Keep-rules a mano en `proguard-rules.pro`**: se desincronizarían de
  los `plugin.json`; generarlas del grafo es la misma disciplina que el
  registrant (ADR-0103).
- **`plugin add` resolviendo el framework por workspace**: el consumidor
  no comparte el workspace del repo; `file:` al directorio del framework
  es el equivalente local honesto hasta que exista publicación.

## Consecuencias

- `docs/propuestas/toolchain-y-distribucion.md`: T-2/T-5/T-6/T-8 pasan
  a implementado; T-9 queda como residual (publicación remota).
- ADR-0097 queda parcialmente superado: `create`/`add` implementados;
  debugger y codec binario siguen diferidos.
- `targets/android/app/proguard-rules-elur.pro` es artefacto generado —
  no se edita a mano.
- `keystore/` y `dist/` gitignored — ningún secreto ni binario publicado
  entra al repo.
