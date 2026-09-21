# ADR-0050 — update-style tipado en el Display List (ABI v5)

## Estado

Aceptado — 2026-09-21.

## Contexto

La auditoría (§11, V12) señaló que el carril binario seguía pagando
JSON por dentro: `update-style` llevaba `str32(JSON.stringify(style))`
y el decoder Kotlin hacía `JSONObject(styleJson)` **por cada op** — el
camino caliente (scroll/animación emite update-style por frame) parseaba
un documento JSON completo para leer 2-3 claves planas.

Los valores de `Style` son por contrato planos: `number | string | null`.
Nada anidado — una tabla tipada es suficiente y elimina el parser.

## Decisión

ABI v5 — el payload de `update-style` pasa de JSON embebido a entradas
tipadas:

```
3  update-style   i32 id · i32 count · entry[count]
                  entry = str16 key · u8 tag · payload:
                    tag 0 → f64 big-endian
                    tag 1 → str16 value
                    tag 2 → null  (retira la clave — ADR-0038: las
                            transforms usan null para retirar partes)
```

`update-props`, `create-platform-view` y `update-platform-view-props`
siguen con `str32(JSON)` — sus payloads son arbitrarios/anidados
(`tabs`, `draw`, `selection`) y un mini-formato propio para JSON no se
justifica a la escala medida.

## Implementación

- `src/transport/format.ts` — encoder JS emite entradas tipadas;
  `DL_ABI_VERSION = 5`.
- `dlEncoderQjs.cpp` — `JS_GetOwnPropertyNames` + tag por tipo de valor.
- `dlEncoderJsi.cpp` — `getPropertyNames` + mismo layout.
- `ElurRenderer.kt` — decoder lee `count` + entradas directo a
  `styleMap` (tag 2 → `JSONObject.NULL`, conserva la semántica de
  retirada); `validateOps` camina el nuevo layout; `DL_ABI_VERSION = 5`.
- `dlEncoder.h` — `f64()` big-endian + bump compartido.

Los tres encoders y el decoder quedan byte-compatibles entre sí;
`test-abi-consistency.test.ts` (V01) vigila la triple fuente.

## Consecuencias

- Cero `JSON.parse` por update-style en el decoder Android — el hot
  path binario deja de parsear documentos.
- Un frame v4 con JSON embebido es rechazado ruidoso por el decoder
  (`abiVersion != 5`) — nunca degradado a medio parsear.
- `enc-parity` on-device sigue siendo la verificación de que los tres
  encoders emiten idéntico — pendiente de correr en dispositivo.

## Referencias

- Auditoría §11, hallazgo V12.
- `tests/parity/transport-encode.js` — aserciones byte a byte del
  formato tipado en ambos engines.
- `tests/unit/test-transport-encode.test.ts` — round-trip con num,
  str y null.
