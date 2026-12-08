# Propuesta Integral — SDUI + A2UI como Estándar AI-Native en Elur Universal

| Campo | Detalle |
| --- | --- |
| Proyecto | Elur Universal (`@elurjs/universal`) |
| Documento | Propuesta arquitectónica, criptográfica, de servidor multi-lenguaje y estándar AI-Native |
| Estado | Completada y formalizada en ADRs 0227–0243 (`v0.5.10`) |
| Base auditada | `spec/ARCHITECTURE-SPEC.md` (Apéndice J, `SDUI_VERSION 2`), `src/sdui/*`, `packages/sdui-server/*`, `server-sdks/{go,python}`, `cli/sdui.mjs`, `cli/create-app.mjs`, ADR-0227..0243 |
| Fecha | 2026-12 |

---

## 1. Tesis y Propósito

Elur Universal ya posee los cuatro pilares que hacen viable una interfaz de usuario generada por IA en producción nativa y que ningún framework convencional combina hoy bajo contrato verificable:

1. **IR serializable, versionado y tipado** (`IR_VERSION 10`, principio P4: *everything is data*).
2. **Paridad nativa real sin WebView ni Canvas universal** (Web DOM semántico, Android Views+Taffy, Linux GTK4, Windows WinUI 3) certificada por TCK.
3. **Oráculo de layout determinista Rust/WASM (`layout_oracle` sobre Taffy 0.14)** que permite a un agente inspeccionar geometría (Flexbox L1 + CSS Grid) y accesibilidad antes de publicar.
4. **Frontera de confianza *fail-closed***: la UI viaja como dato (nunca JS ejecutable arbitrario), firmada con Ed25519 y acotada por `SignerGrants`.

El objetivo de esta propuesta es dar el salto desde **"capa SDUI/A2UI funcional de desarrollo/demo"** hasta **"el estándar abierto y de grado producción para construir, servir, asegurar y operar UI con IA"** — con servidores reales en **Go, TypeScript o JavaScript**, criptografía endurecida de principio a fin y un bucle agéntico sin fricción.

---

## 2. Diagnóstico Honesto de Brechas Actuales (Evidencia en Código)

Antes de diseñar mejoras, estas son las brechas concretas encontradas en el código vigente que esta propuesta corrige:

| # | Brecha detectada | Evidencia en el repositorio | Impacto real |
| --- | --- | --- | --- |
| B1 | **Reset de anti-rollback por metadatos sin firma** | `cli/create-app.mjs:620,884-896`: el scaffold usa `createMemorySeqStore()` y ejecuta `seqStore = createMemorySeqStore()` cuando llega `ev.reset === true` o cambia `ev.epoch` (ambos **fuera de la firma**). | Un MitM puede enviar un `epoch` arbitrario en `/poll` o `/stream`, vaciar `seqStore` y reinyectar cualquier envelope antiguo válidamente firmado. En cold start el piso también vuelve a 0. |
| B2 | **Auto-firma abierta sin autenticación en `POST /publish`** | `cli/sdui.mjs:813-817,1107-1114,1191-1199`: CORS `*` y el gateway firma automáticamente con `keys/app.key` cualquier payload sin firma que llegue a `/publish`. | En producción convierte al gateway en un oráculo de firma abierto; viola la separación entre plano de emisión y plano de distribución. |
| B3 | **Sin separación de dominio ni vínculo de contexto en la firma** | `src/sdui/sign.ts:67-88`: `sigPayload` y `a2uiSigPayload` firman `canonicalJson` sin prefijo de dominio, sin `aud` (`applicationId`) y, en SDUI, sin `docId`. | Un envelope firmado para `doc:"banner"` puede servirse como `doc:"home"` o reinyectarse en otra app que comparta firmante (*cross-document / cross-app replay*). |
| B4 | **`canonicalJson` no cumple RFC 8785 (JCS) estricto** | `src/sdui/sign.ts:54-61`: usa `JSON.stringify` + `Object.keys().sort()`. | Entre Go, JS, Kotlin y C++ pueden diferir flotantes (`1.0` vs `1`, `-0`, notación exponencial), escapes Unicode o propiedades `undefined`, rompiendo verificación cross-language. |
| B5 | **Canal de retorno (`/action`) sin autenticación, integridad ni aislamiento anti Prompt Injection** | `cli/create-app.mjs:660-673`, `cli/sdui.mjs:990-1040`: cualquier proceso puede hacer `POST /action` o `GET /actions` sin token ni firma; los inputs del usuario llegan mezclados con metadatos al agente. | Spoofing de acciones del usuario y vector de Prompt Injection indirecto hacia el LLM que consume `sdui_actions`. |
| B6 | **Gateway acoplado al CLI y sin servidor editable** | `cli/create-app.mjs:112-117`, `cli/sdui.mjs:709-1360`: `elur create --template sdui` no genera código de servidor, persiste en `.sdui-state.json` y obliga a usar Node/Bun. | Impide desplegar backends reales en Go/TS/JS con DB, auth, KMS, clustering o pipelines LLM propios. |
| B7 | **Polling HTTP cada 400 ms en nativo y shell de una sola superficie** | `cli/create-app.mjs:946-968` (`setInterval(..., 400)`), `cli/create-app.mjs:481-488,721-739` (`swapBody` único). | Consumo de batería/red en Android, latencia de hasta 400 ms e imposibilidad out-of-the-box de tener N superficies coexistentes controladas por distintos agentes. |
| B8 | **Bucle AI incompleto** | `cli/sdui.mjs:1362-1763` (MCP `2024-11-05` solo `stdio` y solo `tools`, sin push), `spec/ARCHITECTURE-SPEC.md:1916` (RPC `callAgentFunction`/`takeOutbound` sin cablear al gateway; diferidos A2UI v1.0). | El agente hace polling ciego a `sdui_actions`, puede alucinar props antes de `inspect`, no ve la UI visualmente y no puede recibir ni hacer RPC v1.0 en producción. |

---

## 3. Mapa General y Checklist Maestro por Fases

Marca cada ítem al completar implementación + tests unitarios + paridad/TCK + ADR correspondiente.

### Fase 1 — Hardening Criptográfico y Seguridad de Protocolo (Prioridad P0)

- [x] **S1 (ADR-0227)**: Criptografía SDUI/A2UI v2 — RFC 8785 (JCS) + Domain Separation + Context Binding (`aud`, `doc`/`surfaceId`, `tenant`, `nbf`/`exp`) + modo binario CBOR/COSE opcional + corpus cross-language.
- [x] **S2 (ADR-0228)**: Separación Control Plane / Data Plane, eliminación de auto-sign sin auth, auth en `/publish` (RFC 9421 / Bearer) e interfaz `Signer` pluggable (KMS/HSM/Vault).
- [x] **S3 (ADR-0229)**: Cadena de confianza Root → Signed Keyset (TUF-style, rotación/revocación sin redeploy) → Delegation Tokens efímeros por agente con `surfaces` y `grants`.
- [x] **S4 (ADR-0227)**: Hash-Chained Frames en A2UI (`prevHash` + `snapshotHash` firmados).
- [x] **S5 (ADR-0228)**: Anti-rollback irrompible (`SignedEpochReset` firmado por Root/Admin + `kvEpochSeqStore` durable por defecto en `elur create`).
- [x] **S6 (ADR-0228)**: Seguridad del canal cliente→agente (Proof-of-Possession PoP en `/action`, WYSIWYS con `frameHash` y separación `untrustedInputPaths` anti Prompt Injection).

### Fase 2 — Spec del Gateway, Oracle WASM y Servidor Multi-Lenguaje en `elur create` (Prioridad P0/P1)

- [x] **G1 (ADR-0230)**: Especificación normativa `SDUI_GATEWAY_VERSION 1` (OpenAPI + AsyncAPI), `spec/catalog.v1.json` como fuente única y **Server TCK** (`elur sdui tck-server`).
- [x] **G2 (ADR-0231)**: `yoga_oracle` reentrante con C ABI (`libelur_oracle`), target **WASM (WASI)** (`-DELUR_BUILD_WASM=ON`, `build-wasm.sh`) y cargador in-process (`src/sdui/wasmOracle.ts`).
- [x] **G3 (ADR-0232)**: Nuevo `elur create --mode universal-ai|hybrid|static --server go|ts|js|none` con workspace limpio (`app/`, `server/`, `contracts/`).
- [x] **G4 (ADR-0232)**: SDKs oficiales de servidor: Go (`github.com/elurjs/elur-sdui-go`), TypeScript (`@elurjs/sdui-server`) y JavaScript (ESM + JSDoc zero-build), certificados contra `elur sdui tck-server` (`GW-T3`) y `tests/corpus/crypto-v2.json`.

### Fase 3 — SDUI + A2UI como Estándar AI-Native (Prioridad P1)

