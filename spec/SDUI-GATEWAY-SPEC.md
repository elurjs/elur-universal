# Elur SDUI/A2UI Gateway Specification (`SDUI_GATEWAY_VERSION 1`)

- **Status**: Normative (ADR-0230)
- **Contract version**: `SDUI_GATEWAY_VERSION = 1`
- **Dependencies**: `SDUI_VERSION 2` (legacy `1`), `A2UI_WIRE_VERSION 2` (legacy `1`), `IR_VERSION 10`, `spec/catalog.v1.json`, `tests/corpus/crypto-v2.json`
- **Machine-readable contracts**: `spec/gateway.openapi.yaml` (HTTP OpenAPI 3.1), `spec/gateway.asyncapi.yaml` (SSE/WS AsyncAPI 3.0)

## 1. Plane Separation (ADR-0228)

A conformant server separates endpoints into two logical planes:

- **Data Plane** (public-facing, **MUST NOT** require or hold private signing keys; supports optional multi-user auth via `Authorization: Bearer <jwt>` / session cookie / `/stream?access_token=` with strict `(tenantId, userId, surfaceId)` scope isolation and `^[A-Za-z0-9_-]+$` identifier validation per ADR-0242/0243):
  - `GET /` (or `/health`) — health & metadata (`{ ok, gatewayVersion, rev, seqFloor, epoch, aud }`)
  - `GET /.well-known/agent.json` — A2A Agent Card (`GW-T3`)
  - `GET /metrics` — OpenTelemetry metrics & Merkle audit log summary
  - `POST /serve` — profile negotiation (`live` / `static` / `304 Not Modified` / `409`)
  - `GET /poll` — incremental or snapshot polling (`?since=N&epoch=E&surfaceId=S`; rejects non-`DOC_ID_RE` `surfaceId` with `400`)
  - `GET /stream` — Server-Sent Events (`text/event-stream`) with `Last-Event-ID` resumption and per-user scope filtering
  - `POST /session` — client Proof-of-Possession public key registration (authenticated when `requireUserAuth` is enabled; rejects overwriting an existing `sessionId` with `409`)
  - `POST /action` — client-to-agent event delivery (supports PoP + WYSIWYS `frameHash` + `untrustedInputPaths`)
  - `POST /rpc/agent` — bidirectional A2UI v1.0 client-to-agent function call (authenticated when user auth / PoP is enabled)
  - `GET /keyset.json` — current Root-signed TUF keyset
- **Control Plane** (authenticated via RFC 9421 Ed25519 HTTP Message Signatures with mandatory `created` + query-covered `@path`, Bearer token, or mTLS; **MUST** be disabled when `--data-plane-only` is active):
  - `POST /publish` — publish pre-signed SDUI envelopes or A2UI frames (enforces schema, signature, context binding, monotonic `seq`, and A2UI `prevHash` continuity; caller MUST NOT widen server `manifest`)
  - `GET /actions` — inspect/drain recent client actions (with `isolated: { verifiedContext, untrustedUserData }` when `untrustedInputPaths` is present)
  - `POST /rpc/response` — push A2UI v1.0 `agentFunctionResponse` / `callRendererFunction` to connected clients
  - `POST /admin/keyset` — update Root-signed `SignedKeyset` (rejects rollback and missing `rootPublicKey`)
  - `POST /admin/epoch-reset` — verify and broadcast Root-signed `SignedEpochReset`
  - `POST /mcp` — MCP Streamable HTTP endpoint (`GW-T3`; tools, resources, prompts)
  - `POST /interop/ag-ui` — AG-UI event bridge to A2UI v1.0 (`GW-T3`)

## 2. Cryptographic & Integrity Invariants

1. **RFC 8785 (JCS)** canonical JSON serialization MUST match `tests/corpus/crypto-v2.json` byte-for-byte.
2. **Domain Separation** prefixes (`\0`-terminated):
   - `elur.sdui.envelope.v2\0`
   - `elur.a2ui.frame.v2\0`
   - `elur.action.v1\0`
   - `elur.keyset.v1\0`
   - `elur.delegation.v1\0`
   - `elur.epoch.reset.v1\0`
3. **Anti-Rollback**: `POST /publish` MUST reject `seq < seqFloor` with HTTP `409` and diagnostic rule `sdui.env.rollback`.
4. **Hash-Chained Frames**: For `a2ui >= 2` incremental frames (`append: true`) carrying `prevHash`, the server MUST verify `prevHash === lastFrameHash(surfaceId)` and reject mismatches with HTTP `409` (`sdui.a2ui.chain_broken`).
5. **No Open Auto-Sign**: A server MUST NOT auto-sign unsigned `/publish` requests in production or when listening on non-loopback interfaces.

## 3. Conformance Tiers (Server TCK — `elur sdui tck-server`)

| Tier | Scope | Required Checks |
| --- | --- | --- |
| **GW-T1** | Core SDUI/A2UI Gateway | `GET /`, CORS `OPTIONS`, `POST /publish` (SDUI + A2UI), `POST /serve` live + `304` ETag + `409` incompatible profile + `400` invalid envelope, `GET /poll` snapshot + O(1) delta, `POST /action` validation + `GET /actions`, `413` body limit |
| **GW-T2** | Production Crypto & Auth | Control Plane auth (`401` unauthenticated; Bearer & RFC 9421 accepted), Ed25519 v2 verification & forged sig rejection (`400`), `aud`/`docId` context binding rejection (`400`), `seq` rollback (`409`), A2UI v2 `prevHash` chain verification & break (`409`), `POST /session` + PoP/WYSIWYS `/action` + `untrustedInputPaths` isolation, `POST /admin/keyset` + `GET /keyset.json`, `POST /admin/epoch-reset` |
| **GW-T3** | Realtime & Agentic | `GET /stream` SSE delivery + `Last-Event-ID`, `POST /mcp` Streamable HTTP (`initialize`, `tools/list`, `resources/list`, `prompts/list`, `prompts/get`), `GET /.well-known/agent.json` (A2A Agent Card), `POST /interop/ag-ui` (AG-UI bridge), plus optional `--verify-tools` (`GW-T3+verify`: `sdui_schema`, `sdui_simulate`, `sdui_diff`) |
