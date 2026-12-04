# ADR-0227 — Criptografía SDUI/A2UI v2: RFC 8785 (JCS), Domain Separation, Context Binding, Hash-Chained Frames y transporte CBOR/COSE opcional

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

La auditoría de `src/sdui/sign.ts`, `src/sdui/envelope.ts` y `src/sdui/client.ts` (propuesta `docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md` §2 B3–B4, §4 S1 y S4) identificó cuatro limitaciones estructurales en `SDUI_VERSION 1` / `A2UI_WIRE_VERSION 1` que impiden estandarizar el protocolo entre servidores multi-lenguaje (Go, TS, JS, Rust, Python) y entornos de producción regulados:

1. **Canonicalización no normativa**: `canonicalJson` dependía de `JSON.stringify` + `Object.keys().sort()`, sin normalización explícita de `-0`, rechazo de `NaN`/`Infinity`, omisión de valores `undefined` ni ordenación normativa UTF-16 code units de RFC 8785 (JCS).
2. **Ausencia de separación de dominio y context binding**: `sigPayload` y `a2uiSigPayload` firmaban JSON plano sin prefijo de dominio, sin `aud` (`applicationId`), sin `docId` en SDUI y sin `notBefore`/`tenant`/`sessionId`. Un documento firmado para `doc:"banner"` podía servirse como `doc:"home"` o reproducirse entre aplicaciones que compartan firmante.
3. **Streams A2UI sin integridad de cadena**: aunque ADR-0226 firmaba cada frame con `seq` monótono, un proxy comprometido podía suprimir un parche intermedio `updateDataModel` (`seq=10` seguido de `seq=12`) o empalmar historiales sin violar `12 > 10`.
4. **Sin carril binario determinista**: todo payload viajaba en JSON, exigiendo re-serialización en verificación y mayor tamaño en redes móviles.

## Decisión

1. **Bump de contrato `SDUI_VERSION = 2` y `A2UI_WIRE_VERSION = 2` con soporte explícito de transición `1 | 2`**:
   - `SDUI_SUPPORTED_VERSIONS = [1, 2]` y `A2UI_WIRE_SUPPORTED_VERSIONS = [1, 2]`.
   - `serveEnvelope` negocia `live` cuando `profile.sdui` es soportado y `profile.sdui >= env.sdui` (evitando downgrade silencioso de v2 a clientes v1).
   - `SduiPolicy` incorpora `minSduiVersion?: 1 | 2` y `minA2uiWireVersion?: 1 | 2` (rechaza downgrade con `sdui.version.downgrade` / `sdui.a2ui.version`).
2. **RFC 8785 (JCS) DOM-free (`src/sdui/jcs.ts`) y SHA-256 DOM-free (`src/sdui/hash.ts`)**:
   - `jcsStringify` implementa RFC 8785 estrictamente sin APIs de host (`TextEncoder`, `Buffer`, `BigInt`): ordenación por UTF-16 code units (`compareUtf16`), `-0 → 0`, rechazo de `NaN`/`Infinity` y surrogates huérfanos, escapes mínimos en minúscula (`\u00xx`) y omisión de propiedades `undefined`. `canonicalJson` delega en `jcsStringify`.
   - `sha256Bytes`/`sha256Base64Url`/`sha256Hex` implementan FIPS 180-4 en JS puro compatible con V8, QuickJS-ng y Hermes HBC 99.
3. **Domain Separation (`SIG_DOMAINS`) y Context Binding (`src/sdui/sign.ts`, `src/sdui/envelope.ts`, `src/sdui/client.ts`)**:
   - Prefijos normativos terminados en `\0`:
     - `elur.sdui.envelope.v2\0`
     - `elur.a2ui.frame.v2\0`
     - `elur.action.v1\0`
     - `elur.keyset.v1\0`
     - `elur.delegation.v1\0`
     - `elur.epoch.reset.v1\0`
   - Campos firmados de contexto: `aud`, `docId` (SDUI) / `surfaceId` (A2UI), `tenant`, `sessionId`, `notBefore`, `notAfter`.
   - `SduiPolicy` valida `expectedAud` (`sdui.ctx.aud`), `expectedDocId` / consistencia con `opts.doc` (`sdui.ctx.doc`), `expectedSurfaceId` (`sdui.ctx.surface`), `expectedTenant` (`sdui.ctx.tenant`), `expectedSessionId` (`sdui.ctx.session`) y `notBefore` (`sdui.env.not_yet_valid`).
4. **Hash-Chained Frames en A2UI v2 (`src/sdui/sign.ts`, `src/sdui/client.ts`)**:
   - `SignedA2uiFrame` añade `prevHash?: string | null` y `snapshotHash?: string`, cubiertos por `a2uiSigPayload` en `a2ui >= 2`.
   - `a2uiFrameHash(frame) = sha256Base64Url(a2uiSigPayload(frame))`.
   - `verifyA2uiFrames` exige `prevHash === null` en checkpoints (`append: false`) y `prevHash === lastFrameHash` en parches (`append: true`) cuando `requireHashChain` está activo o `prevHash` está presente; cualquier salto o empalme rechaza con `sdui.a2ui.chain_broken`.
5. **Modo binario opcional CBOR/COSE (`src/sdui/cbor.ts`)**:
   - Codec determinista RFC 8949 §4.2 (`cborEncode`/`cborDecode`) + `COSE_Sign1` Tag 18 EdDSA (`alg: -8`, `external_aad = domain`) bajo media type `application/elur-sdui+cbor`.
6. **Corpus cross-language normativo (`tests/corpus/crypto-v2.json`)**:
   - Vectores reproducibles desde semillas RFC 8032 cubriendo JCS, SHA-256, SDUI v2, hash-chain A2UI v2, Keyset, Delegation, EpochReset, Action PoP y COSE_Sign1 para certificar paridad entre TS, Go, Kotlin y C++.

## Consecuencias

- `SDUI_VERSION` sube de `1` a `2`; `IR_VERSION`, `DL_ABI_VERSION` y `NATIVE_ABI_VERSION` permanecen intactos.
- Los envelopes y frames v1 siguen siendo verificables en modo legado cuando la política no exige `minSduiVersion: 2`; todo proyecto nuevo y flujo endurecido opera en v2 con domain separation, context binding y hash-chaining.