- [x] **A1 (ADR-0233)**: Compilador de Gramáticas y Structured Outputs desde el catálogo (`json-schema`, `openai`, `anthropic`, `gemini`, `gbnf`) para *constrained decoding*.
- [x] **A2 (ADR-0235)**: Streaming progresivo autenticado (Token-to-UI sobre SSE/WebSocket con hash-chain + nodos `skeleton`/`pending`).
- [x] **A3 (ADR-0234)**: Cierre total de A2UI v1.0 y RPC bidireccional (`callAgentFunction`/`callRendererFunction` conectados al gateway + `@index`, `Slider.steps`, `ValidationResult.{code,severity}`, `allowedParents`/`allowedChildren`).
- [x] **A4 (ADR-0234)**: MCP de nueva generación (Streamable HTTP + `stdio` con paridad de 14 tools, Resources + `resources/subscribe` push en tiempo real, Prompts con design tokens).
- [x] **A5 (ADR-0234)**: Feedback loop visual e interactivo para IA (`inspect` multi-viewport automático, wireframe visual SVG/PNG en MCP, `sdui_simulate` dry-run y `sdui_diff`).
- [x] **A6 (ADR-0235)**: Multi-superficie y multi-agente (`<surface-slot>`) + catálogos personalizados firmados (`defineCatalogComponent` + Registry verificable).
- [x] **A7 (ADR-0235)**: Transporte realtime nativo (SSE en Android/Linux/Windows, eliminación del polling 400 ms) + modo Offline-First con caché firmada y cola PoP.
- [x] **A8 (ADR-0237)**: Puente bidireccional IA ↔ Código (`elur sdui eject` a TypeScript `ui\`\`` y `elur sdui promote` de código a SDUI).

### Fase 4 — Diferenciación Enterprise, Post-Cuántica y Estándar Abierto (Prioridad P2)

- [x] **S7 (ADR-0236/0243)**: Confidencialidad E2E con ECIES (`X25519 + HKDF-SHA256 + AES-256-GCM`, Node ↔ C++ OpenSSL), agilidad Post-Cuántica híbrida (`ed25519+ml-dsa-65`), ampliación de `cryptoModule` y Transparency Log de Merkle.
- [x] **E1 (ADR-0238)**: Adaptadores nativos A2A (Agent-to-Agent) y AG-UI hacia `elur.a2ui.v1`.
- [x] **E2 (ADR-0238)**: Observabilidad OpenTelemetry distribuida (prompt → inspect → sign → publish → reconciler → acción).
- [x] **E3 (ADR-0238 / Gobernanza)**: Publicación de `elur-sdui-spec` (RFCs abiertos + corpus TCK criptográfico y de servidor + conformidad `GW-T1`..`GW-T3+verify`).

---

## 4. Bloque 1 — Seguridad y Criptografía de Grado Producción

### S1. Criptografía de Envelope y Frames v2 (RFC 8785 JCS + CBOR/COSE + Domain Separation + Context Binding)

**Checklist:**

- [x] Implementar serializador estricto **RFC 8785 (JSON Canonicalization Scheme — JCS)** DOM-free en `src/sdui/jcs.ts` (y paridad en QuickJS/Hermes/V8) — pendiente par Go en Fase 2 (`G4`).
- [x] Añadir prefijos obligatorios de **Domain Separation** antes de firmar/verificar (`elur.sdui.envelope.v2\0`, `elur.a2ui.frame.v2\0`, etc.).
- [x] Añadir campos obligatorios de **Context Binding** dentro del payload firmado: `aud` (`applicationId`), `docId` (SDUI) / `surfaceId` (A2UI), `notBefore` (`nbf`), `notAfter` (`exp`) y `tenant`/`sessionId` opcional.
- [x] Definir transporte binario opcional **CBOR determinista (RFC 8949) + COSE_Sign1 (RFC 9052)** negociable por `Accept: application/elur-sdui+cbor`.
- [x] Crear corpus normativo de vectores de prueba (`tests/corpus/crypto-v2.json`) compartido entre TS, Go, Kotlin y C++.

**Por qué:**

- Hoy `canonicalJson` (`src/sdui/sign.ts:54-61`) asume las reglas de `JSON.stringify` de JS. En cuanto un servidor Go firma un envelope con flotantes, caracteres Unicode no-ASCII o claves ordenadas por bytes UTF-8 en vez de UTF-16 code units, la firma puede fallar aleatoriamente en el cliente.
- Sin separación de dominio ni `aud`/`doc`, una firma válida puede reutilizarse fuera de contexto (*cross-protocol* o *cross-document replay*).

**Para qué:**

Garantizar interoperabilidad criptográfica **100% determinista entre cualquier lenguaje de servidor (Go, TS, JS, Rust, Python) y cualquier host cliente (Web, Android, Linux, Windows, iOS)**, cerrando ataques de confusión de contexto.

**Cómo:**

```ts
// Payload canónico firmado (v2):
// bytes = UTF8("elur.sdui.envelope.v2\0") || UTF8(jcs(envelopeSinSig))
export type SduiEnvelopeV2 = {
  sdui: 2;
  aud: string;          // ej. "com.miempresa.app" (obligatorio bajo política)
  doc: string;          // ej. "home" — impide servir "promo" como "home"
  tenant?: string;      // aislamiento multi-tenant firmado
  sessionId?: string;   // vinculación a sesión de usuario
  seq: number;          // entero monótono >= 0
  notBefore?: number;   // epoch-ms
  notAfter?: number;    // epoch-ms
  etag?: string;
  ttl?: number;
  docBody: SduiDoc;
  sig?: SduiSigV2;
};
```

- En JCS (RFC 8785): números formateados según ECMAScript `Number::toString` (IEEE 754 shortest representation, `-0 → 0`, rechazo explícito de `NaN`/`Infinity`), claves ordenadas por UTF-16 code units (orden lexicográfico de `uint16`), strings escapados mínimamente.
- En modo CBOR/COSE (opt-in para producción de alto volumen): el payload viaja ya serializado en bytes deterministas (cero re-serialización JSON en verificación) y se firma el `Sig_structure` estándar de COSE_Sign1.

**Beneficios:**

- Cero fallos de verificación entre Go, JS/TS, Kotlin y C++.
- Eliminación de ataques de confusión de app, documento o tenant.
- Con CBOR/COSE: reducción de 30–55% en tamaño de wire y verificación más rápida en móviles.

**Desventajas y mitigaciones:**

- *Desventaja*: `SDUI_VERSION` sube a `2` (requiere mantener compatibilidad con v1 durante la transición).
- *Mitigación*: el cliente y el gateway negocian `sdui: 1 | 2` explícitamente; los proyectos nuevos arrancan en v2 y v1 queda en modo legado sin degradar seguridad silenciosamente.

---

### S2. Separación Control Plane / Data Plane, Auth en `/publish` y `Signer` Pluggable (KMS/HSM)

**Checklist:**

- [x] Eliminar la auto-firma por defecto en `POST /publish`; restringir `--dev-autosign` exclusivamente a loopback (`127.0.0.1`/`::1`) con advertencia visible.
- [x] Separar el servidor en dos interfaces/puertos o middleware explícito: **Data Plane** (`/serve`, `/stream`, `/poll`, `/action`) sin acceso a llaves privadas y **Control Plane** (`/publish`, `/actions`, `/admin/keyset`, `/admin/epoch-reset`) autenticado (`--data-plane-only`).
- [x] Implementar autenticación en `/publish` y `/actions` mediante **RFC 9421 (HTTP Message Signatures con Ed25519)** o Bearer token + CORS por lista explícita de orígenes (`--cors-origin`, nunca `*` en producción).
- [x] Definir la interfaz `SduiSigner` pluggable en `src/sdui/signer.ts` (adaptadores cloud KMS/Vault se completan con los SDKs de servidor en Fase 2 `G4`).

**Por qué:**

En `cli/sdui.mjs:1107,1191`, el proceso expuesto a clientes finales posee `keys/app.key` y firma cualquier payload no firmado que llegue a `/publish`. Un compromiso de red local o SSRF hacia el gateway otorga capacidad total de firmar UI legítima.

**Para qué:**

Asegurar que comprometer un nodo de borde/gateway que sirve tráfico público **jamás comprometa las llaves de firma** ni permita publicar UI maliciosa.

**Cómo:**

```mermaid
flowchart LR
    AG["Agente IA / CI / Backend"] -->|Firmado con KMS / Delegation Key<br/>+ Auth RFC 9421 / mTLS| CP["Control Plane (/publish)"]
    CP -->|Verifica firma + esquema + Oracle| ST["Store (Postgres/Redis/SQLite)"]
    ST --> DP["Data Plane (/serve · /stream · /ws)<br/>SIN LLAVE PRIVADA"]
    DP -->|Sirve frames ya firmados| CL["Clientes Web/Android/Linux/Win"]
```

- El Control Plane verifica: (1) autenticación del emisor, (2) que el payload ya viene firmado con un `kid` autorizado (o usa un servicio KMS aislado en red privada), (3) validación de esquema + `yoga_oracle`, (4) monotonía de `seq`.

**Beneficios:**

