# AGENTS — Elur Universal framework

Paquete raíz `@elurjs/universal` + bun workspace `packages/*`
(librerías de dominio separadas del core — hoy `@elurjs/i18n`,
ADR-0078).

## Regla de oro de ubicación

- **`src/`** = código que corre DENTRO del motor JS (V8 / QuickJS-ng / Hermes).
  Organizado por capa: `ir/`, `transport/`, `reconciler/`, `router/`,
  `backends/<plataforma>/`, `adapters/`, `native/`.
- **`src/backends/<p>/`** = la mitad **JS** del aplicador de cada plataforma:
  - `backends/web/` — DisplayOp → mutaciones DOM (completo en JS).
  - `backends/native/` — DisplayOp → marshaling al host object `ElurBridge`
    (batching por frame + dispatch de handlers) para **todo** host embebido;
    la divergencia por plataforma entra por métodos opcionales del bridge
    (`supportsNativeList?`, `supportsSkia?`, …) o por archivo `X.<plat>.ts`
    si el contrato no alcanza. La aplicación a Views/Widgets es código de
    host y vive en `targets/<p>` (p.ej. ElurRenderer.kt en Android).
  - Toda plataforma nueva = `src/backends/<p>/` (lado JS) + `targets/<p>/`
    (lado host). Nunca backend sin su par, nunca lógica de aplicación en `src/`
    fuera de `backends/`.
- **`native/`** = código C++ de host **compartido** por todas las
  plataformas nativas (`native/cesm/` ADR-0055, `native/layout/`
  ADR-0174 — tabla estilo→Yoga normativa). Engine-agnostic
  y platform-agnostic: nada de JNI ni headers de SO; el glue de
  plataforma vive en `targets/<p>/`. Web no lo consume.
- **`targets/`** = código del host por plataforma (Kotlin/Gradle/CMake en
  android; html en web). El **entry composition root** es uno solo por
  app (`examples/*/entry.ts`): `import { mountApp }` resuelve al
  `mount.<plataforma>.ts` del target en build (ADR-0101 — el resolver
  prefiere `X.<plataforma>.ts` sobre `X.ts`; `--target` inyecta
  `__ELUR_PLATFORM__`).
- **`cli/`** = toolchain (gen-*, elur build). `examples/` = apps compartidas —
  cada ejemplo lleva su `elur.app.json` (identidad T-2: name/applicationId/
  scheme/engine/version*/surface (ADR-0194: native|custom|auto)); un ejemplo nuevo sin él queda incompleto.
- **`packages/<lib>/`** = dos familias en el workspace Bun:
  - Plataformas modulares en lockstep con `@elurjs/universal` (ADR-0223):
    `packages/android` (`@elurjs/android`), `packages/linux` +
    `packages/linux-x64` (`@elurjs/linux*`), `packages/windows` +
    `packages/windows-x64` (`@elurjs/windows*`). `targets/*` sigue siendo
    la fuente única en Git; `bun run sync:platforms` sincroniza versiones y
    empaqueta `template/`/`host/`/`bin/`.
  - Librerías de dominio sobre el contrato de módulos (ADR-0076/0077):
    `src/` DOM-free + `<plataforma>/` con el binding host +
    `elur.plugin.json` en la raíz (generado del def, verificado por
    `elur plugin sync`). `bindings.android.class` declara la clase host —
    `elur build` genera `ElurModuleRegistrar.kt` y los sourceSets
    (ADR-0103): importar el paquete en JS es toda la instalación; el
    registro manual queda como escape.
- **`tests/`** = unit (vitest) + parity/stress (qjs) + e2e (playwright).

## Comandos

Package manager: **bun** (npm falla aquí — bug de arborist con peers de vitest).

