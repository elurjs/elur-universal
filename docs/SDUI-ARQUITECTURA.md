# Arquitectura código + superficie SDUI/A2UI (v2 · `0.3.x`)

Cómo conviven código TypeScript compilado, superficies server-driven firmadas y servidores multi-lenguaje (Go / TypeScript / JavaScript) en Elur Universal. Verificado contra `SDUI_VERSION 2`, `A2UI_WIRE_VERSION 2`, `SDUI_GATEWAY_VERSION 1` (ADR-0227..0238).

## 1. El modelo: shell compilado + N regiones vivas (`<surface-slot>`)

El shell (`src/entry.ts`, `src/app.ts`) es TypeScript compilado: chrome, navegación, verificación criptográfica, políticas por superficie y lógica de negocio. Dentro de él conviven una o múltiples regiones vivas aisladas mediante `createSurfaceHost()` + `createSurfaceSlot()` (`src/sdui/surfaceSlot.ts`), cada una con su propia política (`trustedSigners`, `grants` acotados, `SeqStore` durable independiente y `fallback` compilado):

```ts
const host = createSurfaceHost();
const promoSlot = host.register({ id: "nav-promo", policy: promoPolicy, fallback: defaultPromo });
const copilotSlot = host.register({ id: "copilot", policy: copilotPolicy, fallback: loadingView });
```

Un error o rechazo de firma en un slot nunca afecta al resto de la pantalla.

## 2. Los dos carriles vivos y streaming progresivo

- **SDUI v2 (`fetchServed` + `materializeServed`)**: documento completo firmado con RFC 8785 (JCS), domain separation (`elur.sdui.envelope.v2\0`) y context binding (`aud`, `docId`, `tenant`, `sessionId`, `notBefore`/`notAfter`).
- **A2UI v1.0 (`mountA2uiSurface` + `verifyA2uiFrames`)**: frames incrementales encadenados criptográficamente (`prevHash` + `snapshotHash`, `elur.a2ui.frame.v2\0`):
  - `createSurface` / `updateComponents`: remount estructural (soporta `skeletonComponent` y streaming progresivo token-a-UI con `createProgressiveFramer`).
  - `updateDataModel` (`append: true`): parche **O(1)** in-place sobre signals sin perder foco ni scroll.
  - **RPC bidireccional sin `eval`**: `callAgentFunction` ↔ `agentFunctionResponse` (`/rpc/agent`) y `callRendererFunction` ↔ `rendererFunctionResponse` (`/rpc/response`), protegido por `SignerGrants.rendererFunctions`.

## 3. Seguridad de grado producción (ADR-0227..0229, 0236)

1. **Separación Control Plane / Data Plane**: el Data Plane (`/serve`, `/poll`, `/stream`) nunca necesita la llave privada; el Control Plane (`/publish`, `/actions`, `/admin/*`, `/mcp`, `/interop/ag-ui`) exige `Bearer` o **RFC 9421 HTTP Message Signatures** (`--dev-autosign` solo en desarrollo local `127.0.0.1`).
2. **Cadena de confianza y revocación sin redeploy**: `Root Key (offline/KMS) → SignedKeyset (TUF M-of-N) → DelegationToken (UCAN efímero)` con intersección estricta `clientPolicy.grants ∩ delegatedGrants`.
3. **Anti-rollback irrompible**: nunca se reinicia `seqStore` por metadatos sin firma; el cliente usa `kvEpochSeqStore` durable y solo acepta un **`SignedEpochReset`** firmado por la Root Key (`elur sdui reset-epoch`).
4. **Canal de retorno cliente → agente (`POST /action`)**: firmado con **Proof-of-Possession (PoP)** por dispositivo/sesión + **`frameHash` WYSIWYS** (prueba exacta de qué UI vio el usuario) + aislamiento explícito de `untrustedInputPaths` contra Prompt Injection.
5. **Confidencialidad, PQC y auditoría opt-in**:
   - **HPKE RFC 9180** (`X25519 + HKDF-SHA256 + AES-256-GCM`, interoperable C++ OpenSSL ↔ Node.js) para superficies con PII.
   - **Firmas híbridas post-cuánticas** (`ed25519+ml-dsa-65`, fail-closed si falla cualquiera de las dos componentes).
   - **Transparency Log Merkle (RFC 6962)** con pruebas de inclusión y checkpoints firmados.

## 4. Transporte realtime nativo y modo offline-first (ADR-0235)

El cliente usa `createRealtimeClient()` (`src/sdui/realtimeModule.ts`) con preferencia automática:
1. Módulo nativo **`realtime`** (SSE persistente sin polling en Android, Linux `libsoup-3.0` y Windows WinHTTP).
2. `EventSource` nativo en Web.
3. Fallback a long-polling solo si el entorno bloquea streams.

Con `createSduiCacheStore()` + `createActionOutbox()` (`src/sdui/offlineCache.ts`), el último envelope/checkpoint verificado se sirve offline respetando `notAfter` y las acciones firmadas con PoP se encolan en FIFO para sincronizarse al reconectar.

## 5. Servidores multi-lenguaje, catálogos firmados y puente `eject` / `promote`

- **SDKs oficiales certificados (`elur sdui tck-server` `GW-T3`)**: `@elurjs/sdui-server` (TS/JS Web-Standard para Node/Bun/Deno/Workers) y `server-sdks/go` (Go 1.23+, cero dependencias externas), con stores **SQLite WAL, PostgreSQL, Redis, FileStore**, firmantes **AWS KMS, GCP Cloud KMS, HashiCorp Vault Transit**, **A2A Agent Card** (`/.well-known/agent.json`), adaptador **AG-UI** (`POST /interop/ag-ui`) y **OpenTelemetry** (`traceparent` + `GET /metrics`).
- **Catálogos personalizados firmados**: `defineCatalogComponent` + `SignedCatalogManifest` + `createCatalogRegistry` permiten exponer componentes de marca con `allowedParents`/`allowedChildren` y `fallback` declarativo.
- **Sin lock-in (`elur sdui eject` / `promote`)**: cualquier envelope SDUI o superficie A2UI se congela a código TypeScript idiomático `ui\`...\`` y viceversa con equivalencia IR verificable.
- **Oráculo determinista (ADR-0239)**: `layout_oracle` sobre **Taffy 0.14** (Flexbox L1 + CSS Grid + Block) en binario nativo, C ABI (`native/layout/elur_layout.h`) y **`layout_oracle.wasm`** (~422 KB sin WASI, paridad 0.0 px en memoria; conserva alias `yoga_oracle.wasm` por compatibilidad).

## 6. Referencias

- Especificación del Gateway: [spec/SDUI-GATEWAY-SPEC.md](../spec/SDUI-GATEWAY-SPEC.md)
- Estándar abierto e interoperabilidad: [spec/elur-sdui-spec/README.md](../spec/elur-sdui-spec/README.md)
- Responsive: [docs/RESPONSIVE.md](./RESPONSIVE.md)
