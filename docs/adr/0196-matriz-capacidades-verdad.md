# ADR-0196 — Matriz de capacidades honesta y deuda de paridad nativa

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`PROPS_CAPABILITY` y `EVENTS_CAPABILITY` declaraban `exact` en los tres
backends para capacidades que solo estaban implementadas en web (o en
ninguno). El validador SDUI (`validateEnvelope` con `platform`) y
`strictProps` usan esa matriz: un documento podía validar `maxLines`,
`refreshing` o `pinch` y el host los ignoraba en silencio — el fallo que
ADR-0086/0145 prohíben.

La deuda real verificada a 2026-11-13:

- 15 props de texto/lista/image solo web: `maxLines`, `textOverflow`,
  `selectable`, `multiline`, `rows`, `readOnly`, `autoCapitalize`,
  `spellcheck`, `variant`, `horizontal`, `scrollLeft`, `paging`,
  `inverted`, `columns`, `fallbackSrc`.
- `refreshing` y `endReachedThreshold` sin implementación en ningún
  backend.
- `safeArea` y `keyboardAvoiding` tienen lógica en el reconciliador,
  pero dependen de `windowInsets`, que ningún host actualiza (padding 0).
- Eventos `refresh`, `endReached`, `load`, `error`, `pinch` sin emisor
  en ningún backend.

## Decisión

1. La matriz refleja el **backend real**, no la intención:
   - Las 15 props web-only pasan a `web:"exact", android:"no",
     linux:"no"` con ficha `aproximacion` y nota de deuda.
   - `refreshing`/`endReachedThreshold` pasan a `no/no/no` (vocabulario
     declarado sin implementación; no es divergencia).
   - `safeArea`/`keyboardAvoiding` pasan a `approx` en los tres con
     ficha, porque el wiring de insets no existe.
   - Los 5 eventos pasan a `no/no/no` (vocabulario declarado sin
     emisor); `error` deja de contar como exacto por el listener interno
     de `fallbackSrc`.
2. El presupuesto global de divergencias sube de 25 a **42**
   aproximaciones (17 fichas nuevas) con este ADR como justificación
   única. La deuda se cierra en P1.1 (implementación nativa); cada prop
   implementada baja el contador y el presupuesto.
3. Gate de verdad: `tests/unit/test-capability-truth.test.ts` mantiene
   un set explícito `VERIFIED_EXACT` de props/eventos con evidencia
   (implementación + test/TCK). Una entrada `exact` fuera del set falla
   el test; promover una capacidad exige añadirla al set y su evidencia.
4. `strictProps` y `validateEnvelope` vuelven a ser fail-closed para
   estas capacidades: en un perfil nativo las rechazan con diagnóstico
   en vez de aceptarlas y perderlas.

## Alternativas descartadas

- **Implementar las 19 props ahora** — correcto a medio plazo, pero
  exige tocar dos hosts, tests JVM/GTK y TCK; se hace en P1.1. La
  matriz no puede seguir mintiendo mientras tanto.
- **Un shim `implementedIn` separado de los niveles** — dos fuentes de
  verdad que se desincronizan; los niveles ya son la fuente.
- **Bajar el budget sin tocar los niveles** — el gate seguiría ciego.

## Consecuencias

- `docs/doc-data.json` y las tablas §4.3/§4.4 cambian a `no`/`approx`;
  `check-doc-sync` se regenera.
- `isPortableProp` devuelve `false` para las props nativas pendientes;
  `strictProps` las elimina con warn en builds embebidos (comportamiento
  honesto) y el gateway las rechaza en perfiles nativos.
- El contador de divergencias sube a 42; el ADR fija la dirección
  (solo puede bajar) y la lista de cierre P1.1.

## Verificación

- `bun cli/check-divergences.mjs` → 42/42 aproximaciones, 0 errores.
- `bun run test -- tests/unit/test-divergences.test.ts tests/unit/test-capability-truth.test.ts`
  → verde.
- `bun cli/gen-doc-data.mjs --check` y `bun cli/check-doc-sync.mjs --check`
  → verdes tras regenerar.

## Actualización 2026-11-13

ADR-0201 (texto/input fase 1) y ADR-0204 (`load`/`error`/`fallbackSrc`)
implementan parte de la deuda. El budget sube **42 → 44** por las dos
entradas de evento (antes `no/no/no`, no divergentes) que quedan
`web/Linux exact` + `android approx` hasta la verificación on-device.
No es una regresión de la regla: la deuda se declara, no se oculta.