- Superficie de ataque drásticamente menor: los nodos públicos del gateway son *stateless* respecto a secretos de firma.
- Cumplimiento directo con estándares enterprise (SOC2, ISO 27001, PCI-DSS) al poder usar KMS/HSM sin llaves privadas en disco.

**Desventajas y mitigaciones:**

- *Desventaja*: añade un paso de configuración al pasar de dev local a producción.
- *Mitigación*: en desarrollo local `elur dev` / `server --dev` configura automáticamente tokens locales efímeros y loopback-only; en producción falla cerrado si falta auth o si detecta `keys/*.key` sin cifrar.

---

### S3. Cadena de Confianza y Delegación por Capacidades (Root → Signed Keyset → Agent Delegation Tokens)

**Checklist:**

- [x] Definir el contrato `SignedKeyset` (estilo TUF): lista firmada por Root Key (o threshold M-of-N) con `keysetVersion`, `expiresAt`, claves activas, revocaciones (`revokedKids`) y rotación segura.
- [x] Definir el contrato `DelegationToken` (estilo UCAN/Biscuit sobre Ed25519): certifica claves efímeras de agentes IA con alcance estricto (`aud`, `surfaces`, `docs`, `grants`, `nbf`, `exp`).
- [x] Implementar resolución y verificación en cadena (`Root → Keyset → Delegation → Envelope/Frame`) en `src/sdui/trust.ts` (DOM-free).
- [x] Aplicar la regla de **atenuación estricta**: los permisos efectivos son siempre `clientPolicy.grants ∩ delegation.grants` (un delegado jamás puede ampliar permisos).
- [x] Implementar verificación de `revokedKids` con política de frescura del Keyset.

**Por qué:**

Hardcodear `TRUSTED_SIGNERS = { app: "<pub>" }` en el código compilado de la app impide rotar llaves sin publicar una nueva versión en las tiendas móviles y obliga a dar la misma llave maestra a todos los agentes de IA y microservicios.

**Para qué:**

Permitir múltiples agentes IA especializados (ej. agente de soporte, agente de catálogo, agente de onboarding), rotación rutinaria y revocación en minutos **sin recompilar ni redeployar la app cliente**.

**Cómo:**

1. La app solo pinea en binario la(s) **Root Public Key(s)** (idealmente 2-of-3 para producción crítica, almacenadas offline/KMS).
2. Al iniciar o periódicamente, el cliente descarga `/keyset.json` (firmado por Root, con `keysetVersion` monótono almacenado en `kvSeqStore` para evitar rollback del keyset).
3. Cada agente/servicio genera un par Ed25519 efímero en RAM al arrancar y solicita al Control Plane un `DelegationToken` válido por ej. 1 hora, limitado a `surfaces: ["copilot"]` y `grants: { emit: ["copilot.reply"], worklets: [], hosts: [] }`.
4. Cada envelope/frame adjunta `sig.chain: [delegationToken]` (o referencia cacheada por hash). El cliente verifica toda la cadena en <1 ms.

**Beneficios:**

- Revocación de un agente comprometido en segundos (vía `SignedKeyset` o expiración natural de su token efímero).
- Contención real de blast radius: un agente de chat comprometido por prompt injection **matemáticamente no puede** modificar la superficie de checkout ni invocar módulos nativos.
- Elimina llaves de larga duración en servidores o contenedores de agentes.

**Desventajas y mitigaciones:**

- *Desventaja*: mayor complejidad conceptual y ligera sobrecarga de bytes (~250 bytes por token si viaja inline) y latencia de descarga inicial del keyset.
- *Mitigación*: permitir modo simple (clave directa) en dev/apps pequeñas, cachear tokens delegados por `kid` en la sesión y empotrar un `initialKeyset` firmado dentro del build de la app para arranque offline instantáneo.

---

### S4. Integridad de Stream A2UI: Hash-Chained Frames (`prevHash` + `snapshotHash`)

**Checklist:**

- [x] Añadir `prevHash` (SHA-256 base64url del frame canónico anterior en la superficie; `null` en `append: false`) y `snapshotHash` (digest del estado lógico resultante) a `SignedA2uiFrame`.
- [x] Verificar la continuidad criptográfica de la cadena en `verifyA2uiFrames` (`src/sdui/client.ts`): si `frame[i].prevHash !== hash(frame[i-1])`, rechazar con `sdui.a2ui.chain_broken` y solicitar resync desde checkpoint.
- [x] Soportar **Checkpoints firmados** (`append: false`, `prevHash: null`, `snapshotHash` verificado).

**Por qué:**

Aunque ADR-0226 firma cada frame A2UI con `seq` monótono, un proxy/gateway malicioso podría omitir un parche `updateDataModel` intermedio (por ejemplo, saltarse una actualización de precio o advertencia de seguridad) y entregar `seq=10` y luego `seq=12` sin que la monotonía `12 > 10` lo detecte.

**Para qué:**

Garantizar integridad de **secuencia completa** en streams incrementales O(1): ningún intermediario puede suprimir, reordenar ni empalmar parches de dos historiales distintos.

**Cómo:**

- En el emisor: `frameHash = sha256(domainSep || jcs(frameSinSig))`. El siguiente frame incluye `prevHash: lastFrameHash` dentro de lo firmado.
- En el cliente: se guarda `lastFrameHash` junto con `lastSeq` por superficie. Si un parche llega con `prevHash` distinto, el cliente no lo aplica y pide el último **Signed Checkpoint** (`append: false` con `snapshotHash` verificado).

**Beneficios:**

- Protección completa contra *drop/splice attacks* en streaming incremental.
- Permite compactación segura del historial en el servidor mediante checkpoints firmados.

**Desventajas y mitigaciones:**

- *Desventaja*: requiere que un único emisor (o secuencia serializada por superficie) mantenga el `prevHash` vigente; dificulta escrituras concurrentes sin coordinación a la misma superficie.
- *Mitigación*: cada superficie tiene un *writer lease* o cola serializada en el Store (Redis/Postgres); para múltiples agentes simultáneos usar múltiples superficies (`S6`/`A6`).

---

### S5. Anti-Rollback Irrompible (`SignedEpochReset` + `kvSeqStore` Durable Cifrado)

**Checklist:**

- [x] Eliminar de `cli/create-app.mjs` el reinicio automático de `seqStore` al recibir `ev.reset` o `ev.epoch` no firmados.
- [x] Sustituir `createMemorySeqStore()` por `kvEpochSeqStore` durable en el template generado por `elur create`.
- [x] Definir el mensaje firmado `SignedEpochReset`: `{ type: "epoch-reset", aud, scope, epochSeq, newSeqFloor, issuedAt, sig }` firmado exclusivamente por Root/Admin Key (nunca por un agente efímero) + CLI `elur sdui reset-epoch`.
- [x] Persistir `(epochSeq, seq, lastFrameHash)` atómicamente antes de montar el documento.

**Por qué:**

Hoy un reinicio del gateway en dev obligó a añadir `epoch` y `reset: true` en `/poll`, pero al aceptarlo sin firma el cliente destruye toda su defensa anti-rollback ante un atacante de red. Además, un `MemorySeqStore` pierde el piso en cada cold start de la app.

**Para qué:**

Hacer que la protección contra rollback sea real tanto en sesiones vivas como entre reinicios de la app y del servidor.

**Cómo:**

- En producción: el piso `seq` **nunca** baja salvo que el cliente reciba y verifique un `SignedEpochReset` cuyo `epochSeq > storedEpochSeq` firmado por la Root/Admin Key.
- En desarrollo local (`--dev`): el shell de dev puede habilitar `allowUnsignedDevReset: true` únicamente cuando `ELUR_ENV === "development"` y `gateway` es loopback, mostrando un badge visual explícito `DEV-UNSAFE-RESET`.

**Beneficios:**

- Cierra completamente el vector de rollback por reinicio simulado.
- Sobrevive a cierres de proceso, reinicios del dispositivo y reconexiones de red.

**Desventajas y mitigaciones:**

- *Desventaja*: en desarrollo si borras la BD local del servidor, los clientes necesitarán resetear estado o emitir un `SignedEpochReset` de dev.
- *Mitigación*: comando CLI `elur sdui reset-epoch --key keys/root.key` y almacenamiento de `seqFloor` en SQLite local en dev para no perder secuencia al reiniciar el servidor.

---

### S6. Seguridad del Canal de Retorno (PoP en `/action`, WYSIWYS y Defensa contra Prompt Injection)

**Checklist:**

- [x] Ampliar `cryptoModule` en hosts nativos (Android/Linux/Windows) y WebCrypto para soportar generación de par efímero/persistente de dispositivo (`generateKeyPair`) y firma (`sign`).
- [x] Firmar cada acción enviada a `POST /action` con Proof-of-Possession: `{ sessionId, surfaceId, frameHash, actionSeq, nonce, ts, kind, payload, untrustedInputPaths, clientSig }`.
- [x] Validar en el servidor: firma PoP de la sesión registrada (`POST /session`), ventana de timestamp, unicidad de `nonce`/`actionSeq` y que `frameHash` corresponde a una superficie realmente emitida (**WYSIWYS**).
- [x] Introducir etiquetado estructural `untrustedInputPaths` (`isolateUntrustedActionData`) para separar entradas libres del usuario de metadatos de sistema/acción.

