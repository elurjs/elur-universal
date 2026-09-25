# ADR-0069 — Schema de wire cerrado y corpus común de codecs (U15)

**Estado**: aceptado · **Fecha**: 2025-09-24 · **Cierra**: U15

## Contexto

La auditoría (§12.3-U15) encontró que el vocabulario del wire se define
a mano en cuatro consumidores independientes:

- `src/transport/format.ts` — `DisplayOp`, `OpCode`, encoder + header.
- `targets/android/.../dlEncoderQjs.cpp` — encoder QuickJS + `countOpsQjs`.
- `targets/android/.../dlEncoderJsi.cpp` — encoder JSI + `countOpsJsi`.
- `ElurRenderer.applyDisplayListBinary` — decoder Kotlin inline.

Derivas concretas encontradas:

1. **Bug real**: `countOpsQjs`/`countOpsJsi` contaban un `batch-update`
   por su largo inmediato (`inner.length`), mientras `encodeOp`
   **descendía recursivamente** y `countExpandedOps` (TS) contaba hojas.
   Un batch anidado declaraba `opCount` menor que las ops emitidas →
   stream desalineado: el decoder leía la cola de una op como opcode del
   siguiente. El corpus on-device (`enc-parity`) no cubría batches
   anidados ni las 5 ops de lista nativa, así que la divergencia nunca
   se ejercitó.
2. `EventDataMap.press` no declaraba `key` (el payload `{"key"}` del
   attach ya viajaba por el wire — ADR-0054) ni `scroll` declaraba `ty`
   (target de fling) ni `node` (scroll-view emisor). Los handlers leían
   campos que el tipo negaba.
3. El decoder Kotlin nunca se ejecutaba en tests: la validación
   estructural (R3.8) y el apply vivían inline en `ElurRenderer`, que
   exige Views — sin JVM ni corpus compartido.
4. La tabla de payloads del header de `format.ts` no documentaba los
   opcodes 18-22 (lista nativa, ABI v6-v8).

## Decisión

### Corrección de la divergencia (bug)

`countOpsQjs` y `countOpsJsi` ahora descienden recursivamente por
`batch-update`, espejo exacto de `countExpandedOps`: el contenedor no
viaja al wire; cada hoja anidada cuenta 1. Sin cambio de wire — el
encoder ya emitía las hojas; solo el contador mentía. No hay bump de
`DL_ABI_VERSION`: el byte-stream correcto es el que el decoder siempre
esperó (la auditoría advierte explícitamente que no se bumpee el ABI por
un bug interno de implementación).

### Decoder como unidad testeable (`DlDecoder.kt`)

`applyDisplayListBinary` se parte en dos fases físicas:

1. `DlDecoder.decode(data) → DecodedFrame` — parser puro (ByteBuffer,
   sin Views, sin estado del renderer): valida magic/abi, longitudes
   str16/str32 contra `remaining`, opcode conocido, `opCount` exacto,
   tags de update-style, y **parsea los payloads JSON en decode**
   (update-props, platform-view, template, items, fields, removed) —
   un JSON malformado rechaza el frame entero antes de tocar una view.
2. `applyBinaryNow` itera `List<WireOp>` (sealed class con campos ya
   tipados) — el apply no lee bytes.

Esto sustituye la validación dos-pasadas mark/reset (R3.8) por una
pasada única que produce los ops: mismo invariante (cero apply parcial),
menos recorrido, y el decoder ejecutable en JVM tests. Las firmas de
`ElurListView` (`setTemplate`/`setItems`/`splice`/`updateItem`) reciben
JSON ya parseado — el doble parseo validar+aplicar queda eliminado.

### Corpus común (`tests/wire/corpus.json`)

`cli/gen-wire-corpus.mjs` emite el corpus desde el encoder TS de
referencia: por caso, las ops de autoría, el `hex` del stream y
`expected` (ops canónicas decodificadas: batch expandido, defaults
materializados — `continuous`, `payload:null`, `items:[]`,
`removed:[]`, `transition` como u8). Cubre los 23 opcodes, batches
anidados y vacíos, Unicode (texto, fields de fila, keys), payloads de
fila template con binds, y todos los payloads JSON.

Consumidores del mismo archivo:

- `DlDecoderTest` (JVM): `corpus.json` en test resources (sourceSet
  `test` apunta a `tests/wire`); decodifica cada `hex` y compara op a op
  contra `expected` vía `JSONObject.similar`. Fuzz: toda truncación del
  frame válido falla, magic/abi corruptos, `opCount` inconsistente en
  ambos sentidos, opcode desconocido, `str16 len=0xFFFF`, JSON
  malformado → todo `IllegalArgumentException`, ningún frame a medias.
- `test-wire-corpus.test.ts` (vitest): re-encode de cada caso → hex
  idéntico (drift encoder↔corpus = fallo); `opCount` del header ==
  `expected.length`; batch anidado cuenta hojas.
- `enc-parity.ts` (on-device): el set extendido — 5 ops de lista nativa,
  reset-node, batch anidado, Unicode en fields — comparado byte a byte
  contra `ElurBridge.encodeOps` en QuickJS **y** Hermes.

### Vocabulario de eventos

`EventDataMap.press` gana `key?: string` (payload del attach de fila,
ADR-0054) y `scroll` gana `ty?: number` (target Y en ticks de fling) y
`node?: number` (scroll-view emisor). Cambio **aditivo sobre datos que
ya viajaban** — la forma del envelope `{v,event,origin,ts,data}` no
cambia, `EVENT_CONTRACT_VERSION` se queda en 1: bump de versión es para
cambios de identidad/shape, no para declarar campos opcionales que el
host ya enviaba.

### Alternativas descartadas

- **Codegen completo** (schema JSON → encoders TS/C++/Kotlin +
  decoder): es el horizonte correcto si el vocabulario sigue creciendo,
  pero sobredimensionado hoy — el corpus común ya detecta toda
  divergencia en CI/on-device, y un generador nuevo sería otro
  consumidor a mantener. La tabla canónica vive en `format.ts`
  (comentario de payloads completo) + `DlDecoder.kt` (mirror verificado
  por el corpus).
- **Validación referencial** (update-* sobre ids inexistentes rechaza el
  frame): requiere que el decoder conozca el set de ids vivos — acoplaría
  el parser puro al estado del renderer. Hoy un id colgado es no-op en
  apply; endurecerlo es un cambio de semántica de fallo que merece ADR
  propio si se decide.

## Consecuencias

- El bug de `opCount` con batch anidado queda corregido en ambos
  encoders nativos y cubierto por el corpus en las tres implementaciones
  (TS re-encode, JVM decode, on-device byte-parity).
- Ningún cambio de wire → `DL_ABI_VERSION` sigue en 8.
- `tests/wire/corpus.json` es artefacto trackeado: se regenera con
  `bun run gen:wire-corpus` y su drift falla en vitest.
- Verificado: `ENC-PARITY PASS bytes=1006 ops=30` en QuickJS y Hermes
  on-device; `DlDecoderTest` 7/7; feed de 600 items renderiza por el
  decoder refactorizado.
