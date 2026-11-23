# ADR-0072 — Par compilador+runtime Hermes declarado y verificado

Estado: aceptado — 2026-09-25 · hallazgo U18 (auditoría v4.1 §12.6)

## Contexto

La auditoría demostró que «Hermes 1.0.0 / HBC 99» no identifica un build:
`run-parity.mjs` y `run-bench.mjs` preferían el `hermesc`/`hermes` del
clon local mientras el APK se compila con `hermes-compiler` npm
(`260318099.0.2`) y corre sobre `hermes-android`. El bytecode del
compilador npm ejecutado en el runtime del clon deja vacío el object
rest (`destructure=7,` vs `7,km`) y falla en `async` — misma etiqueta de
versión, builds no intercambiables. La lowering ES5 enmascaraba esas
construcciones y el error era latente.

## Decisión

**Pares declarados — nunca mezclar.** `cli/hermes-pair.mjs` es el único
punto de resolución para parity y bench:

| Par | Compilador | Runtime | Uso |
| --- | --- | --- | --- |
| `clone` | `../hermes/build/bin/hermesc` | `../hermes/build/bin/hermes` | lane de escritorio — mismo build, consistente |
| `env` | `HERMESC_BIN` | `HERMES_BIN` | override explícito del usuario (ambos requeridos) |
| `npm+device` | `node_modules/hermes-compiler` | `hermes-android` | **producción** — certificado on-device por el TCK |

Reglas:

- Un solo binario del par (clone sin runtime, o env a medias) → la lane
  no se habilita: falla si se pidió `--engine hermes`, nunca completa el
  par con un binario de otro origen.
- npm-`hermesc` no tiene `-exec` — en escritorio NO existe runtime del
  par de producción; la certificación de ese par corre exclusivamente
  on-device.
- El runner registra `sha256` de ambos binarios en su salida
  (`hermesc@<hash> + hermes@<hash>`) y `run-bench` lo persiste en
  `env.engines.hermes.{pair,compiler}` del reporte — dos reportes con
  pares distintos no son comparables.

**Verificación on-device**: `MainActivity` registra la forma de asset
montada (`bridge=hermes-hbc|hermes-source|quickjs` en logcat) y el TCK
de plataforma lo exige: con `--engine hermes` y el asset estándar, el
runtime debe correr **bytecode** compilado por el npm (`hermes-hbc`) —
`hermes-source` indicaría fallback y es FAIL. Resultado:
`TCK-HERMES-PAIR PASS` (2026-09-25, emulator-5554).

## Por qué no fijar npm-hermesc en la lane de escritorio

La tentativa «compilar con el npm y correr en el clon» es justamente el
par probado roto por la auditoría. El bytecode del npm ejecutado en el
runtime del clon produce resultados incorrectos o errores — no es una
lane válida ni como aproximación. La lane de escritorio certifica
semántica JS bajo un runtime Hermes-family consistente; la certificación
del artefacto empaquetado ocurre donde corre de verdad: el dispositivo.

## Pendiente honesto

- La lane de escritorio no ejecuta el *mismo* bytecode del APK (ES5 de
  ambos lados, pero compiladores distintos) — ese gap solo lo cierra un
  runtime npm de escritorio (no existe) o correr todo on-device.
- U19 (lowering por motor derivado de Test262) sigue abierto: la decisión
  de bajar a ES5 está medida pero no se re-evalúa por corpus de semántica.