**Por qué:**

En una app controlada por IA, el canal usuario→agente es tan crítico como el canal agente→usuario:

- Si alguien falsifica un `POST /action`, puede disparar tools del agente en nombre del usuario.
- Si un atacante escribe instrucciones maliciosas en un `TextField` y eso entra como texto plano en el contexto del agente, puede lograr **Prompt Injection indirecto**.

**Para qué:**

Garantizar que cada acción que recibe el agente proviene realmente del dispositivo/sesión autenticada, sobre un estado visual exacto que el usuario vio, y con separación estricta entre datos no confiables del usuario e instrucciones del sistema.

**Cómo:**

- Al establecer sesión (tras login/auth de la app), el cliente registra su clave pública efímera de dispositivo (`devicePubKey`, vinculada a Hardware Keystore/TEE cuando esté disponible).
- El runtime de `a2uiSurface` marca automáticamente qué paths del `dataModel` provienen de bindings de entrada de usuario (`boundPaths`) y adjunta `frameHash` del último frame verificado.
- El servidor verifica la firma PoP y pasa al agente una estructura tipada: `{ verifiedContext: { userId, surfaceId, frameHash, actionName }, untrustedUserData: { ... } }`.

**Beneficios:**

- Prueba criptográfica de intención del usuario (WYSIWYS) para flujos sensibles (pagos, aprobaciones, cambios de permisos).
- Mitigación estructural contra spoofing de acciones y reducción drástica de superficie de Prompt Injection.

**Desventajas y mitigaciones:**

- *Desventaja*: requiere un handshake inicial de registro de sesión/clave pública del cliente.
- *Mitigación*: integrarlo de forma transparente en el cliente SDK (`createSduiSession`) con fallback anónimo firmado por sesión efímera para apps sin login.

---

### S7. Confidencialidad E2E (HPKE RFC 9180), Agilidad Post-Cuántica (PQC) y Transparency Log

**Checklist:**

- [x] Especificar e implementar capa opcional de cifrado de payload usando **HPKE (RFC 9180)**: `DHKEM(X25519, HKDF-SHA256)` + `ChaCha20Poly1305` / `AES-256-GCM` (`sealSensitivePayload`/`openSensitivePayload`/`createNodeHpkeProvider`).
- [x] Extender `SduiSig.alg` y `cryptoModule` para agilidad criptográfica: `"ed25519"` (v1/v2 default) y `"ed25519+ml-dsa-65"` (firma híbrida clásica + FIPS 204 post-cuántica, `verifyHybridSignature`).
- [x] Añadir comandos a `cryptoModuleDef` v1.1: `verify`, `sign`, `hash`, `hpkeOpen`, `hpkeSeal`, `verifyHybrid`.
- [x] Implementar un **Audit / Transparency Log** append-only con Merkle Tree RFC 6962 (`createTransparencyLog`, `verifyMerkleProof`, checkpoints firmados) integrado en `@elurjs/sdui-server`.

**Por qué:**

- TLS solo cifra salto a salto: proxies corporativos, CDNs, colas Kafka/Redis o relays multi-tenant pueden inspeccionar `dataModel` con PII, datos médicos o bancarios.
- Los sistemas que definen estándares hoy deben tener agilidad criptográfica real para la transición a firmas post-cuánticas (NIST FIPS 204 ML-DSA) sin romper el protocolo.
- En industrias reguladas que adopten UI generada por IA, auditoría exigirá demostrar **qué exactamente vio el usuario y qué agente lo generó**.

**Para qué:**

Posicionar a Elur SDUI/A2UI como el único estándar agéntico listo para sectores regulados (banca, salud, gobierno, enterprise).

**Cómo:**

- HPKE: el cliente anuncia su clave pública efímera X25519 en el handshake de sesión; el emisor firma el envelope/frame y lo sella con HPKE hacia esa clave pública. Los nodos del gateway/CDN solo ven el encabezado de enrutamiento (`surfaceId`, `rev`, `etag`), nunca el contenido ni los datos del usuario.
- PQC híbrido: una firma híbrida contiene ambos componentes (`ed25519` + `ml-dsa-65`) y solo pasa si **ambos** verifican.

**Beneficios:**

- Confidencialidad real extremo a extremo incluso sobre infraestructura relay no confiable.
- Preparación futura frente a amenazas "harvest now, decrypt/forge later" y requisitos regulatorios PQC.
- Trazabilidad forense verificable de toda interacción humano↔IA.

**Desventajas y mitigaciones:**

- *Desventaja*: las firmas ML-DSA-65 son significativamente más grandes (~3.3 KB frente a 64 B de Ed25519) y el cifrado HPKE impide que un CDN intermedio cachee la misma respuesta entre distintos usuarios.
- *Mitigación*: ambos son **opt-in por política/superficie** (ej. superficies públicas usan solo Ed25519 + cache CDN; superficies privadas sensibles activan HPKE; PQC híbrido se usa primero en Root Key / SignedKeyset / Delegation Tokens donde el tamaño se amortiza y los frames diarios mantienen Ed25519 ligero).

---

## 5. Bloque 2 — Servidor Multi-Lenguaje en `elur create` (Go, TypeScript, JavaScript)

### G1. Especificación Normativa del Gateway (`SDUI_GATEWAY_VERSION 1`), `catalog.v1.json` y Server TCK

**Checklist:**

- [x] Redactar `spec/SDUI-GATEWAY-SPEC.md` + OpenAPI 3.1 (`spec/gateway.openapi.yaml`) + AsyncAPI 3.0 (`spec/gateway.asyncapi.yaml`).
- [x] Generar automáticamente `spec/catalog.v1.json` desde `src/ir/catalog.ts`, `src/ir/schema.ts`, `src/sdui/expr.ts` y `src/sdui/a2ui.ts` (fuente única de verdad para todos los lenguajes).
- [x] Implementar **`elur sdui tck-server --url <endpoint> [--auth ...]`** que ejecute la batería de conformidad sobre cualquier implementación de servidor (Go, TS, JS, terceros).
- [x] Definir niveles de conformidad de servidor (`GW-T1` básico SDUI/A2UI, `GW-T2` criptografía v2 + delegación + hash-chain, `GW-T3` realtime WS/SSE + MCP Streamable HTTP + oracle).

**Por qué:**

Hoy las reglas del gateway viven implícitas dentro de 650 líneas de `cli/sdui.mjs`. Si se implementan servidores en Go, TS y JS sin un contrato formal ni un TCK, divergirán en semanas.

**Para qué:**

Replicar el mayor acierto arquitectónico de Elur (el TCK de hosts) ahora en el lado servidor: **"ser un Elur SDUI Server" significa pasar el Server TCK**, sin importar el lenguaje.

**Cómo:**

- El CLI mantiene `bun run gen:catalog-spec` que produce `spec/catalog.v1.json` + vectores de prueba de validación, JCS, firmas y negociación.
- `elur sdui tck-server` levanta pruebas contra el servidor objetivo y emite un `server-tck-report.json` verificable.

**Beneficios:**

- Paridad garantizada entre Go, TypeScript, JavaScript y futuros servidores (Rust, Python, Java/.NET).
- Cualquier empresa puede integrar el protocolo en su backend existente y certificarlo objetivamente.

**Desventajas y mitigaciones:**

- *Desventaja*: disciplina adicional — todo cambio en el vocabulario o wire obliga a regenerar `catalog.v1.json` y actualizar los SDKs.
- *Mitigación*: incluir verificación en CI (`check-catalog-sync`) para que los SDKs nunca queden desfasados respecto al core.

---

### G2. `yoga_oracle` en WASM (WASI) y Librería C Compartida (`libelur_oracle`)

**Checklist:**

- [x] Añadir target de compilación WASI (Clang/wasi-sdk, `-DELUR_BUILD_WASM=ON` + `build-wasm.sh`) a `native/layout-oracle/`.
- [x] Exponer una ABI C limpia (`elur_oracle_eval(input_ptr, input_len, out_ptr, out_cap)`) compilando tanto `.wasm` como `libelur_oracle.{so,dylib,dll}`.
- [x] Implementar cargador WebAssembly in-process `createWasmOracle` (`src/sdui/wasmOracle.ts`) e interfaz `Oracle` en `@elurjs/sdui-server` y `github.com/elurjs/elur-sdui-go`.
- [x] Mantener el binario nativo actual como carril opcional/fallback y verificar paridad exacta de rects (0.0 px drift) entre binario nativo y C ABI.

**Por qué:**

Actualmente `cli/sdui.mjs:399-414` ejecuta `yoga_oracle` mediante `spawnSync` de un binario nativo por plataforma (y si falta, intenta compilarlo con `cmake`). Eso no funciona en servidores Go sin Node, ni en Cloudflare Workers/Edge, ni escala bien bajo alta concurrencia de agentes.

