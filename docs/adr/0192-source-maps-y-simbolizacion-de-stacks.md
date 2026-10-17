# ADR-0192 — Source maps y simbolización de stacks de producción

Fecha: 2026-10-16 · Estado: aceptado

## Contexto

Los tres formatos de bundle tenían diagnósticos asimétricos:

- **Source JS** (dev loop, `appAsset` custom): stacks completos
  `archivo.js:L:C` sobre el bundle generado — ya legible.
- **`.hbc`** (`hermesc -emit-binary -O`): debug positions embebidas en
  el bytecode apuntan al `.es5.js` de entrada — sin mapa emitido, un
  stack reportaba `elurApp.es5.js:5870:30`, posición que solo tiene
  sentido dentro del lowering.
- **`.qjsc`** (`qjsc -b -C -s -s`): el doble `-s` quitaba source **y**
  debug info — los stacks salían sin línea ni columna, irrecuperables
  offline (un blob stripped no lleva posiciones que mapear).

Ninguno de los motores lleva debugger adjuntable en esta integración:
QuickJS-ng no tiene inspector cableado en el bridge; la AAR
`hermesvm` release se consume sin transport CDP (el protocolo existe
en Hermes pero no hay canal expuesto — conectarlo requeriría un build
del engine con inspector + socket, deuda documentada). El diagnóstico
de producción es stacks + `console.*` + `ElurMetrics`.

## Decisión

### Emisión de mapas

- `gen-es5` emite `<bundle>.es5.js.map` (Babel `sourceMaps:true`). El
  wrapper IIFE del paso desplaza el código una línea — se compensa
  añadiendo un `;` inicial en `mappings` (una línea generada vacía al
  inicio): las posiciones del mapa quedan en las coordenadas del
  archivo emitido, que son las que viajan en los stacks.
- `gen-hbc` emite `<bundle>.es5.hbc.map` vía `-output-source-map`:
  posiciones que el HBC reporta → posiciones del `.es5.js` de entrada.
  El flag `-source-map` existe pero **no compone** con el map del paso
  es5 (verificado: `sources` del map emitido sigue listando el
  `.es5.js`) — la cadena completa se resuelve en dos saltos.
- `gen-qjsc` pasa de `-s -s` a `-s` único: quita el source embebido
  pero **conserva** pc2line + nombres → los stacks de producción
  llegan `file.es5.js:L:C` y simbolizan por el map del es5. Coste
  medido: +36 KB en el bundle grande (284 KB vs 248 KB — sigue ~4 %
  bajo el `.hbc` equivalente; el doble `-s` ahorraba ~12 % más a
  cambio de dejar stacks irrecuperables).

Los `.map` son artefactos de diagnóstico locales: `generated/` está
gitignored y el staging de assets solo copia
`/^elur.*\.(js|hbc|qjsc)$/` — nunca entran al APK.

### `cli/symbolicate.mjs`

Reescribe frames `file:L:C` de logcat/stderr (formatos `at fn
(path:L:C)`, `at path:L:C`, `fn@path:L:C`) a posiciones del source
original. Cadena de saltos hasta punto fijo (máx 4): para `X.es5.js`
prueba `X.es5.hbc.map` y luego `X.es5.js.map`; un hit que aterriza en
otro archivo con mapa propio continúa; un hit identidad se descarta y
se prueba el siguiente candidato (los mapas degenerados no crean
bucles).

`cli/lib-vlq.mjs` — codec VLQ base64 + decode de `mappings` + lookup
binario. Sin dependencias (la alternativa `@jridgewell/trace-mapping`
solo está transitiva — no es dep declarada) y ~80 líneas auditables;
spec v3 solamente, indexed maps (`sections`) rechazados explícito.

Además `gen-hbc` invoca hermesc con `cwd`+basename: el path del input
se graba en el HBC como sourceURL — un path absoluto del builder
acabaría en los stacks de producción.

### Lo que NO hay (evaluación honesta del debugger)

No existe depurador JS adjuntable en ningún host de este repo:

- QuickJS-ng: sin inspector en la integración.
- Hermes: el inspector CDP existe en el engine pero la AAR release se
  consume sin transport — adjuntarlo exige build del engine con
  `HERMES_ENABLE_DEBUGGER` + wiring de socket en el bridge (no está;
  es la línea honesta de deuda si hace falta step-debugging real).
- `debugger` statement: no-op en ambos carriles.

Lo que sí queda con este ADR: stacks legibles end-to-end en los tres
formatos (source ya lo era; `.qjsc` recupera `file:L:C` con `-s`;
`.hbc` simboliza por cadena), `console.*` → logcat/stderr, métricas
estructuradas (ADR-0191) y `Error.stack` preservado en los caminos de
excepción existentes.

## Verificación

- Cadena real medida: `qjs generated/elurApp.es5.js` produce
  `at <anonymous> (generated/elurApp.es5.js:5870:30)` →
  `symbolicate.mjs` lo reescribe a `elurApp.js:4836:29` (posición del
  bundle original — `signal("light")` del mount).
- `tests/unit/test-symbolicate.test.ts` — 7 tests: codec VLQ sobre
  maps escritos a mano, lookup con límites de segmento, cadena
  identidad→es5→original, y resolución contra el map **real** de
  `generated/elurApp.es5.js.map`.
- `bun run gen:es5|hbc|qjsc` regeneran los 47 bundles con los mapas
  nuevos; el map de `.hbc` queda con sourceURL basename (sin paths
  del builder).

## Consecuencias

Sin cambio de contrato ni ABI: son flags de toolchain + artefactos de
diagnóstico. El único coste de producto es +36 KB del `.qjsc` por el
debug info conservado — trade-off documentado arriba; si algún día el
tamaño manda, la opción `-s -s` queda comentada en `gen-qjsc.mjs` con
su precio (stacks irrecuperables).
