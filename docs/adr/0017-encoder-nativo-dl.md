# ADR-0017 — Encoder nativo del Display List (P1-ENC)

**Estado**: Resuelto (Phase 1) — sin cambio de ABI

## Contexto

El encoder JS de referencia (`src/transport/format.ts`) escribe byte a
byte con `utf8` manual — no hay `TextEncoder` en QuickJS/Hermes. El doc
mide el encode JS **3,6× más lento que `JSON.stringify`** (§A.5 notas) y
lo lista como deuda P1-ENC: "encoder nativo (C++ u Host Object) — no
cambia el ABI".

## Decisión

Cada bridge expone dos host functions sobre un writer C++ compartido
(`targets/android/app/src/main/cpp/dlEncoder.h` + walkers por engine):

- `ElurBridge.flushOps(frame, ops)` — camino de producción: encode en
  C++ + `applyDisplayListBinary` en **un solo cruce**, sin materializar
  el ArrayBuffer en JS.
- `ElurBridge.encodeOps(frame, ops) → ArrayBuffer` — hook de
  verificación: devuelve los bytes nativos para compararlos con el
  encoder JS.

El backend JS (`src/backends/android/index.ts`) prefiere `flushOps`,
cae a `flushBinary(encodeDisplayList())` si el bridge no lo expone, y a
JSON en última instancia — el path de JS sigue siendo el de referencia
y el fallback para engines sin bridge nativo.

**Byte-exactitud**: el wire no cambia (header `EL` + abi v2 + mismos
payloads). `JSON.stringify` para style/props se delega al propio runtime
(no puede divergir del path JS). UTF-8: `utf8()` del engine produce la
misma salida que `utf8Bytes()` para BMP y pares de surrogates; el edge
documentado es un lone-surrogate (JS emite CESU-8 3-byte, engines
también — verificado con `enc-parity`).

## Verificación (emulador Pixel_7 x86_64, 2026-09-11)

`tests/device/enc-parity.ts` cubre los 17 opcodes + batch-update +
unicode + transitions + f32 — **byte-exact en ambos engines**
(`ENC-PARITY PASS bytes=477`).

Perf, 500 encodes × 21 ops:

| engine | js | nativo | speedup |
| --- | --- | --- | --- |
| QuickJS-ng | 829 ms | 93 ms | **8,9×** |
| Hermes V1  | 89 ms  | 38 ms | **2,3×** |

App Tasks real con `flushOps` activo: render + toggle + nav OK en ambos
(`frame=N ops=…` en logcat, `applyDisplayListBinary` sigue recibiendo el
mismo byte stream).

## Alternativas descartadas

- **Encoder nativo genérico via CESM/SharedArrayBuffer**: el doc mismo
  lo descarta — la escala medida no lo justifica (§20).
- **Tabla tipada de props en el wire**: eso SÍ sería cambio de ABI
  (ADR + bump) — la dejamos fuera: el JSON embebido sigue siendo el
  contrato.
- **Generar los bytes en Kotlin**: el encoder vive del lado JS por
  diseño (el bridge es thin) — Kotlin solo decodifica.
