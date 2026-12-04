# Guías de Referencia (`elur-sdui-spec`)

## Guía 1 — Go + Android / Web (`elur create --mode universal-ai --server go`)

1. Generar el workspace completo:
   ```bash
   elur create mi-app-go --mode universal-ai --server go --auth bearer --store memory
   cd mi-app-go
   ```
2. Levantar el servidor Go (zero-dependency core, JCS RFC 8785, SSE hub, MCP HTTP, A2A Agent Card y AG-UI):
   ```bash
   cd server && go run ./cmd/server
   ```
3. Certificar el servidor en vivo con el Server TCK:
   ```bash
   elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3 --key ./contracts/keys/dev-agent.key
   ```
4. Ejecutar la app en Web o Android conectada al mismo gateway (`/stream` + PoP en `/action`):
   ```bash
   cd ../app && npm run dev
   ```

## Guía 2 — TypeScript + Cloudflare Workers / Edge + Web / Windows

1. Generar el workspace TS:
   ```bash
   elur create mi-app-ts --mode universal-ai --server ts --auth rfc9421 --store memory
   ```
2. Exportar el handler Web-Standard (`Request -> Response`) de `@elurjs/sdui-server` en Workers / Bun / Deno / Node:
   ```ts
   import { createSduiGateway } from "@elurjs/sdui-server";
   const gw = createSduiGateway({ appId: "com.miapp.edge", enableTelemetry: true });
   export default { fetch: gw.fetch };
   ```
3. Activar confidencialidad HPKE para superficies con PII usando `createNodeHpkeProvider()` + `sealSensitivePayload()` / `openSensitivePayload()`.

## Guía 3 — Agente IA A2UI v1.0 Multi-Superficie (Constrained Decoding + MCP + AG-UI + Eject)

1. Compilar la gramática de constrained decoding para el modelo:
   ```bash
   elur sdui schema --format openai --profile compact --version 1.0
   ```
2. Descubrir capacidades vía A2A (`GET /.well-known/agent.json`) o conectar el agente a `POST /mcp` (`resources/subscribe`, `sdui_inspect`, `sdui_simulate`, `sdui_diff`, `a2ui_publish`, `a2ui_call_renderer`) o enviar eventos AG-UI a `POST /interop/ag-ui`.
3. Aislar múltiples agentes en pantalla con `createSurfaceHost()` + `createSurfaceSlot()` (políticas, grants y `SeqStore` independientes por slot) y componentes de marca firmados con `defineCatalogComponent` + `verifyCatalogManifest`.
4. Cuando una pantalla prototipada por la IA madure, congelarla a código TypeScript en Git:
   ```bash
   elur sdui eject docs/home.envelope.json --out app/src/screens/HomeScreen.ts --name HomeScreen
   ```
   Y promover una pantalla declarativa `ui\`...\`` de vuelta a SDUI cuando se quiera volver a iterar en vivo:
   ```bash
   elur sdui promote app/src/screens/HomeScreen.ts --out docs/home.envelope.json --doc-id home --aud com.miapp
   ```
