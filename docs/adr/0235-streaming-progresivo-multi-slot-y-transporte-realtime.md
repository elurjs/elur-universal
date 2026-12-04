# ADR-0235 — Streaming Progresivo Autenticado (Token-to-UI), `<surface-slot>` Multi-Agente, Transporte Realtime Nativo y Modo Offline-First

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

Para operar UI generada por IA en producción móvil y desktop se requieren cuatro capacidades complementarias ausentes en el shell de una sola superficie con polling de 400 ms:

1. **Streaming progresivo autenticado (A2)**: renderizar un esqueleto en <300 ms e hidratar progresivamente sin perder verificación Ed25519 ni causar *layout shift*.
2. **Composición multi-superficie / multi-agente (A6)**: montar N regiones independientes con políticas, firmantes, grants y *error boundaries* aislados.
3. **Transporte realtime nativo (A7)**: eliminar el polling de 400 ms con un contrato de módulo nativo `"realtime"` (SSE/WS multiplexado + `Last-Event-ID` + backoff exponencial con jitter + degradación automática).
4. **Resiliencia Offline-First (A7)**: caché firmada respetando `notAfter` y cola durable de acciones firmadas con PoP.

## Decisión

1. **Streaming Progresivo Autenticado (`src/sdui/streaming.ts`)**:
   - `skeletonComponent` declara placeholders con `pending: true` y altura mínima reservada.
   - `createProgressiveFramer` convierte chunks incrementales (`emitSkeleton`, `emitComponentsChunk`, `emitDataChunk`) en micro-frames `SignedA2uiFrame` v2 encadenados por `prevHash` y firmados con `SduiSigner`.
2. **Multi-Superficie `<surface-slot>` (`src/sdui/surfaceSlot.ts`)**:
   - `createSurfaceSlot` aísla por región su `SduiPolicy`, `SeqStore`/`EpochSeqStore`, `TrustPolicy`, `CatalogRegistry` y `onError` (un fallo de firma en un slot jamás afecta a los demás).
   - `createSurfaceHost` multiplexa N slots sobre una única conexión SSE/WS enrutando por `surfaceId`/`doc`.
3. **Transporte Realtime Nativo (`src/sdui/realtimeModule.ts`)**:
   - Declara `realtimeModuleDef` (`REALTIME_MODULE = "realtime"`, comandos `open`/`close`, eventos `message`/`error`/`closed` sobre el bus de módulos ADR-0076) y `createRealtimeClient` con preferencia `native-sse → web-sse → poll-fallback` y `computeBackoffMs`.
4. **Offline-First (`src/sdui/offlineCache.ts`)**:
   - `createSduiCacheStore` almacena envelopes y checkpoints A2UI sobre `SeqKv`, expirando automáticamente cualquier entrada con `now > notAfter`.
   - `createActionOutbox` mantiene una cola durable FIFO de `SignedClientAction` PoP y las sincroniza al reconectar (`flush`).

## Consecuencias

- Todo el runtime de Fase 3 permanece DOM-free (verificado en QuickJS-ng y compatible con Hermes HBC 99) sin romper `IR_VERSION` ni `DL_ABI_VERSION`.
