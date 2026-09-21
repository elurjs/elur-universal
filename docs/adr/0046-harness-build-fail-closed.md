# ADR-0046 — Harness de paridad y build de assets fail-closed

## Estado

Aceptado — 2026-09-20.

## Contexto

La auditoría (§11, V16) demostró que la suite podía quedar verde sin
validar nada:

- `run-parity.mjs` contaba procesos con exit code 0 — pero Hermes
  imprime un fallo dentro de `.then()` y **sale 0**: una rechazada
  async era invisible para la lane.
- Ningún archivo debía demostrar que terminó: una cadena abortada a
  mitad (sin output) era indistinguible de un éxito.
- El job Android de CI no instalaba Bun ni generaba los assets JS/HBC
  — que están gitignored: el APK compilaba sin la aplicación que
  `MainActivity` abre.
- `elur.mjs` capturaba fallos de `gen-hbc` y seguía — podían quedar
  `.hbc` de un build anterior mezclados con JS nuevo.
- `test:e2e` llevaba `--pass-with-no-tests`: una suite vacía era verde.

## Decisión

### 1. Marcador de fin obligatorio (`PARITY-END`)

Cada archivo de `tests/parity`/`tests/stress` imprime como último acto
de su cadena async:

```
PARITY-END <nombre> passed=<p> failed=<f>
```

El runner (`run-parity.mjs`) captura stdout+stderr por archivo y exige
TODO: exit 0, marcador presente, `failed=0`, `passed>0`, y salida sin
rastros de crash (`Uncaught`/`InternalError`/`AssertionError`). Un
lane con 0 archivos falla. La lógica es que el marcador solo puede
imprimirlo el test — un footer del runner correría intercalado con las
microtasks pendientes y no probaría nada.

### 2. Limitación documentada

Un rechazo **post-marcador** es invisible bajo Hermes (el CLI no
reporta unhandled rejections ni con flags). El contrato es "el
marcador es el último acto" — `tests/parity-negative/fail-after-marker.js`
documenta el blind spot: qjs lo caza por exit code, Hermes no puede.

### 3. Fixtures negativos en CI

`tests/parity-negative/` contiene archivos que deben fallar (rechazo
async sin marcador, ausencia de marcador, `passed=0`, crash
post-marcador). `run-parity.mjs --fixture-dir` corre un directorio
alterno; ambas lanes de CI ejecutan el self-check y fallan si el
harness los acepta. Además hay test vitest que reproduce la
verificación localmente.

### 4. Build de assets con staging atómico + manifiesto

`elur build --target android` ahora:

- Genera a `assets/.staging/` y renombra por archivo (rename mismo-fs
  es atómico — un build a medio hacer no corrompe el árbol).
- Purga `elur*.{js,hbc}` no regenerados — ningún artefacto residual de
  otro build sobrevive.
- `--require-hbc`: un fallo de gen-hbc aborta con exit 1. Sin el flag
  (dev), el warning sigue pero **los .hbc stale se eliminan** — el APK
  nunca mezcla bytecode viejo con JS nuevo.
- Emite `elur-manifest.json` — `{ir, dlAbi, nav, hbc, files:{sha256,
  bytes}}`: la combinación declarada que un checkout limpio debe
  reproducir.

### 5. CI Android completo

El job `android` instala Bun+deps y corre `elur build --target android
--apk --require-hbc` — los assets se generan en el mismo pipeline que
compila el APK, con verificación posterior de `elurApp.hbc` +
`elurSignals.hbc` + manifest. `test:e2e` pierde
`--pass-with-no-tests`.

## Consecuencias

- Para certificar, la lane exige evidencia positiva (marcador +
  conteos), no solo ausencia de crash.
- Un checkout limpio de CI produce APK con assets frescos y manifest
  de hashes — la "combinación declarada" es auditable.
- Cambiar el formato del marcador exige tocar los 13 archivos a la vez
  — el token es contrato del harness.

## Referencias

- Auditoría §11, hallazgo V16.
- `cli/run-parity.mjs` — END_RE/CRASH_RE, captura, `--fixture-dir`.
- `cli/elur.mjs` — staging, purge, `--require-hbc`, manifest.
- `cli/gen-manifest.mjs` — hashes + versiones.
- `tests/parity-negative/` — fixtures del self-check.
- `tests/unit/test-parity-harness.test.ts` — verificación vitest.
- `.github/workflows/ci.yml` — self-checks en ambas lanes + job
  android con assets.
