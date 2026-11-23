# ADR-0108 — Semántica (a11y) como op dedicada del Display List

Estado: implementado — 2026-10-01. DL_ABI_VERSION 8 → 9.

## Contexto

La accesibilidad viajaba dentro de `update-props` mezclada con el saco
de props arbitrarias — "a11y obligatoria por diseño" (D6 v5) era una
promesa sin contrato: cada backend cribaba `label`/`accessible` inline
y no había vocabulario canónico ni certificación de materialización.

## Decisión

### Op `update-semantics` — opcode 24

```
u8 opcode · i32 id · i32 count · entry[count]
entry = str16 key · u8 tag · payload
  tag 0 → f64   1 → str16   2 → null (retira la clave)   3 → u8 bool
```

El reconciler **separa** las claves del vocabulario semántico del resto
de props en el punto de emisión — `update-props` ya no las lleva
(estáticas y signal-bound igual: el effect emite `update-semantics`).

### Vocabulario normativo — `src/ir/semantics.ts`

`SEMANTIC_PROPS` = la fuente de verdad; cada clave declara su
materialización por plataforma:

| Clave | Web | Android |
| --- | --- | --- |
| `label` | img→`alt`, resto→`aria-label` | `View.contentDescription` |
| `accessible` | `false`→`aria-hidden` | `IMPORTANT_FOR_ACCESSIBILITY_NO` |
| `role` | attr `role` | `AccessibilityNodeInfoCompat.roleDescription` |
| `live` | `aria-live` | `View.accessibilityLiveRegion` |

`isSemanticProp(k)` + `SEMANTICS_VERSION=1`. Los platform-views se
excluyen del split — su vocabulario lo define el módulo (ADR-0080).

### T4 — carril TCK (`tests/tck/entry.ts`)

Certifica: cobertura de la tabla (toda clave declara ambos backends),
`isSemanticProp` sobre el set, `liveRegionValue`, el ABI vigente en el
header del stream y el opcode 24 presente — 27/27 PASS en QuickJS-ng
y Hermes.

### Cadena completa

Reconciler (split) → `format.ts` encode → encoders nativos QJS/JSI
(byte-parity) → `DlDecoder.kt` (`WireOp.UpdateSemantics`) →
`ElurRenderer.applySemantics` → View. Web: `backends/web` → aria-*/alt;
SSR: `html-applicator` (misma materialización en el markup).

`tests/wire/corpus.json` (abi=9, caso `semantics`) ancla JS encoder ↔
decoder JVM (`DlDecoderTest`) byte-exacto.

## Alternativas descartadas

- Mantener a11y en `update-props` + doc: la semántica seguiría siendo
  prop invisible para el TCK — no hay manera de certificar cobertura.
- Op por clave (`set-accessible`, …): un op por prop inflaría el
  stream; el mapa tipado por clave es más compacto y extensible.

## Diferidos

`state` (checked/disabled/selected estructurado), `hint`
(placeholder-describedBy), focus management declarativo — vocabulario
propio pendiente, no forzado dentro de `role`/`live`.
