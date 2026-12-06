# Conformidad y Certificación (`elur-sdui-spec`)

## 1. Certificación de Servidores (`elur sdui tck-server`)

Un servidor de cualquier lenguaje es conforme a `SDUI_GATEWAY_VERSION 1` cuando pasa el Server TCK contra un endpoint vivo:

```bash
# Certificación completa GW-T3 (Data Plane + Crypto v2 + SSE + MCP Streamable HTTP)
elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3 --key ./contracts/keys/dev-agent.key --out server-tck-report.json
```

### Niveles de Conformidad

- **`GW-T1`** *(obligatorio en todo gateway)*: `GET /`, `POST /publish`, `POST /serve` (negociación de perfil, ETag 304, fail-closed en versión futura), `GET /poll`, límites de cuerpo (`413`) y aislamiento Control Plane.
- **`GW-T2`** *(obligatorio para producción firmada)*: Criptografía v2 (JCS RFC 8785, rechazo de firmas alteradas, context binding `aud`/`docId`), Hash-Chained Frames A2UI (`prevHash` verificado), `POST /session` + `POST /action` PoP/WYSIWYS, `POST /admin/keyset`, `POST /admin/epoch-reset` y autenticación RFC 9421 / Bearer.
- **`GW-T3`** *(obligatorio — Realtime + MCP Streamable HTTP + Interop; cada punto se ejecuta y verifica en `elur sdui tck-server --tier GW-T3`)*:
  - Streaming realtime SSE (`GET /stream` con `text/event-stream` y evento inicial `data:`).
  - MCP Streamable HTTP (`POST /mcp`): `initialize` (`serverInfo.name` + `capabilities`), `tools/list` (al menos 1 herramienta con `name`), `resources/list` (`resources[]`), `prompts/list` (al menos 1 prompt con `name`) y `prompts/get` (`messages[]`).
  - A2A Agent Card (`GET /.well-known/agent.json` con `name` y `capabilities`).
  - Interoperabilidad AG-UI (`POST /interop/ag-ui` aceptando eventos estándar y devolviendo `200`).
- **`GW-T3+verify`** *(extensión opcional de verificación in-process — activable con `--verify-tools` en `elur sdui tck-server`)*:
  - Herramientas MCP de oráculo/simulación `sdui_schema`, `sdui_simulate` y `sdui_diff` (provistas por `@elurjs/sdui-server` en TS/JS y por el servidor local `elur sdui mcp`; opcionales en gateways ligeros Go/Python sin runtime JS/WASM embebido).

## 2. Verificación Criptográfica Cross-Language

Toda implementación de SDK o host debe verificar byte a byte todos los vectores de [`../../tests/corpus/crypto-v2.json`](../../tests/corpus/crypto-v2.json):

- `jcs` (RFC 8785: números flotantes, `-0`, escapes Unicode, orden UTF-16).
- `sha256` (hex y base64url).
- `sduiEnvelopeV2` y `a2uiFrameV2` (domain separation + firma Ed25519 + `frameHash`).
- `keysetV1`, `delegationV1`, `epochResetV1`, `actionV1` y `rfc9421`.

## 3. Sincronización de Catálogo

En CI, cualquier cambio en el core debe mantener `spec/catalog.v1.json` sincronizado:

```bash
bun run check:catalog-sync
```