**Para qué:**

Permitir que **Go, TypeScript, JavaScript, Edge Workers y CI** ejecuten exactamente el mismo motor Yoga 3.2.1 C++ en memoria, en <1 ms, aislado en sandbox WASM, sin `cmake` ni compiladores nativos instalados.

**Cómo:**

- `native/layout-oracle` ya es C++ engine-agnostic sin dependencias de SO.
- Compilarlo con `wasi-sdk` genera un único artefacto portable `yoga_oracle.wasm` independiente de arquitectura (`x64`/`arm64`) y de sistema operativo (`linux`/`windows`/`macos`).
- En Go: `wazero` instancia un pool de módulos WASM reutilizables (sin CGo → `GOOS=linux GOARCH=arm64 go build` sigue funcionando en 1 segundo).
- En JS/TS: `WebAssembly.instantiate` nativo de V8/JSC/Bun/Deno/Cloudflare Workers.

**Beneficios:**

- Cero fricción de instalación (desaparece el warning `sdui.oracle.cmake_missing`).
- Latencia de inspección ~10–30× menor que `spawnSync` por petición.
- Aislamiento de memoria del código C++ (un bug de memoria en layout jamás tumba el proceso del servidor).

**Desventajas y mitigaciones:**

- *Desventaja*: `yoga_oracle.wasm` añade ~200–350 KB al paquete y `wazero` añade unos pocos MB al binario Go.
- *Mitigación*: compresión Brotli/gzip en distribución y carga *lazy* del módulo WASM solo cuando se invoca `inspect`/`render`.

---

### G3. Nuevo Flujo `elur create` Multi-Lenguaje y AI-First

**Checklist:**

- [x] Rediseñar `cli/create-app.mjs` con banderas claras:
  - `--mode universal-ai | hybrid | static`.
  - `--server go | ts | js | none`.
  - `--auth dev-token | rfc9421 | jwt`.
  - `--store memory | sqlite | postgres | redis`.
- [x] Generar estructura monorepo/workspace limpia (`app/`, `server/`, `contracts/`, `elur.workspace.json`).
- [x] Generar scripts unificados (`dev:server`, `dev:app`, `tck:server`, `keys:rotate`) y configuración MCP apuntando al endpoint **Streamable HTTP** (`/mcp`) del servidor generado.
- [x] Incluir ejemplo funcional completo en el servidor generado (Go, TS y JS): superficie inicial A2UI v1.0 + hook `onAction`/`OnAction` que emite parches A2UI O(1) firmados.

**Por qué:**

El usuario de `elur create` hoy obtiene un proyecto que no tiene dónde escribir lógica de servidor propia ni elegir el lenguaje de su equipo backend. Además, el servidor de dev del CLI oculta cómo llevar la arquitectura a producción.

**Para qué:**

Dar una experiencia "out of the box" de clase mundial: en 30 segundos tienes una app nativa multiplataforma + un servidor real, tipado, seguro y listo para desplegar en **Go, TypeScript o JavaScript**.

**Cómo:**

```text
mi-app/
├── elur.workspace.json
├── contracts/
│   ├── policy.json              # Root pubkey, grants, surfaces, endpoints
│   ├── catalog.custom.json      # Componentes de marca (opcional)
│   └── keys/                    # root.pub, dev-agent.key (gitignored)
├── app/                         # Cliente Elur Universal
│   ├── package.json
│   ├── elur.app.json
│   └── src/{entry.ts, app.ts, surfaces.ts, verify.ts}
└── server/                      # Código PROPIO del usuario:
    ├── [si --server go]   go.mod · cmd/server/main.go · internal/{surfaces,agents,store}/
    ├── [si --server ts]   package.json · tsconfig.json · src/{index.ts, surfaces.ts, agent.ts}
    └── [si --server js]   package.json · src/{index.mjs, surfaces.mjs, agent.mjs}
```

**Beneficios:**

- Adopción natural por equipos backend Go, Node/Bun/TS o JS sin forzar un runtime ajeno.
- Transición sin costuras de desarrollo local a despliegue Docker / Kubernetes / Cloud Run / Cloudflare Workers.
- El desarrollador ve explícitamente cómo conectar su DB, auth y LLM a las acciones de la UI.

**Desventajas y mitigaciones:**

- *Desventaja*: mantener 3 templates de servidor (`go`, `ts`, `js`) multiplica el mantenimiento de `create-app.mjs`.
- *Mitigación*: los templates deben ser **delgados** (~150–250 líneas de código de negocio limpio) delegando todo el peso protocolar/criptográfico a los SDKs oficiales (`G4`), y probados automáticamente en CI con `elur create` + `elur sdui tck-server`.

---

### G4. SDKs Oficiales de Servidor: Go, TypeScript y JavaScript

**Checklist:**

- [x] **`@elurjs/sdui-server` (TS + JS ESM)**:
  - Basado en **Web Standards** (`Request`, `Response`, `ReadableStream`, `WebCrypto`) para correr sin cambios en Node 20+, Bun, Deno, Cloudflare Workers y Vercel Edge + `toNodeHandler`.
  - Builders tipados de SDUI/A2UI (`buildSduiEnvelope`, `buildA2uiSurfaceMessages`, `buildA2uiDataPatches`, `buildA2uiFrame`) con JSDoc completo para usuarios de JS puro.
  - Interfaces pluggables `SduiServerStore`, `SduiSigner` (`createPemSigner`, `createWebCryptoSigner`, `createKmsSignerAdapter`) y endpoint `/mcp` Streamable HTTP.
- [x] **`github.com/elurjs/elur-sdui-go` (Go 1.23+)**:
  - Cero dependencias externas en core (`net/http`, `crypto/ed25519`, `crypto/sha256`, `encoding/json` + JCS RFC 8785 nativo).
  - Hub concurrente de SSE basado en goroutines con backpressure por cliente lento.
  - Interfaces `Signer` (Ed25519/PEM/KMS-ready), `Oracle` y servidor **MCP Streamable HTTP** nativo en Go.
- [x] Certificar ambos SDKs contra `elur sdui tck-server` (`GW-T3`) y `tests/corpus/crypto-v2.json`.

**Por qué:**

- **Go** es el lenguaje dominante para infraestructura, gateways concurrentes, microservicios de baja latencia y binarios ligeros en contenedores (<15 MB, decenas de miles de conexiones SSE/WS concurrentes con RAM predecible).
- **TypeScript** domina el ecosistema de aplicaciones full-stack y orquestación de agentes IA.
- **JavaScript** (ESM zero-build) elimina toda fricción de compilación en scripts rápidos, prototipos o equipos que no usan TS.

**Para qué:**

Hacer que integrar Elur SDUI/A2UI en cualquier backend sea tan simple como instalar un paquete, con la misma semántica y garantías de seguridad en los tres lenguajes.

**Cómo (ejemplo ergonómico en Go y TS):**

```go
// Go — server/cmd/server/main.go
gw := elursdui.NewGateway(elursdui.Config{
    AppID:   "com.miempresa.app",
    Store:   postgres.NewStore(db),
    Signer:  awskms.NewSigner(kmsClient, keyARN),
    Oracle:  oracle.NewWasmOracle(),
    Auth:    auth.RFC9421(trustedPublishers),
})
gw.OnAction("checkout.confirm", func(ctx context.Context, act elursdui.VerifiedAction) error {
    // lógica real + parche A2UI O(1) firmado en cadena
    return gw.PublishDataPatch(ctx, act.SurfaceID, map[string]any{"/status": "pagado"})
})
http.ListenAndServe(":8471", gw.Handler())
```

```ts
// TypeScript / JavaScript — server/src/index.ts (o .mjs)
import { createSduiGateway, createWasmOracle } from "@elurjs/sdui-server";

const gw = createSduiGateway({
  appId: "com.miempresa.app",
  store,
  signer,
  oracle: await createWasmOracle(),
  publishAuth,
});

gw.onAction("checkout.confirm", async (act) => {
  await gw.publishDataPatch(act.surfaceId, { "/status": "pagado" });
});

export default { fetch: gw.fetch }; // corre en Bun, Workers, Deno o Node
```

**Beneficios:**

- Misma arquitectura mental y mismo protocolo en Go, TS y JS.
- Go resuelve escala masiva de conexiones realtime y despliegue enterprise; TS/JS resuelve velocidad de integración con el ecosistema LLM/Edge.
- Cero vendor lock-in de runtime.

**Desventajas y mitigaciones:**

- *Desventaja*: mantener dos codebases de SDK (Go y TS/JS) en lockstep ante cambios de protocolo.
- *Mitigación*: generación automática desde `spec/catalog.v1.json` + tests compartidos del Server TCK + corpus criptográfico único; el SDK JS se publica directamente desde el mismo paquete TS (`@elurjs/sdui-server` con ESM + `.d.ts` + JSDoc).

