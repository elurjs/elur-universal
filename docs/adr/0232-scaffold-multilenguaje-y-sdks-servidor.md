# ADR-0232 — `elur create --mode universal-ai|hybrid|static --server go|ts|js|none` y SDKs oficiales de servidor (`@elurjs/sdui-server` y `github.com/elurjs/elur-sdui-go`)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

`elur create --template sdui` únicamente generaba la app cliente y delegaba el servidor en `elur sdui gateway` del CLI, impidiendo a los equipos escribir lógica de backend propia (DB, auth, KMS, pipelines LLM) en el lenguaje de su stack.

## Decisión

1. **SDK oficial TypeScript / JavaScript (`packages/sdui-server`, `@elurjs/sdui-server`)**:
   - Núcleo Web-Standard (`fetch(Request) -> Promise<Response>`, `ReadableStream` SSE, WebCrypto Ed25519) ejecutable en Node 20+, Bun, Deno, Cloudflare Workers y Vercel Edge, con adaptador `toNodeHandler` para `node:http`.
   - Interfaces pluggables `SduiServerStore` (`createMemoryStore`), `SduiSigner` (`createPemSigner`, `createWebCryptoSigner`, `createKmsSignerAdapter`), builders tipados y endpoint `/mcp` Streamable HTTP.
   - Certificado contra `elur sdui tck-server` en niveles `GW-T1`, `GW-T2` y `GW-T3`.
2. **SDK oficial Go (`server-sdks/go`, `github.com/elurjs/elur-sdui-go`, Go 1.23+)**:
   - Cero dependencias externas en core (`net/http`, `crypto/ed25519`, `crypto/sha256`, `encoding/json`), serializador normativo RFC 8785 (`jcs.go`), Crypto v2 completo (`crypto.go`, RFC 9421, PoP/WYSIWYS, Keyset, EpochReset), `SSEHub` concurrente con backpressure, `Oracle` interface y `/mcp` Streamable HTTP.
   - Verificado byte-a-byte contra `tests/corpus/crypto-v2.json` y certificado en vivo contra `elur sdui tck-server` en niveles `GW-T1`, `GW-T2` y `GW-T3`.
3. **Scaffold multi-lenguaje en `elur create` (`cli/create-app.mjs`, `cli/create-server-templates.mjs`)**:
   - Nuevas banderas: `--mode universal-ai|hybrid|static`, `--server go|ts|js|none`, `--auth dev-token|rfc9421|jwt`, `--store memory|sqlite|postgres|redis`.
   - Genera un workspace limpio con `elur.workspace.json`, `contracts/{policy.json,catalog.custom.json,keys/}`, `app/` (cliente Elur endurecido v2) y `server/` (código delgado y editable en Go, TS o JS que delega el protocolo al SDK oficial).
   - `--template sdui` y `--template default` permanecen 100% retrocompatibles.

## Consecuencias

- Los desarrolladores poseen su servidor en Go, TypeScript o JavaScript desde el minuto cero con la misma semántica criptográfica, pruebas TCK y paridad multiplataforma.
