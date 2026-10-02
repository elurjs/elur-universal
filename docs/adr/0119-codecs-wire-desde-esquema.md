# ADR-0119 — Codecs wire generados desde esquema canónico

Estado: implementado — 2026-10-02.

## Contexto

ADR-0069 cerró U15 con corpus común + decoder testeable, pero dejó el
vocabulario wire escrito a mano en cuatro consumidores independientes:

- `src/transport/format.ts` — switch `encodeOp` (encoder de referencia).
- `targets/android/.../dlEncoderQjs.cpp` — encoder QuickJS.
- `targets/android/.../dlEncoderJsi.cpp` — encoder JSI (Hermes).
- `targets/android/.../DlDecoder.kt` — decoder Kotlin `readOp`.

El corpus detecta divergencias pero cada nueva op exige tocar 4 sitios
con la misma tabla mental — el drift de `countOps`/`EventDataMap` que
U15 encontró nació exactamente ahí. ADR-0069 lo llamó "horizonte
correcto si el vocabulario sigue creciendo": creció (ops 18-24,
update-semantics con tag extra).

## Decisión

`src/transport/wireSchema.ts` — tabla canónica `WIRE_OPS`: para cada op,
opcode + lista ordenada de campos con kind semántico:

- `num` (u8/u16/i32/f32/f64), `str` (str16/str32) — primitivos.
- `entries` — entradas tipadas update-style/update-semantics
  (`sem: bool` activa tag 3=bool).
- `enum8`/`bool8` — string→u8, bool→u8.
- `json` con `shape` que codifica la **guarda del encoder** y la forma
  del decoder: `obj`/`arr` = stringify incondicional; `objOrEmpty`/
  `arrOrEmpty` = guardado por tipo ("" si falta); `arrDefault` =
  `stringify(v ?? [])`.
- `optStr32` — flag u8 + str32 (attach-event payload).
- `transition`, `navState` — subestructuras compartidas (ADR-0032).

Los consumidores derivan mecánicamente:

1. **`format.ts`** — `encodeOp` interpreta la tabla en runtime
   (`writeField` por kind). No hay archivo generado: la tabla ES el
   encoder.
2. **`cli/gen-wire-codec.mjs`** compila a:
   - `dlOps.inc` — cadena `if/else` por op sobre la abstracción `Obj`
     (lectores por engine). Compartida por ambos encoders C++.
   - `DlOpsDecode.kt` — `readOp` del decoder: un `val` por campo en
     secuencia (el orden de lectura es el orden del wire) + ctor de
     `WireOp`.
3. **`ObjQjs`/`ObjJsi`** — adaptadores ~60 líneas cada uno: cómo leer
   props de `JSValueConst`/`jsi::Object` (`isStr/isObj/isArr/i32/num/b/
   s/json/entries/navState/transition`). Es lo único que no se genera:
   es el glue engine-specific, no el vocabulario.
4. **`DlReader`** (extraído de `DlDecoder`) — readers del wire
   compartidos por el decoder generado y el path manual. `readOp`
   delega a `DlOpsDecode.readOp`.

`batch-update` no está en la tabla: es contenedor JS-side que se
expande a hojas — nunca es opcode (igual que antes).

## Alternativas descartadas

- **Codegen total del encoder C++** — cada op leería props con llamadas
  engine concretas emitidas por el generador: duplicaría el glue en el
  artefacto y haría ilegible el include. La abstracción `Obj` deja lo
  generado como vocabulario puro.
- **Tabla binaria + intérprete** en C++ — un `OpDef[]` con kinds
  runtime: correcto pero añade indirección en el camino caliente sin
  ganar nada sobre el `.inc` compilado.
- **Mantener `readOp` manual + fuzz** — ya está: el corpus y el fuzz de
  truncado corren contra el generado vía `DlReader` compartido.

## Verificación

- `test-wire-corpus` (vitest): re-encode byte-exacto del corpus tras la
  migración — 4/4, corpus regenerado idéntico.
- `DlDecoderTest` (JVM): corpus + fuzz de truncado — verde.
- **enc-parity on-device** (emulator-5554, API 35, 2026-10-02):
  `ENC-PARITY PASS bytes=1006 ops=30` en **QuickJS y Hermes** — los dos
  encoders nativos emiten byte-idéntico al encoder TS tabla-driven.
- Paridad: 68/68 (incluye `wire-corpus.js` en ambos engines).

## Consecuencias

- Nueva op wire = una fila en `wireSchema.ts` + `bun run gen:wire-codec`
  + bump `DL_ABI_VERSION` + ADR. Los 4 consumidores no se tocan.
- Los adaptadores `Obj` absorben la asimetría qjs/jsi
  (`ToCString`-cualquiera vs `isString`) igual que los encoders previos.