---

## 6. Bloque 3 — Convertir SDUI + A2UI en el Estándar con IA

### A1. Compilador de Gramáticas y Structured Outputs desde el Catálogo (Constrained Decoding)

**Checklist:**

- [x] Crear `elur sdui schema --format json-schema|openai|anthropic|gemini|gbnf [--catalog custom.json] [--version 1.0]`.
- [x] Exponer la tool MCP `sdui_schema` para entregar el esquema acotado a un subconjunto de componentes/nodos solicitados.
- [x] Soportar **perfiles de esquema** (ej. `compact` para prompts con pocos tokens vs `full`) incluyendo las reglas que hoy causan errores frecuentes (camelCase en `style`, `text` en campo raíz, `@path`/`@call` en A2UI v1.0).

**Por qué:**

Hoy el agente lee `sdui_catalog` en texto/JSON y confía en su atención para no equivocarse. Eso consume rondas extra de corrección (`publish → error → fix → publish`), tokens y latencia.

**Para qué:**

Eliminar por construcción matemática las alucinaciones de vocabulario, haciendo que cualquier LLM (nube o local vía llama.cpp/vLLM) produzca SDUI/A2UI sintácticamente válido en el **primer intento**.

**Cómo:**

- Compilar `spec/catalog.v1.json` + catálogos custom del proyecto en:
  - JSON Schema Draft 2020-12 estricto (`additionalProperties: false`).
  - Subconjunto compatible con OpenAI Structured Outputs / Gemini Response Schema / Anthropic Tool Input Schema.
  - Gramática **GBNF / Lark** para inferencia local de baja latencia (Qwen, Llama, Gemma, etc.).

**Beneficios:**

- Reducción drástica de reintentos del LLM (menor latencia y menor costo de tokens).
- Hace viable usar modelos pequeños/rápidos (8B–32B o Flash/Haiku/Mini) para generar UI nativa compleja sin errores de esquema.

**Desventajas y mitigaciones:**

- *Desventaja*: los esquemas recursivos profundos pueden superar los límites de algunos proveedores de Structured Outputs (p. ej. profundidad de `$ref` en OpenAI/Gemini).
- *Mitigación*: emitir A2UI v1.0 como formato preferido para *constrained decoding* — **A2UI es una lista plana de componentes por `id` (sin recursión arbórea)**, lo cual encaja perfectamente con los límites de Structured Outputs de todos los proveedores.

---

### A2. Streaming Progresivo Autenticado (Token-to-UI)

**Checklist:**

- [x] Definir el perfil de streaming A2UI (`JSONL` / eventos SSE `a2ui.chunk`) donde cada chunk firmado forma parte de la hash-chain (`S4`).
- [x] Añadir estado declarativo `pending` / nodo `skeleton` en el catálogo básico (`skeletonComponent`) con transiciones suaves al hidratarse vía `updateDataModel`.
- [x] Implementar un *incremental parser + framer* (`createProgressiveFramer` en core/TS/JS) que convierta el stream de tokens del LLM en frames A2UI firmados en tiempo real.

**Por qué:**

Esperar a que un LLM genere un documento completo de 4 KB antes de mostrar algo produce 2–5 segundos de pantalla en blanco, rompiendo la sensación de inmediatez nativa.

**Para qué:**

Lograr que la UI nativa aparezca en <300 ms y se rellene progresivamente mientras el modelo razona, **sin sacrificar ni un ápice de verificación Ed25519**.

**Cómo:**

1. El servidor envía inmediatamente un frame `createSurface` firmado con la estructura + `skeleton` placeholders.
2. Conforme el LLM emite bloques de componentes o campos de datos, el *framer* valida cada unidad contra el esquema, la firma con la clave delegada efímera y la envía como `updateComponents` / `updateDataModel` (`append: true`).
3. El cliente aplica cada frame verificado en O(1) sin perder foco ni scroll.

**Beneficios:**

- Time-to-First-Useful-UI comparable al streaming de texto, pero con widgets nativos interactivos reales.
- Cero UI no autenticada en pantalla en ningún instante.

**Desventajas y mitigaciones:**

- *Desventaja*: más firmas por segundo durante una generación (ej. 10–30 frames) y posible salto visual (*layout shift*) si los placeholders no reservan altura.
- *Mitigación*: Ed25519 firma/verifica >10,000 ops/s (coste despreciable); exigir dimensiones mínimas en `skeleton` y hacer *batching* temporal de 50–80 ms en el *framer* para no saturar frames de UI.

---

### A3. Cierre Completo de A2UI v1.0 y RPC Bidireccional

**Checklist:**

- [x] Cablear `takeOutbound`/`onOutbound` de `src/sdui/a2ui.ts` al gateway (`/rpc/agent`, `/rpc/response`) y al protocolo MCP (`a2ui_call_renderer`) para cerrar el ciclo completo de `callAgentFunction` ↔ `agentFunctionResponse` y `callRendererFunction` ↔ `rendererFunctionResponse`.
- [x] Cerrar los diferidos declarados de ADR-0222 (`spec/ARCHITECTURE-SPEC.md:1916`):
  - `@index` en el scope de `list{items, fields, renderItem}` (`src/sdui/lower.ts` + `src/sdui/a2ui.ts`).
  - `Slider.steps` → prop `step` en IR (`src/sdui/a2ui.ts`).
  - Propagación de `ValidationResult.{code, severity}` en `@checks`.
  - Enforcement de `allowedParents` / `allowedChildren` cuando un catálogo los declare.
- [x] Proteger `callRendererFunction` con `SignerGrants` (`rendererFunctions: string[]`) para mantener *least privilege* estricto.

**Por qué:**

La parte más poderosa de A2UI v1.0 frente a v0.9 es el RPC bidireccional tipado sin `eval`: el cliente puede pedir cálculos/consultas al agente (`callAgentFunction`) y el agente puede solicitar mediciones o capacidades locales autorizadas al cliente (`callRendererFunction`). Hoy está implementado en `a2ui.ts`, pero desconectado del transporte real.

**Para qué:**

Convertir a Elur en la **implementación de referencia más completa de A2UI v1.0 en plataformas nativas**.

**Cómo:**

- Añadir rutas/eventos `POST /rpc/agent` (cliente → agente con `callId` y PoP) y entrega de `agentFunctionResponse` / `callRendererFunction` por el stream SSE/WS firmado.
- En MCP: exponer `a2ui_call_renderer` y notificaciones de llamadas entrantes `callAgentFunction`.

**Beneficios:**

- Interacciones ricas (autocompletado agéntico, validación en backend, consulta de estado de dispositivo autorizada) sin recargar pantallas ni escribir código ad-hoc por cada caso.

**Desventajas y mitigaciones:**

- *Desventaja*: exige manejo explícito de timeouts, cancelación (`AbortSignal` por `callId`) y correlación de respuestas cuando el cliente se desconecta.
- *Mitigación*: TTL obligatorio por `callId` y limpieza automática en `session_reset` / `destroy()` (principio P7: ownership explícito).

---

### A4. MCP de Nueva Generación (Streamable HTTP + Push Subscriptions + Prompts)

**Checklist:**

- [x] Actualizar el servidor MCP para soportar **MCP Streamable HTTP** (además de `stdio` local) con autenticación Bearer / RFC 9421 para agentes remotos.
- [x] Exponer **MCP Resources** suscribibles:
  - `elur://catalog` (catálogo activo)
  - `elur://surfaces` (lista de superficies montadas y clientes conectados)
  - `elur://surface/{id}/state` (`dataModel` + `rev` + `seq` + `frameHash`)
  - `elur://actions/recent` (flujo de acciones del usuario)
- [x] Implementar **`notifications/resources/updated`** y `resources/subscribe` (push al agente cuando el usuario dispara una acción, sin polling a `sdui_actions`).
- [x] Exponer **MCP Prompts** del proyecto (`design_screen`, `build_form`, `patch_data`) que inyectan automáticamente restricciones y dialecto del proyecto.

**Por qué:**

El servidor MCP actual (`cli/sdui.mjs:1362-1763`) es `stdio` local (solo funciona en la misma máquina del desarrollador) y solo declara `capabilities: { tools: {} }`, forzando al agente a hacer polling manual para enterarse de si el usuario interactuó.

**Para qué:**

Permitir que tanto IDEs locales (Devin, Cursor, Claude Code, Antigravity) como **agentes cloud en producción** conduzcan superficies vivas con baja latencia y eventos push reales.

**Cómo:**

- El servidor generado en Go/TS/JS expone `/mcp` (Streamable HTTP) protegido por el Control Plane.
- `elur sdui mcp` sigue disponible como adaptador `stdio` ligero que habla con `/mcp` del servidor local o remoto.

**Beneficios:**

- Fin del bucle torpe de polling manual de acciones.
- Un mismo servidor sirve a clientes de la app y a agentes MCP remotos.

**Desventajas y mitigaciones:**