```bash
bun install
bun run typecheck      # tsc --noEmit
bun run test           # vitest (¡`bun test` invoca el runner propio de Bun y se cuelga!)
bun run test -- tests/unit/test-x.test.ts    # por archivo/carpeta — forma habitual
bun run test -- --maxWorkers=2               # suite completa con pool acotado
bun run test:parity    # tests/parity + tests/stress en QuickJS-ng real (qjs)
bun run gen:all        # signals + bundles → ES5 → HBC 99 (generated/)
bun run gen:es5        # Babel preset-env (ie 11) sobre generated/*.js
bun run gen:hbc        # hermesc -emit-binary -O sobre generated/*.es5.js
bun run gen:qjsc       # qjsc -b -C -s -s sobre generated/*.es5.js (BC 28, ADR-0157)
bun run gen:bundle     # genérico: bun cli/gen-bundle.mjs <entry> <out> --expose a,b
bun run build:web      # elur build --target web → targets/web/dist/
bun run build:android  # elur build --target android --apk → assets + APK

# toolchain (ADR-0101…0104):
bun cli/elur.mjs build --target android --aab --release --engine hermes [--splits] [--minify]
bun cli/elur.mjs dev --target web|android      # watch → rebuild → push assets dev
bun cli/elur.mjs doctor                        # entorno + alineación 16KB de .so
bun cli/elur.mjs create <dir>                  # scaffold ligero (core + web, ADR-0223)
bun cli/elur.mjs add <android|linux|windows>   # añade plataforma modular al consumidor
bun run sync:platforms                         # sincroniza versiones lockstep + staging packages/*
bun cli/elur.mjs engines                       # publica hermesvm AAR → dist/maven
bun cli/elur.mjs plugin create <dir> --name @s/x --module x [--class FQN]
bun cli/elur.mjs plugin add <spec>             # bun add + re-integración de host
# signing release: targets/android/keystore/release.properties (gitignored)
# o env ELUR_STORE_FILE/ELUR_STORE_PASSWORD/ELUR_KEY_ALIAS/ELUR_KEY_PASSWORD
# elur.app.json (raíz de cada example/): name/applicationId/scheme/engine/version*/surface
# build de un ejemplo: --app examples/<app>/entry.ts --config examples/<app>/elur.app.json
```

No corras la suite de vitest entera en una sola pasada sin limitar workers:
los forks + los tests que levantan servidores SSR reales
(`test-kit-ssr-*`, `test-ssr-live`, `test-semantics`,
`test-parity-harness` — estos últimos corren ~2 min cada uno) saturan la
máquina y los workers expiran con timeouts espurios que no son
regresiones. Corre el archivo que tocaste
(`bun run test -- tests/unit/test-x.test.ts`) o la suite con
`--maxWorkers=2`. Si un archivo SSR falla solo bajo paralelismo,
re-córrelo aislado antes de darlo por roto.

`QJS_BIN` env apunta al binario qjs; por defecto busca `../quickjs-ng/build/qjs`
(el clone de referencia upstream 0.17.0+@60984dc, compilar con
`cmake -B build && cmake --build build --target qjs_exe` — `qjs` es la lib).
`hermesc` viene de `hermes-compiler` npm — pin
`latest-v1` = Hermes 1.0.0, **HBC 99**. El runtime exige match exacto de
versión (BCProvider.cpp) — `libhermesvm.so` de `targets/android` es
`hermes-android@260318099.0.2` (ADR-0016). Bump de la dep = cambio de
ABI → ADR obligatorio.

Android: `cd targets/android && ./gradlew assembleDebug`. El engine se
elige con el extra `engine` del intent: `am start -e engine hermes`
(default `quickjs`). `elur build --target android` emite además
`elurSignals.hbc`/`elurApp.hbc` (HBC 99) a assets — Hermes los evalúa
directo (fallback a source JS si no existen).

### App de referencia y verificación visual

`examples/mareas` es la app de referencia (SSR web + Android, mismas
pantallas `ui`). Todo cambio de backend que afecte a lo que se pinta se
comprueba en **ambos** targets con capturas — los tests unitarios no ven
la paridad visual (ADR-0125, propuesta interna «dx-y-paridad»).

