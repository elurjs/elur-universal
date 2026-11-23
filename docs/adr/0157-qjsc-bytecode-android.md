# ADR-0157 — Bytecode `.qjsc` en el host Android (lane QuickJS)

Estado: implementado y medido en emulador (2026-10-07, emulator-5554
API 35 x86_64 — boot por `JS_ReadObject`+`JS_EvalFunction`, frames y
trace idénticos al camino source).

## Contexto

El lane quickjs evaluaba siempre source JS (`JS_Eval` + parseo en
device) mientras Hermes ya cargaba `.hbc` (ADR-0016). ADR-0156 alineó
runtime vendoreado y clone de referencia al mismo commit (`60984dc`,
BC 28), desbloqueando la compatibilidad estricta que `JS_ReadObject`
exige (`invalid version` ante cualquier mismatch).

## Decisión

Simétrico al flujo `.hbc`, con la diferencia de API que QuickJS impone
(no sniffa magic — bytecode entra por `JS_ReadObject`/`JS_EvalFunction`):

- **`cli/gen-qjsc.mjs`** — `qjsc -b -C -s -s` sobre el mismo `.es5.js`
  que alimenta hermesc. `-C` (script clásico): como módulo los errores
  top-level caen en una promise que `JS_EvalFunction` no reporta como
  `JS_EXCEPTION`. `-s -s`: sin strip el blob embebe source+debug y crece
  a ~3.3× el source; strippado queda ~−26% vs `.hbc`. Gate: byte 0 del
  blob == `BC_VERSION` (28), fail-loud como `EXPECTED_HBC`.
- **`ElurBridge.initBytecode`** + `nativeInitBytecode` en
  `elurBridge.cpp`: `JS_ReadObject(JS_READ_OBJ_BYTECODE)` →
  `JS_EvalFunction` por asset, setup del runtime compartido con
  `nativeInit` (factorizado a `setup_runtime`).
- **Selección en `MainActivity`** simétrica a HermesHbc:
  `engine=quickjs` + asset de producción → `elurSignals.qjsc` +
  `elurApp.qjsc`; `appAsset` custom → source (dev iteration por
  `adb push` no toca bytecode). Release sin `.qjsc` = fallo duro (U13
  simétrico); dev = fallback a source. `--release --engine quickjs`
  implica `--require-qjsc` en `elur build`.
- Manifiesto: `qjsBc: 28` + sha256 de cada `.qjsc` (gen-manifest).

## Medición on-device (emulator-5554, API 35, x86_64)

Init (logcat `[perf]`, mismo bundle `elurApp` de Mareas):

| Camino | signals | app | total |
| --- | --- | --- | --- |
| quickjs source (.js) | 2.36 ms | 70.10 ms | 72.5 ms |
| **quickjs .qjsc** | 0.52 ms | 43.00 ms | **43.5 ms (−40 %)** |
| hermes .hbc | 0.11 ms | 6.86 ms | 7.0 ms |

El bytecode elimina el parse (~27 ms) pero no la ejecución top-level
del bundle — el resto es costo inherent de correr el IIFE.

Tamaño de assets (mismo input `.es5.js`):

| Asset | source | qjsc | hbc | qjsc vs hbc |
| --- | --- | --- | --- | --- |
| elurApp | 225,650 | 168,144 | 229,890 | **−26.9 %** |
| elurSignals | 5,947 | 8,991 | 15,966 | −43.7 % |
| elurMareas (gen dir) | 420,898 | 248,065 | 332,582 | −25.4 % |

Comportamiento: trace de rects idéntico entre caminos (101 nodos
equivalentes; la única variación observada es un texto vivo).

## Consecuencias

- Release quickjs obtiene −40 % de init JS y −27 % de asset vs hbc,
  sin renunciar al motor (worklets UI, instanciación barata).
- Blob `.qjsc` = entrada confiable obligatoria (warning del header);
  los assets vienen firmados dentro del APK — mismo trust boundary
  que `.hbc`.
- Bump futuro del vendored invalida `.qjsc` existentes — regen por
  `elur build` es parte del contrato (ADR-0156).
- El lowering ES5 sigue vigente como input compartido con hermesc;
  compilar el bundle moderno directo en qjsc (saltar gen:es5 en esta
  lane) queda como optimización documentada, no adoptada — medir antes.