- *Desventaja*: no todos los clientes MCP soportan todavía `resources/subscribe` o Streamable HTTP por igual.
- *Mitigación*: mantener `sdui_actions` (polling) y transporte `stdio` como fallback 100% retrocompatible.

---

### A5. Feedback Loop Visual e Interactivo para Agentes (`multi-viewport`, Wireframe Visual, `sdui_simulate`, `sdui_diff`)

**Checklist:**

- [x] Ampliar `sdui_inspect` / `a2ui_inspect` para aceptar `viewports: ["390x844", "768x1024", "1280x800"]` y `fontScales: [1.0, 1.3]` en una sola llamada, devolviendo diagnósticos agrupados por perfil.
- [x] Añadir opción `renderPreview: true` que genere una vista wireframe SVG determinista (`renderWireframeSvg`) desde los rects de `yoga_oracle` + texto/tipo del IR.
- [x] Crear la tool **`sdui_simulate`** (`simulateEnvelope`): ejecuta una secuencia de eventos sintéticos (`press`, `input`, `toggle`, `send`) sobre el reconciler + máquinas de estado + `Expr` en memoria y devuelve el nuevo estado de signals, intents emitidos y cambios de layout.
- [x] Crear la tool **`sdui_diff`** (`diffEnvelopes`): compara la superficie viva actual contra la propuesta (delta de nodos, delta de signals y nuevos intents/módulos requeridos).

**Por qué:**

Un modelo multimodal razona mucho mejor sobre estética, densidad, alineación y contraste cuando puede *ver* el resultado y *probar* flujos interactivos antes de publicarlos al usuario final.

**Para qué:**

Dar a la IA un entorno de verificación completo (estático + geométrico + visual + comportamental) que reduzca a casi cero los errores de UX publicados en vivo.

**Cómo:**

- El renderizador de wireframe/preview lee directamente `{ nodes, rects }` de `yoga_oracle` (WASM) + `style` del IR y pinta un SVG determinista (y rasterizado opcional a PNG en <5 ms sin abrir Chrome).
- `sdui_simulate` reutiliza `mountEnvelope` + `createReconciler` + el test harness DOM-free existente (`@elurjs/universal/testing`, ADR-0199).

**Beneficios:**

- La IA detecta solapes, texto cortado en móvil vs desktop y estados rotos de formularios/statecharts **antes** de que lleguen a un solo dispositivo.
- Coste computacional mínimo (sin Playwright ni navegadores headless).

**Desventajas y mitigaciones:**

- *Desventaja*: las imágenes en respuestas MCP consumen tokens de visión y el wireframe SVG no refleja el shaping tipográfico exacto de cada SO (fuentes nativas de Android vs Windows).
- *Mitigación*: `renderPreview` es opt-in (el agente lo pide solo en cambios estructurales grandes) y marca claramente métricas estimadas (`est: true`) como ya hace el oráculo.

---

### A6. Multi-Superficie, Multi-Agente (`<surface-slot>`) y Catálogos Personalizados Firmados

**Checklist:**

- [x] Introducir las primitivas de `<surface-slot>` (`createSurfaceSlot`, `createSurfaceHost`) en el core SDUI para montar N regiones independientes simultáneamente dentro de una misma pantalla o layout.
- [x] Permitir políticas por slot: distintos `trustedSigners` / `allowedDelegations`, `grants` aislados y `SeqStore` independiente por `surfaceId`.
- [x] Implementar **`defineCatalogComponent`** y el formato de **Catálogo Externo Firmado** (`SignedCatalogManifest`: `catalogId`, `version`, esquema de props, `allowedParents`/`allowedChildren`, `fallback`, firma Ed25519).
- [x] Implementar el Registry de catálogos (`createCatalogRegistry`) en el cliente y soporte en `compileSduiSchema` / `sdui_schema` para que la IA descubra y use componentes nativos propios de cada empresa con total seguridad.

**Por qué:**

Las apps reales no son una única pantalla monolítica controlada por una sola IA. Combinan chrome compilado + múltiples regiones dinámicas (ej. panel de recomendaciones, asistente lateral, tarjeta de alerta, flujo de formulario) y necesitan sus propios componentes de marca (gráficas, mapas, tarjetas financieras).

**Para qué:**

Escalar de demos de una pantalla a aplicaciones complejas multi-agente con identidad visual propia y aislamiento de privilegios por región.

**Cómo:**

```ts
// En el shell compilado de la app:
ui`
  <row style=${{ flex: 1 }}>
    <surface-slot id="nav-promo" policy=${promoPolicy} fallback=${defaultPromo} />
    <surface-slot id="main-canvas" policy=${mainAgentPolicy} fallback=${loadingView} />
    <surface-slot id="copilot" policy=${copilotPolicy} />
  </row>
`;
```

- Cada componente custom se registra en el cliente con `registerCatalogComponent("https://miapp.com/ui/v1", "MetricCard", MetricCardImpl)` y su esquema se exporta a `contracts/catalog.custom.json` para que el servidor y la IA lo validen.

**Beneficios:**

- Composición limpia entre ingeniería de producto (design system nativo) e IA (orquestación y personalización).
- Aislamiento de fallos y seguridad: un error o rechazo de firma en `nav-promo` nunca tumba `main-canvas`.

**Desventajas y mitigaciones:**

- *Desventaja*: si un cliente antiguo no tiene implementado un componente custom de un catálogo nuevo, podría fallar al montar.
- *Mitigación*: exigir `fallback` declarativo en nodos de catálogo externo y negociar la lista de `catalogIds` soportados dentro de `SduiProfile`.

---

### A7. Transporte Realtime Nativo (SSE/WebSocket) y Modo Offline-First

**Checklist:**

- [x] Especificar e implementar el módulo `"realtime"` (`realtimeModuleDef`, `createRealtimeClient`, `computeBackoffMs`) sobre `NATIVE_ABI_VERSION` con preferencia nativo SSE/WS → Web `EventSource` → fallback long-polling.
- [x] Reconexión automática con `Last-Event-ID`, backoff exponencial + jitter y fallback a long-polling solo si el entorno bloquea streams.
- [x] Añadir capa de **caché firmada offline** en el cliente (`createSduiCacheStore` + `createActionOutbox` sobre `kv`): guarda el último envelope/checkpoint verificado, valida `notAfter` al arrancar offline y encola acciones firmadas con PoP para sincronización al reconectar.

**Por qué:**

Un polling HTTP cada 400 ms (`cli/create-app.mjs:947`) impide llevar una app móvil a producción (drena batería, activa la radio celular constantemente y desperdicia ancho de banda del servidor).

**Para qué:**

Lograr actualizaciones nativas en tiempo real (<50 ms) con consumo energético mínimo y resiliencia real ante cortes de red móvil.

**Cómo:**

- El host nativo mantiene una única conexión persistente multiplexada para todas las superficies activas de la app (evitando abrir N sockets para N slots).
- Al reconectar, envía `{ surfaces: { home: lastSeq, copilot: lastSeq } }` y recibe únicamente los frames faltantes (`prevHash`-verificados).

**Beneficios:**

- Reducción >95% de peticiones HTTP inútiles en reposo y menor latencia de actualización.
- Experiencia móvil indistinguible de una app 100% local incluso en redes inestables.

**Desventajas y mitigaciones:**

- *Desventaja*: requiere implementar bindings nativos en 3 hosts (Kotlin/Android, C++/Linux, C++/Windows) y actualizar el TCK de plataforma.
- *Mitigación*: especificar primero un contrato mínimo `streamOpen`/`streamClose` + evento de frame sobre el bus de eventos de módulos existente (ADR-0076), reutilizando OkHttp/libsoup/WinHttp que ya están presentes en los hosts.

---

### A8. Puente Bidireccional IA ↔ Código (`elur sdui eject` y `elur sdui promote`)

**Checklist:**

- [x] Implementar **`elur sdui eject <file|surface> --out src/screens/MiPantalla.ts`** (`ejectEnvelopeToTs`, `ejectA2uiToTs`): genera código TypeScript idiomático de Elur (`ui\`...\``, `signal`, handlers tipados y máquinas de estado) a partir de un envelope SDUI o una superficie A2UI.
- [x] Implementar **`elur sdui promote <src/screens/MiPantalla.ts> --out docs/mi-pantalla.envelope.json`** (`promoteUiSourceToEnvelope`): analiza el subconjunto declarativo de `ui\`...\`` y lo exporta como envelope SDUI v2 semilla (fail-closed ante lógica imperativa).
- [x] Integrar pruebas de equivalencia (`checkEjectPromoteEquivalence`): verificar que el IR producido por el código `ejected` es estructuralmente equivalente al IR bajado del envelope original.

**Por qué:**

Una preocupación frecuente al adoptar SDUI/A2UI es quedar atrapado ("¿y si luego quiero mantener esta pantalla como código normal, o al revés?"). Como en Elur tanto `ui\`...\`` como SDUI/A2UI convergen exactamente al mismo `IRDocument`, la conversión bidireccional es natural.

**Para qué:**

