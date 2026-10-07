# ADR-0156 — Bump QuickJS-ng vendored: v0.16.2 → 0.17.0@60984dc

Estado: implementado y verificado (2026-10-07 — gradle assembleDebug
verde en x86_64 + arm64-v8a, boot + traza `ElurTrace` completos en
emulator-5554 API 35, `test:parity` 80/80 lanes en ambos motores).

## Contexto

El host Android consumía QuickJS-ng por `FetchContent` del tag
`v0.16.2` (`BC_VERSION 27`), mientras el clone de referencia del
workspace — el `QJS_BIN` default de `test:parity` y `measure-engines`
— estaba en master post-tag (`BC_VERSION 28` desde antes del tag
0.17.0). Dos divergencias reales:

1. **Bytecode incompatible**: `JS_ReadObject` exige igualdad estricta
   de `BC_VERSION` — un `.qjsc` emitido por el `qjsc` local (BC 28) es
   rechazado por el runtime 0.16.2 (BC 27) con
   `SyntaxError: invalid version (28 expected=27)`. Verificado en host
   con la fuente vendoreada compilada directa.
2. **Drift dev/prod**: el oracle de paridad corría una línea distinta
   del runtime que empaqueta el APK — semántica potencialmente divergente
   sin señal en CI.

## Decisión

Pinear `FetchContent` al **mismo commit** que el clone de referencia:
`60984dc07cbb6b7885303b9542944b114203e918` (post-v0.17.0,
`QJS_VERSION 0.17.0`, `BC_VERSION 28`). No al tag `v0.17.0` — el clone
está 16 commits por encima y la regla es *oracle dev == runtime device*
exacto.

## Consecuencias

- `BC_VERSION` 27→28: cualquier `.qjsc` preexistente queda inválido —
  la relación es "mismo árbol → mismo bytecode", igual que `hermesc`
  pin↔`libhermesvm.so` (ADR-0016). Un bump futuro del vendored exige
  ADR nuevo (cambio de ABI implícito).
- La adopción de `.qjsc` (pendiente §11) queda desbloqueada en versión:
  el `qjsc` del clone emite lo que el runtime vendoreado lee — queda el
  cableado `JS_ReadObject` + `JS_EvalFunction` en `elurBridge.cpp` con
  fallback a source, y `qjsc -b -C` (script clásico — como módulo los
  errores de top-level caen en promise y no propagan `JS_EXCEPTION`).
- Semántica ES5-lowering sin cambios en la práctica: `test:parity`
  completo verde (80/80) tras el bump.

## Alternativas descartadas

- **Bajar el clone al tag 0.16.2** — retrocede el oracle pero deja al
  workspace sin los fixes upstream de 0.17 (GC heuristic, JSON.stringify
  leak, `import()` source location); el drift dev/prod seguiría si el
  clone vuelve a moverse. Peor dirección: congelar dev no es política.
- **Compilar `qjsc` desde el árbol vendoreado** (`qjsc.c` está en el
  `_deps` descargado) — sigue siendo la opción correcta *adicional* si
  se adopta `.qjsc` en build (el binario host de gen sale del mismo
  tarball que el runtime). No excluye este bump; lo complementa.
