# `elur-sdui-spec` — Especificación Abierta de UI Nativa Segura Conducida por IA

- **Versiones normativas**: `IR_VERSION 10` · `SDUI_VERSION 2` · `A2UI_WIRE_VERSION 2` · `SDUI_GATEWAY_VERSION 1`
- **Licencia de la especificación**: CC-BY-4.0 + OWFa 1.0 (consistente con ADR-0173, ver [`LICENSE-SPEC.md`](./LICENSE-SPEC.md))
- **ADRs normativos**: ADR-0227 a ADR-0238

## 1. Documentos Normativos del Estándar

| Artefacto | Propósito | Ruta |
| --- | --- | --- |
| **Arquitectura y Wire IR/SDUI** | Contrato general, IR v10, dialecto SDUI y modelo de seguridad | [`../ARCHITECTURE-SPEC.md`](../ARCHITECTURE-SPEC.md) |
| **Especificación del Gateway v1** | Endpoints Data Plane / Control Plane, Auth RFC 9421, PoP/WYSIWYS, SSE, MCP HTTP, niveles `GW-T1..GW-T3` | [`../SDUI-GATEWAY-SPEC.md`](../SDUI-GATEWAY-SPEC.md) |
| **OpenAPI 3.1** | Contrato HTTP formal del Gateway | [`../gateway.openapi.yaml`](../gateway.openapi.yaml) |
| **AsyncAPI 3.0** | Contrato de eventos realtime (SSE/WebSocket) | [`../gateway.asyncapi.yaml`](../gateway.asyncapi.yaml) |
| **Catálogo Canónico JSON** | Fuente única de verdad (nodos, props, Expr, A2UI v0.9/v1.0) | [`../catalog.v1.json`](../catalog.v1.json) |
| **Corpus Criptográfico Cross-Language** | Vectores deterministas RFC 8785 JCS, SHA-256, Ed25519, Hash-Chain, Delegation, EpochReset, Action PoP, RFC 9421 | [`../../tests/corpus/crypto-v2.json`](../../tests/corpus/crypto-v2.json) |
| **Conformidad y Certificación** | Cómo certificar servidores, catálogos y hosts de terceros | [`./CONFORMANCE.md`](./CONFORMANCE.md) |
| **Guías de Referencia** | Go + Android/Web, TS/Cloudflare Workers + Web/Windows y Agente A2UI v1.0 multi-superficie | [`./GUIDES.md`](./GUIDES.md) |

## 2. Garantías Fundamentales del Estándar

1. **Verificación criptográfica cross-language (ADR-0227)**: RFC 8785 (JCS) obligatorio, domain separation explícita (`elur.sdui.envelope.v2\0`, `elur.a2ui.frame.v2\0`, `elur.action.v1\0`, `elur.keyset.v1\0`, `elur.delegation.v1\0`, `elur.epoch.reset.v1\0`, `elur.audit.checkpoint.v1\0`, `elur.hpke.aad.v1\0`), context binding (`aud`/`docId`/`surfaceId`/`tenant`/`sessionId`) y modo binario CBOR/COSE_Sign1.
2. **Cadena de confianza y delegación UCAN (ADR-0229)**: `Root → SignedKeyset (TUF M-of-N) → DelegationToken` con atenuación `clientPolicy.grants ∩ delegatedGrants`.
3. **Anti-rollback irrompible y WYSIWYS (ADR-0228)**: `SignedEpochReset` firmado por Root Key, `kvEpochSeqStore` durable y acciones PoP con `frameHash`.
4. **Confidencialidad y agilidad PQC opt-in (ADR-0236)**: HPKE (RFC 9180 X25519+HKDF-SHA256+AES-256-GCM/ChaCha20-Poly1305), firmas híbridas `ed25519+ml-dsa-65` (FIPS 204) y Transparency Log Merkle RFC 6962.
5. **Interoperabilidad abierta (ADR-0233..0238)**: Constrained Decoding (`json-schema`/`openai`/`anthropic`/`gemini`/`gbnf`), MCP Streamable HTTP + Push, A2UI v1.0 RPC bidireccional, AG-UI, A2A Agent Card y W3C Trace Context / OpenTelemetry.
