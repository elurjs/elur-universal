# `@elurjs/sdui-server`

SDK oficial de servidor SDUI v2 / A2UI v1.0 (`SDUI_GATEWAY_VERSION 1`) para **TypeScript y JavaScript ESM** sobre estándares Web (`fetch(Request) -> Response`, Node 20+, Bun, Deno, Cloudflare Workers).

## Capacidades

- Gateway completo certificado en `GW-T3` (`/serve`, `/publish`, `/poll`, `/stream` SSE, `/session`, `/action` PoP+WYSIWYS, `/admin/keyset`, `/admin/epoch-reset`, `/rpc/agent`, `/rpc/response`, `/mcp` Streamable HTTP).
- Interoperabilidad A2A (`GET /.well-known/agent.json`), AG-UI (`POST /interop/ag-ui`) y OpenTelemetry (`traceparent` + `GET /metrics`).
- Stores persistentes: `createMemoryStore`, `createSqliteStore` (WAL nativo sin dependencias), `createPostgresStore`, `createRedisStore`.
- Firmantes: `createPemSigner`, `createWebCryptoSigner`, `createAwsKmsSigner`, `createGcpKmsSigner`, `createVaultTransitSigner`, `createKmsSignerAdapter`.
- Confidencialidad HPKE RFC 9180 (`createNodeHpkeProvider`, `generateX25519KeyPair`) y rasterizador PNG (`renderWireframePng`, `makeMcpImageBlock`).

```ts
import { createSduiGateway, createWebCryptoSigner, toNodeHandler } from "@elurjs/sdui-server";
import { createServer } from "node:http";

const signer = await createWebCryptoSigner("app");
const gw = createSduiGateway({ appId: "com.miempresa.app", signer, authToken: process.env.ELUR_PUBLISH_TOKEN });
createServer(toNodeHandler(gw)).listen(8471);
```