Unificar prototipado agéntico en vivo con ingeniería de software tradicional sin reescrituras manuales.

**Cómo:**

- `eject`: recorre el `RichNode` / A2UI graph y emite TypeScript formateado preservando `id`, `style`, `signals`, `when`/`switch`, `list` y stubs tipados para cada `emit`.
- `promote`: usa el AST de TypeScript para traducir plantillas `ui\`...\`` puramente declarativas (sin closures arbitrarias) al dialecto SDUI, reportando diagnósticos claros si encuentra lógica imperativa no serializable.

**Beneficios:**

- La IA puede diseñar e iterar una pantalla en vivo en minutos en Android/Web/Desktop y el equipo puede congelarla en Git con un comando.
- Elimina el miedo al *lock-in* en UI dinámica.

**Desventajas y mitigaciones:**

- *Desventaja*: `promote` no puede convertir lógica imperativa arbitraria de JS a `Expr` total.
- *Mitigación*: ser honesto y *fail-closed* — `promote` solo acepta el subconjunto declarativo y sugiere explícitamente qué expresiones convertir en `emit` o signals.

---

## 7. Bloque 4 — Ecosistema, Observabilidad y Gobernanza del Estándar

### E1. Adaptadores A2A (Agent-to-Agent) y AG-UI

**Checklist:**

- [x] Implementar adaptador **AG-UI → Elur A2UI/SDUI** (`createAguiAdapter`, `POST /interop/ag-ui`) en core, `@elurjs/sdui-server` y `elur-sdui-go` para traducir eventos de ejecución de agentes (`STATE_DELTA`, `TOOL_CALL_*`, `TEXT_MESSAGE_*`, `CUSTOM`) en superficies nativas firmadas.
- [x] Implementar soporte de **A2A Agent Card** (`buildA2aAgentCard`, `GET /.well-known/agent.json`) declarando capacidad `ui.extensions: ["a2ui/1.0", "elur-sdui/2.0"]` para que agentes remotos descubran y emitan UI nativa hacia clientes Elur.

**Por qué:**

El ecosistema agéntico converge alrededor de tres capas abiertas: **MCP** (agente ↔ herramientas), **A2A** (agente ↔ agente) y **A2UI / AG-UI** (agente ↔ interfaz de usuario). Ningún framework ofrece hoy un renderer verdaderamente nativo (Web + Android + Linux + Windows + futuro iOS) que conecte las tres capas con verificación criptográfica.

**Para qué:**

Posicionar a Elur Universal como el **estándar de facto de renderizado nativo seguro** para cualquier agente del ecosistema, independientemente del framework de agentes que use el desarrollador (LangGraph, CrewAI, ADK, Mastra, OpenAI Agents, Microsoft Foundry, etc.).

**Beneficios:**

- Adopción externa sin exigir que el usuario reescriba sus agentes.
- Efecto de red: cada nuevo agente compatible con A2A/A2UI puede renderizar en apps Elur nativas.

**Desventajas y mitigaciones:**

- *Desventaja*: especificaciones externas (A2A, AG-UI, A2UI) siguen evolucionando rápido.
- *Mitigación*: mantenerlas como **adaptadores sobre el núcleo estable** (`IR_VERSION` + `SDUI_VERSION`), exactamente como ya se hizo en `src/sdui/a2ui.ts`, protegiendo el core de churn externo.

---

### E2. Observabilidad End-to-End con OpenTelemetry

**Checklist:**

- [x] Propagar `traceparent` (W3C Trace Context: `parseTraceparent`, `formatTraceparent`, `createChildTraceparent`, `PropagateTraceparent`) en core y en los gateways TS/JS y Go.
- [x] Emitir métricas estándar opt-in en core y SDKs Go/TS/JS (`createSduiTelemetry`, `GET /metrics`): latencia de inspección/firma, tasa de rechazo por regla, clientes conectados y ratio de parches O(1) vs remounts.

**Por qué:**

Cuando una UI es generada dinámicamente por IA y distribuida a múltiples plataformas, depurar por qué un usuario vio un layout degradado o por qué se rechazó un frame exige trazabilidad distribuida real.

**Para qué:**

Operabilidad enterprise: alertas tempranas si un prompt o actualización de modelo dispara errores de `yoga_oracle`, aumenta remounts innecesarios o genera rechazos de `grants`.

**Beneficios:**

- Visibilidad objetiva del costo, latencia y calidad visual de los agentes en producción.
- Integración nativa con Grafana, Datadog, Honeycomb, Jaeger y Cloud Trace.

**Desventajas y mitigaciones:**

- *Desventaja*: sobrecarga si se envían spans detallados desde cada dispositivo móvil.
- *Mitigación*: muestreo configurable (`samplingRate`) en cliente y telemetría desactivada por defecto salvo opt-in explícito.

---

### E3. Publicación del Estándar Abierto (`elur-sdui-spec`) y Conformidad Externa

**Checklist:**

- [x] Extraer y preparar la especificación independiente del wire, criptografía, gateway y TCK (`spec/elur-sdui-spec/`) bajo licencia abierta consistente con ADR-0173 (CC-BY-4.0 + OWFa 1.0).
- [x] Documentar y enlazar el corpus de **vectores de prueba cross-language** (`tests/corpus/crypto-v2.json` + `spec/elur-sdui-spec/CONFORMANCE.md`).
- [x] Publicar guías de referencia (`spec/elur-sdui-spec/GUIDES.md`) con ejemplos completos en **Go + Android/Web**, **TypeScript + Cloudflare Workers + Web/Windows** y **Agente IA A2UI v1.0 multi-superficie**.

**Por qué:**

Un formato propietario dentro de un solo repositorio no se convierte en estándar. Se convierte en estándar cuando **cualquier tercero puede implementar un servidor, un catálogo o un host desde la especificación y certificarse automáticamente con el TCK**.

**Para qué:**

Consolidar la tesis de `ARCHITECTURE-SPEC.md` §1.1 (principio P1 y P8) también en Capa 8: ser la referencia técnica verificable de UI segura conducida por IA.

**Beneficios:**

- Confianza institucional para equipos que evalúan riesgo de adopción a largo plazo.
- Facilita contribuciones de comunidad en otros lenguajes de servidor (Rust, Python, Elixir, .NET) sin tocar el core.

**Desventajas y mitigaciones:**

- *Desventaja*: obliga a respetar estabilidad de versiones y procesos RFC más formales una vez publicado `v2`.
- *Mitigación*: validar primero las Fases 1–3 con aplicaciones reales propias y de terceros antes de congelar `SDUI_VERSION 2` y `SDUI_GATEWAY_VERSION 1`.

---

## 8. Matriz Resumen de Impacto vs. Complejidad

| Propuesta | Impacto estratégico | Complejidad | Prioridad recomendada |
| --- | --- | --- | --- |
| **S1–S6** (Crypto v2, JCS, Auth, Delegación, Hash-Chain, Anti-Rollback, PoP) | Crítico (habilita producción real) | Media-Alta | **Fase 1 (Inmediata)** |
| **G1–G2** (Spec Gateway + Server TCK + `yoga_oracle` WASM) | Muy alto (desbloquea multi-lenguaje) | Media | **Fase 2** |
| **G3–G4** (`elur create --server go\|ts\|js` + SDKs) | Muy alto (adopción real de devs) | Alta | **Fase 2** |
| **A1 + A4 + A5** (Constrained Schemas + MCP HTTP/Push + Visual/Simulate) | Muy alto (estándar DX con IA) | Media | **Fase 3** |
| **A2 + A3 + A6 + A7** (Streaming + RPC v1.0 + Multi-Slot + SSE/WS nativo) | Alto (experiencia nativa completa) | Alta | **Fase 3** |
| **A8 + S7 + E1–E3** (Eject/Promote + HPKE/PQC + A2A/AG-UI + OTel + RFC) | Diferenciador único a largo plazo | Media-Alta | **Fase 4** |

---

## 9. Reglas de Compatibilidad y Disciplina de Contrato

Toda implementación derivada de esta propuesta deberá respetar las reglas vigentes del proyecto (`framework/AGENTS.md` y `spec/ARCHITECTURE-SPEC.md`):

1. **Un ADR por cada cambio de contrato** (`docs/adr/0227-*.md` en adelante) y bump explícito de versión donde corresponda (`SDUI_VERSION`, `NATIVE_ABI_VERSION`, `SDUI_GATEWAY_VERSION`).
2. **DOM-free obligatorio** en todo lo que viva en `src/sdui/` (verificado por `bun run test:parity` bajo QuickJS-ng y compatible con Hermes HBC 99).
3. **Fail-closed por defecto**: ante ausencia de firma, clave no confiable, cadena rota, fallo de persistencia de `SeqStore` o capacidad no soportada, siempre diagnóstico tipado y rechazo explícito — nunca degradación silenciosa.
4. **Evidencia verificable (P8)**: cada hito se cierra con tests unitarios, paridad, TCK (host o server) y mediciones reales fechadas.
