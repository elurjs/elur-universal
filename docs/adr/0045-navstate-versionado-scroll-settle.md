# ADR-0045 — NavStatePayload versionado y restauración de scroll settle-aware

## Estado

Aceptado — 2026-09-20.

## Contexto

La auditoría (§11, V10) encontró cuatro defectos en el estado de
navegación:

- **`SSRNavPayload` sin versión**: el payload que el SSR siembra en
  `__ELUR_NAV__` no declaraba `NAV_STATE_VERSION`; un payload de otra
  versión se re-ensembraba sin validación.
- **Restore pre-settle**: el scroll del destino se restauraba un rAF
  tras el commit del router — pero con montaje asíncrono (importer /
  loader de entry) la pantalla aún no existe en ese frame: se buscaban
  scrollers ausentes y la posición se perdía.
- **rAFs huérfanos en dispose**: el rAF de captura de scroll podía
  correr tras `dispose()`, escribiendo `history.state` de un adapter
  muerto.
- **Identidad frágil del scroller**: el estado de scroll se guardaba
  por `data-elur-id` numérico — que puede cambiar en un remount; el
  `data-elur-name` de autoría es la identidad estable cuando existe.

## Decisión

1. **`SSRNavPayload.v` obligatorio** — `resolveSSR` y
   `renderUniversalBody` emiten `v: NAV_STATE_VERSION` (= 1, primera
   versión del contrato versionado). `hydrateUniversal` y
   `parseNavPayload` rechazan payloads con `v` ausente o distinto:
   degradan a mount fresco — nunca re-ensembran estado de otro
   formato. Payloads legados sin `v` son incompatibles por omisión.

2. **`WebHistoryOptions.deferRestore`** — el timing de restauración lo
   decide el host: default un rAF (applier síncrono por rAF); con
   montaje asíncrono el hydrate lo ata a
   `host.settled().then(rAF)` — el scroll se restaura cuando la
   pantalla destino está aplicada, no solo commiteada en el router.

3. **`disposed` + cancelación de rAFs** — `dispose()` cancela los rAFs
   de captura y restauración pendientes; el handler de scroll además
   hace no-op si `disposed`. Ningún frame en vuelo toca el estado de
   un adapter cerrado.

4. **`scrollKeyOf` por nombre de autoría** — la clave del scroller es
   `data-elur-name` cuando existe (sobrevive remounts), con
   `data-elur-id` como fallback para scroller anónimos. El selector de
   restore acepta ambos.

## Consecuencias

- Cambio de contrato: `SSRNavPayload` gana el campo `v` — la primera
  versión numerada (`NAV_STATE_VERSION = 1`). Payloads viejos sin `v`
  ya no se aceptan: degradan a render fresco (seguro, sin error).
- El restore de scroll funciona con pantallas asíncronas — caso real
  de entries con loader/importer.
- La captura/restore sobrevive a remounts cuando el autor nombró el
  scroller; los anónimos conservan el comportamiento anterior.

## Referencias

- Auditoría §11, hallazgo V10.
- `src/adapters/web-history.ts` — `deferRestore`, `scrollKeyOf`,
  cancelación en dispose.
- `src/adapters/ssr-resolver.ts` — `v` en payload + validación.
- `src/ssr/render-page.ts` — `v` en `renderUniversalBody`.
- `src/backends/web/hydrate.ts` — validación de `v` + deferRestore
  settle-aware.
- `tests/unit/test-web-adapters.test.ts` — dispose cancela rAF,
  scroller por nombre, restore tras settle.
- `tests/unit/test-ssr-resolver.test.ts` — fixture con `v`.