```bash
bun examples/mareas/serve.ts                       # SSR en http://localhost:3418
google-chrome --headless=new --window-size=390,844 --virtual-time-budget=4000 \
  --screenshot=/ruta/captura.png http://localhost:3418/   # captura web
# Playwright con el Chrome del sistema: executablePath "/usr/bin/google-chrome"
bun cli/gen-bundle.mjs examples/mareas/entry.ts generated/elurMareas.js --platform android
adb push generated/elurMareas.js /data/local/tmp/
# el host dev instala con <applicationId de elur.app.json>.dev — p.ej.
# Mareas → com.elur.mareas.dev (comprueba `adb shell pm list packages | grep elur`)
adb shell am start -n com.elur.mareas.dev/com.elur.universal.MainActivity --es appAsset elurMareas.js
adb exec-out screencap -p > /ruta/captura.png                 # captura Android
# --ez trace true en el am start → rects de Yoga por id en logcat (ElurTrace)
# --el now <ms> → reloj determinista (clock()) para capturas/paridad
```

Emulador: `emulator -avd Pixel_7` usa KVM salvo que haya una VM de
VirtualBox corriendo (entonces solo TCG, ~10 min de boot). Simular tablet:
`adb shell wm size 2560x1600 && adb shell wm density 320` (revertir con
`wm size reset`, `wm density reset`).

## Reglas de trabajo (obligatorias)

1. **Documentar todo.** Cada contrato lleva su spec en comentarios en el
   propio tipo (estilo PoC), citando ADR y sección del documento maestro.
   Nada de specs paralelas en markdown que se desincronicen.
2. **Comentarios: solo JSDoc + lo estrictamente necesario.** Prohibido:
   - Separadores decorativos (`// ───`, banners, ASCII art).
   - Narración paso a paso ("1. cargar…", "ahora hacemos…").
   - Notas de procedencia/versión ("port del PoC", "0.9.3:", "fix: …").
   - Comentarios que repiten lo que el código ya dice.
   Permitido: JSDoc en API pública; contratos (CONTRATO/ABI/ADR, DOM-free,
   wire format); invariantes no obvios; workarounds de plataforma con su
   porqué. En archivos generados: una línea `// Generated by … do not edit.`
3. **Probar todo.** Toda feature/contrato nuevo exige:
   - test unitario en `tests/unit` (vitest + jsdom), y
   - el mismo test corriendo en `tests/parity` bajo QuickJS-ng si el código
     es DOM-free (reconciler, router, transport, engine).
   - Medición = cifra + fecha + entorno; sin medición es promesa, no prueba.
4. **ADRs.** Todo cambio de contrato (IR, Display List ABI, vocabulario de
   eventos, tabla de rutas, manifiesto de módulos, NavStatePayload) requiere
   ADR nuevo en `docs/adr/` **y** bump de la versión correspondiente
   (`IR_VERSION`, `DL_ABI_VERSION`, `NATIVE_ABI_VERSION`, `NAV_STATE_VERSION`).
   También toda decisión de diseño no trivial (qué se eligió, alternativas
   descartadas y por qué) merece ADR.
5. **Decisión → documento.** Cuando se tome una decisión en conversación,
   queda registrada: en el comentario del contrato afectado y/o en el ADR.
6. **Commits sin marca de agua.** Nada de trailers de herramientas/agentes
   ("Generated with …", "Co-Authored-By: …"). Autor/committer: el del
   `git config` local, sin overrides. Contribuciones de humanos
   externos: `Signed-off-by` por DCO 1.1 (ver `CONTRIBUTING.md`) — no
   es un trailer de herramienta.

## Convenciones

- Fuente de autoría: **TypeScript**. Los motores embebidos consumen la salida
  ES5/HBC generada por `cli/gen-*.mjs` — nunca TS directo.
