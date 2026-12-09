# Arquitectura código + superficie SDUI/A2UI (v2 · `0.5.x`)

Cómo conviven código TypeScript compilado, superficies server-driven firmadas y servidores multi-lenguaje (TypeScript / JavaScript / Go / Python) en Elur Universal. Verificado contra `SDUI_VERSION 2`, `A2UI_WIRE_VERSION 2`, `SDUI_GATEWAY_VERSION 1` (ADR-0227..0243).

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
  - **Mutaciones declarativas, permisos y `action.module` (`ADR-0242`/`ADR-0243`)**:
    - `action.mutation`: ciclo automático `idle → pending → success | error` con parches optimistas en `batch()` y rollback exacto ante error o `timeoutMs`.
    - Permisos declarativos y ciclo de vida: `onMount`, `onFocus` (`surface.notifyFocus()`), `action.requiresPermission`, `action.permission` y push en vivo `requestPermission`, acotados por `grants.permissions`.
    - `action.module`: invocación declarativa de módulos nativos (`camera`, `microphone`, `files`, `location`...) con validación fail-closed contra `manifest.modules`/`grants.modules`/`grants.hosts` y bloqueo por defecto de módulos sensibles (`secure_storage`, `auth_session`, `crypto`, `kv`, `http`).
  - **RPC bidireccional sin `eval`**: `callAgentFunction` ↔ `agentFunctionResponse` (`/rpc/agent`, autenticado) y `callRendererFunction` ↔ `rendererFunctionResponse` (`/rpc/response`), protegido por `SignerGrants.rendererFunctions`.

## 3. Seguridad de grado producción (ADR-0227..0229, 0236, 0242, 0243)

1. **Separación Control Plane / Data Plane y sesiones multi-usuario**: el Data Plane (`/serve`, `/poll`, `/stream`, `/action`) nunca necesita la llave privada y aísla sesiones por `(tenantId, userId, surfaceId)` mediante `authenticateUser` / `requireUserAuth` (JWT HS256/EdDSA) validando estrictamente identificadores contra `^[A-Za-z0-9_-]+$` (anti-IDOR); el Control Plane (`/publish`, `/actions`, `/admin/*`, `/mcp`, `/interop/ag-ui`) exige `Bearer` o **RFC 9421 HTTP Message Signatures** (con `created` obligatorio y cobertura de query en `/actions`).
2. **Cadena de confianza y revocación sin redeploy**: `Root Key (offline/KMS) → SignedKeyset (TUF M-of-N, consultado en caliente por el gateway) → DelegationToken (UCAN efímero)` con intersección estricta `clientPolicy.grants ∩ delegatedGrants` (incluyendo `permissions` e invariancia de `tenant`).
3. **Anti-rollback irrompible**: nunca se reinicia `seqStore` por metadatos sin firma; el cliente usa `kvEpochSeqStore` durable por documento (`sdui:<docId>`) y superficie (`first.seq > floor`), y solo acepta un **`SignedEpochReset`** firmado por la Root Key (`elur sdui reset-epoch`).
4. **Canal de retorno cliente → agente (`POST /action`)**: firmado con **Proof-of-Possession (PoP)** por dispositivo/sesión registrada (`POST /session` sin sobrescritura `409`) + **`frameHash` WYSIWYS** + aislamiento explícito de `untrustedInputPaths` contra Prompt Injection.
5. **Confidencialidad, PQC y auditoría opt-in**:
   - **Cifrado ECIES (`X25519 + HKDF-SHA256 + AES-256-GCM`)** (`packages/sdui-server/src/hpke.ts`, perfil propio interoperable Node ↔ C++ OpenSSL) para superficies con PII.
   - **Firmas híbridas post-cuánticas** (`ed25519+ml-dsa-65`, fail-closed si falla cualquiera de las dos componentes).
   - **Transparency Log Merkle (RFC 6962)** con pruebas de inclusión y checkpoints firmados.

## 4. Transporte realtime nativo y modo offline-first (ADR-0235)

El cliente usa `createRealtimeClient()` (`src/sdui/realtimeModule.ts`) con preferencia automática:
1. Módulo nativo **`realtime`** (SSE persistente sin polling en Android, Linux `libsoup-3.0` y Windows WinHTTP, con soporte de cabeceras, cota de evento 4 MiB y protección SSRF).
2. `EventSource` nativo en Web.
3. Fallback a long-polling solo si el entorno bloquea streams.

Con `createSduiCacheStore()` + `createActionOutbox()` (`src/sdui/offlineCache.ts`), el último envelope/checkpoint verificado se sirve offline respetando `notAfter` y las acciones firmadas con PoP se encolan en FIFO para sincronizarse al reconectar.

## 5. Servidores multi-lenguaje, catálogos firmados y puente `eject` / `promote`

- **SDKs oficiales certificados (`elur sdui tck-server` `GW-T3`)**: `@elurjs/sdui-server` (TS/JS Web-Standard para Node/Bun/Deno/Workers), `server-sdks/go` (Go 1.23+, cero dependencias externas) y `server-sdks/python` (Python 3.10+, ASGI + stdlib HTTP), con aislamiento multi-usuario, stores **SQLite WAL, PostgreSQL, Redis, FileStore**, firmantes **AWS KMS, GCP Cloud KMS, HashiCorp Vault Transit**, **A2A Agent Card** (`/.well-known/agent.json`), adaptador **AG-UI** (`POST /interop/ag-ui`) y **OpenTelemetry** (`traceparent` + `GET /metrics`).
- **Catálogos personalizados firmados**: `defineCatalogComponent` + `SignedCatalogManifest` + `createCatalogRegistry` permiten exponer componentes de marca con `allowedParents`/`allowedChildren` y `fallback` declarativo. El motor de diseño oficial **Elur Forma** (`@elurjs/universal-ui`) provee el catálogo firmado `https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json` (22 componentes, incluyendo primitivas responsive `ElurPage`/`ElurGrid`/`ElurSplit`/`ElurNavigationShell`) y la capa de presentación no-invasiva `createUniversalUiDesignAdapter` encima de Google A2UI, descubiertos automáticamente vía `sdui_catalog` y `sdui_schema`.
- **Sin lock-in (`elur sdui eject` / `promote`)**: cualquier envelope SDUI o superficie A2UI se congela a código TypeScript idiomático `ui\`...\`` y viceversa con equivalencia IR verificable.
- **Oráculo determinista (ADR-0239)**: `layout_oracle` sobre **Taffy 0.14** (Flexbox L1 + CSS Grid + Block) en binario nativo, C ABI (`native/layout/elur_layout.h`) y **`layout_oracle.wasm`** (~422 KB sin WASI, paridad 0.0 px en memoria; conserva alias `yoga_oracle.wasm` por compatibilidad).

## 6. Referencias

- Especificación del Gateway: [spec/SDUI-GATEWAY-SPEC.md](../spec/SDUI-GATEWAY-SPEC.md)
- Estándar abierto e interoperabilidad: [spec/elur-sdui-spec/README.md](../spec/elur-sdui-spec/README.md)
- Responsive: [docs/RESPONSIVE.md](./RESPONSIVE.md)
- Motor de Diseño Elur Forma y Oráculo Taffy: [docs/DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md](./DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md)
