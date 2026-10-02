# ADR-0106 — Observabilidad de módulos: traza, `elur debug`, codec binario, `dev --json`

Estado: implementado — 2026-10-01.

## Contexto

ADR-0097 difería el tooling de módulos (debugger, codec binario, logs
estructurados) "hasta el primer caso real". La sesión pidió cerrar los
frentes 2.2–2.4 completos.

## Decisión

### Traza de módulos (`src/native/trace.ts`)

Buffer acotado en memoria (ring de eventos, capacidad configurable) que
captura todo el tráfico `callCommand`/`cancelCommand` + replies +
eventos, con `callId`, `module`, `command`, latencia ms y fase.
DOM-free — corre en el engine embebido sin tocar DOM.

- API: `moduleTrace.start()/.stop()/.drain()/.export()` —
  `export()` devuelve NDJSON (una línea por evento).
- `createModuleRuntime` cablea la traza cuando está activa — coste cero
  apagada (guard en invoke/dispatch).
- Cobertura: `tests/unit/test-module-trace.test.ts`.

### `elur debug` (`cli/debug.mjs`)

- `--trace` streamea logcat filtrado a `ElurTrace`/`ElurModule`
  (spawn con timeout, no bloquea indefinido).
- Sin flags imprime los puntos de anclaje (dónde se lee la traza en
  runtime, cómo exportarla).

### Codec binario opt-in (`src/native/binaryCodec.ts` + `BinaryCodec.kt`)

Negociado por capability `elur.binary-codec` en el handshake (el def la
declara; el host anuncia `binaryCodec` en `hello.capabilities`). JSON
sigue siendo el fallback universal — un host sin la capability nunca
recibe payload binario.

Wire: **payload por la región ring CESM** (ADR-0105) + marcador
`{"$bin":"<region>","len":N}` en el canal de Commands — el JSON viaja
por `callCommand` como siempre, los bytes serializados van por el ring
(compartido engine↔host, sin JNI por byte). Request-scoped: el host
responde binario solo a llamadas que entraron binarias.

Formato LE: tag u8 + payload — `0x00 null · 0x01 false · 0x02 true ·
0x03 f64 (8B IEEE754) · 0x04 str(u32+utf8) · 0x05 array(u32 n) ·
0x06 obj(u32 n, u16 klen+key+val)`. Cobertura IEEE-754 completa:
normales, subnormales, ±0, ±∞, NaN — sin DataView (prohibido embebido).

- Android decodifica en `ModuleRegistry.kt` + `BinaryCodec.kt` (espejo
  del TS — mismo spec); el renderer anuncia `binaryCodec`.
- `ctl cesm.create` crea regiones bajo demanda — el codec solicita su
  ring en el primer invoke binario si el módulo no declaró una.
- Cobertura: `tests/unit/test-binary-codec.test.ts` (23 asserts con
  edge cases IEEE-754).

### `elur dev --json` (`cli/dev.mjs`)

`--json` convierte la salida a NDJSON estructurado — una línea por
evento: `{"ts","ev","target","app","ok","ms",…}`. Eventos:
`dev.start`/`dev.build.start`/`dev.build.end` (con duración)/
`dev.watch`. stdout queda limpio para consumo por tooling; sin el flag
se conserva la salida humana.

## Alternativas descartadas

- Codec MessagePack/CBOR: ninguno es DOM-free ni está vendored —
  el codec propio es ~200 LOC y el framing lo controla el contrato.
- Trace como módulo nativo `elur.trace`: circular (depurar módulos
  desde el canal de módulos) — la traza vive al nivel del runtime.

## Estado de cada pieza

Todas implementadas y cubiertas por tests.

**Verificado on-device 2026-10-02** (emulator-5554, quickjs, cesm on):
`elur.tck` declara `binaryCodec` (región `tck.bin`, 8192B) — la corrida
`elurTckModules` ejercita el codec real: `cesm.create` crea ambos rings
vía `CesmIo` (provider perezoso sobre `JsBridge.cesmCreateRing`),
`echo`/`fail`/`emitTick`/`emitFrame` viajan `{$bin:tck.bin,len}` y las
replies vuelven `{$bin:tck.bin/out,len}` decodificadas por el runtime.
`TCK-END passed=16` incluye el check "codec binario: echo viajó por
{$bin} marker" (observable en `rt.trace()`).

Hallazgo medido (parity harness, qjs+hermes): para el payload del
harness el codec ocupa 102B frente a 81B de JSON — el formato plano
tagged no encoge payloads pequeños; su valor es evitar el doble
serialize/parse UTF-8 y el string intermedio en el bridge, no el
tamaño del wire. Fallback JSON verificado por backpressure de ring.

**Fix asociado (cancel temprano):** `codecInvoke().cancel()` llamado
antes de que resolviera `ensureCodecRegions` se perdía (`inner` null →
no-op) — el invoke quedaba pendiente para siempre (detectado on-device
con `slow`). Ahora un gate `early` rechaza `cancelled` de inmediato y el
flag corta la cadena antes de emitir el wire — el comando jamás llega
al host. Cobertura: `tests/unit/test-binary-codec.test.ts` (26 asserts
incl. runtime path: wire, cancel temprano, fallback CESM-ausente) y
`tests/parity/binary-codec.js` (11 asserts, host simulado CESM en ambos
engines).
