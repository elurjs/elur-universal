# ADR-0083 — Perfiles dev/release: engine declarado en el manifiesto

Estado: aceptado — implementa R7.1 del plan de remediación
(`planes/PLAN-DE-TRABAJO-REMEDIACION.md`). Cambio de contrato del
manifiesto de assets (campo `engine`) y de la semántica de boot en
release. Sin bump de ABI: el wire no cambia.

## Contexto

La superficie dev ya estaba cerrada en release (`BuildConfig.DEBUG`
gatea extras, prefs y `/data/local/tmp` — U13), y el manifiesto de
assets verifica sha256 por archivo + fingerprint de build antes de
`ready`. Pero el perfil release no existía como artefacto:

- `assembleRelease` producía APK sin firmar — nunca se ejercitó.
- `applicationId` base era `com.elur.universal.dev` — el id real quedaba
  huérfano (de hecho el dispositivo de validación tenía instalado un
  `com.elur.universal` de Sep-12 que nunca se actualizó, y los `am start`
  sin sufijo levantaban ese build viejo en lugar del actual).
- En release el engine se hardcodeaba a quickjs: un build hermes no era
  expresable aunque el pipeline emitiera HBC 99.
- El manifiesto no declaraba el engine — nada impedía un build release
  ambiguo ("lo que corre" ≠ "lo que se declaró").

## Decisión

### applicationId por variante

`defaultConfig.applicationId = "com.elur.universal"` (id real) +
`debug { applicationIdSuffix = ".dev" }` — el paquete debug sigue siendo
`com.elur.universal.dev` (scripts y device loops intactos) y release
publica el id de producción. El sufijo es convención estándar Android:
las dos variantes conviven instaladas sin colisión.

### Release firmado con la key debug

`release { signingConfig = signingConfigs.getByName("debug") }` — el
perfil existe para *medir* (Perfetto/energía/FrameTimeline en device),
no para distribuir. La firma de publicación pertenece al publisher, no
al framework. `isMinifyEnabled = false` se mantiene: el bytecode ya va
en assets; R8 solo ofuscaría el host y rompería `@Keep`-ausentes.

### `engine` declarado en el manifiesto

`elur build --target android --release --engine <quickjs|hermes>`:

- `--release` exige `--engine` — el build falla sin él (R7.1 literal).
- `--engine` llega a `cli/gen-manifest.mjs` → campo `engine` en
  `elur-manifest.json` (ausente en debug sin flag — dev lo decide por
  intent extra/prefs).
- Con `--engine hermes`, `--require-hbc` queda implícito: bytecode
  declarado que no se emite = build abortado.

### Boot release: declaración gobierna

`MainActivity` lee `elur-manifest.json` **antes** de elegir engine:

- `dev`: extras → prefs → `quickjs` (sin cambio).
- `release`: `engine = manifest.engine` — ausente o inválido → vista de
  error, no arranca. Los extras de intent se ignoran (ya era así).
- `ElurManifest.verify(..., requireEngine = !dev)` reafirma: sin
  `engine` → `ManifestException`; `engine=hermes` exige `elurSignals.hbc`
  + `elurApp.hbc` declarados en `files` — bytecode declarado ausente =
  build incompleto.

La cadena completa: `--engine` (CLI) → campo `engine` (manifiesto) →
`engineOf`/`verify` (host) → bridge construido = motor declarado.
`bridge=hermes-hbc` en logcat es la evidencia del par engine+bytecode.

## Consecuencias

- Release medible instalable via `adb install -r app-release.apk`
  (firma debug — mismo keystore que el .dev, reemplaza al paquete sin
  sufijo si existe).
- Un checkout limpio + mismo `--engine` reproduce el mismo manifiesto —
  los claims de performance en release quedan atribuibles a un build id.
- `ElurManifest.verify` gana el parámetro `requireEngine` (default
  `false`) — los tests/callers dev existentes no cambian de semántica.
- Añadir un engine nuevo (ej. `v8`) exige extender `engineOf` +
  `EngineBridge` + el dominio del flag — punto único de verdad en tres
  sitios, todos fail-loud.

## Alternativas descartadas

- **`BuildConfig` con engine horneado por variante gradle** (flavors
  quickjs/hermes): multiplica dimensiones de build por uno runtime — el
  engine es propiedad del *bundle*, no del host. El manifiesto ya era la
  fuente de verdad de assets; declarar el engine ahí es coherente.
- **release sin firma**: `assembleRelease` produce APK pero no instala —
  perfil inútil en device. Con debug key es medible hoy.
- **engine opcional en release**: un release sin engine declarado podría
  defaultear a quickjs — es exactamente la ambigüedad que R7.1 prohíbe.