- DOM-free obligatorio en `ir/`, `reconciler/`, `router/`, `transport/`:
  violarlo rompe QuickJS/Hermes. Tests de paridad lo verifican.
- APIs prohibidas en código embebido: `TextEncoder`, `TextDecoder`,
  `SharedArrayBuffer`, class fields, class expressions anónimas (Hermes).
- Semántica que el lowering ES5 elimina uniformemente en ambos motores
  (medido por `test:semantics`, corpus de 45 probes): TDZ no lanza
  (`let`/`const` leídos antes de su declaración devuelven `undefined`,
  no `ReferenceError`) y `BigInt` no existe. Código embebido no puede
  depender de que la TDZ falle ni usar literales `n`.
- Cambios de contrato (IR, Display List, vocabulario de eventos, tabla de
  rutas) requieren ADR en `docs/adr/` y bump de `irVersion`/`abiVersion`.
- Admisión de opcodes (ADR-0145): ops parametrizables antes que ops
  por-componente; una op nueva declara `adr` + `scope` en `WIRE_OPS` —
  `scope:"component"` exige `justification` (canal genérico rechazado) y
  estar en el set cerrado `COMPONENT_OPS` (gen-wire-codec + test lo
  exigen).
- Backends (`src/backends/*`, `targets/*`) son aplicadores puros: reciben ops,
  no toman decisiones de estructura.

## Release (checklist obligatorio)

Cada release de `@elurjs/*` — sin excepción, siempre que se pida "subir/
publicar una versión":

1. **CHANGELOG.md** — mueve la entrada `[Unreleased]` a
   `## [X.Y.Z] — AAAA-MM-DD` (o escríbela si falta). Sin esto el release
   está incompleto.
2. **Bump lockstep** — las 6 líneas `version` + los pins internos se
   sincronizan con un solo comando (no editar a mano):

   ```bash
   # con binarios frescos de CI (build-hosts):
   bun cli/sync-platform-packages.mjs --version X.Y.Z \
     --linux-bin <elur-linux> --windows-bin-dir <dir-con-exe-y-dll>
   # o solo versiones:  bun cli/sync-platform-packages.mjs --version X.Y.Z
   ```

   Lockstep = **todos los paquetes de plataforma publicados**:
   `@elurjs/universal` (raíz) + `@elurjs/{android,linux,linux-x64,
   windows,windows-x64}` — libs y paquetes de binarios a la misma
   `X.Y.Z`, incluyendo las `peer/optionalDependencies` internas
   `@elurjs/* → X.Y.Z`. Nunca publicar uno sin los otros; el resto de
   `packages/` no entra en el release.
3. **Binarios en el tarball** — `native/layout-oracle/prebuilt/` se
   stagea desde los artifacts `oracle-*` de `build-hosts.yml` (local:
   `gh run download` + copia a `prebuilt/<plat>-<arch>/`, gitignored).
   `packages/linux-x64/bin/` y `packages/windows-x64/bin/` se rellenan
   con `--linux-bin`/`--windows-bin-dir` en el paso 2. Verifica antes de
   publicar: `npm pack --dry-run` debe listar los `prebuilt/`.
4. **Commit sin marca de agua** (regla 6) + push.
5. **Publish — `cd` en cada dir** (`npm publish --prefix` republica la
   raíz por error): universal primero (los demás lo referencian por
   peer), luego `android`, `linux`, `linux-x64`, `windows`,
   `windows-x64`. Verificar `npm view <pkg> version` tras cada uno.

## Referencia

- Especificación (conjunto de tres documentos, inglés): `spec/ARCHITECTURE-SPEC.md` (contratos normativos), `spec/TCK-CONFORMANCE.md` (conformidad T1–T6), `spec/EVIDENCE-AND-POSITIONING.md` (evidencia medida y posicionamiento). Histórico v6.1 en español: `../../Elur-Universal-Documento-Arquitectura-v6.1.pdf`
- PoC oráculo (no migrar código, sí tests): `../../PoC/`, `../../PoC_router/`
