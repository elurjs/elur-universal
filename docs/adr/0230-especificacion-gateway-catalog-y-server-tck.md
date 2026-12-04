# ADR-0230 — Especificación normativa del Gateway (`SDUI_GATEWAY_VERSION 1`), `spec/catalog.v1.json` y Server TCK (`elur sdui tck-server`)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

Hasta hoy las reglas del gateway HTTP/SSE vivían implícitas dentro de `cli/sdui.mjs`. Para soportar implementaciones de servidor oficiales y de terceros en Go, TypeScript, JavaScript (y futuros runtimes como Rust o Python) sin divergencias de protocolo ni criptografía, se necesita aplicar al lado servidor la misma disciplina de contrato + TCK certificable que Elur aplica a los hosts cliente (principios P1 y P8).

## Decisión

1. **Contrato normativo `SDUI_GATEWAY_VERSION = 1`**:
   - Especificación humana: `spec/SDUI-GATEWAY-SPEC.md`.
   - Contratos legibles por máquina: `spec/gateway.openapi.yaml` (OpenAPI 3.1) y `spec/gateway.asyncapi.yaml` (AsyncAPI 3.0 para `/stream`).
   - Tres niveles de conformidad: `GW-T1` (básico SDUI/A2UI + negociación + ETag/304 + `/poll` + `/action`), `GW-T2` (criptografía v2 JCS/Ed25519 + domain separation + context binding + anti-rollback 409 + hash-chain `prevHash` 409 + auth Control Plane Bearer/RFC 9421 + PoP/WYSIWYS + keyset/epoch-reset), `GW-T3` (SSE realtime + MCP Streamable HTTP + oráculo Yoga).
2. **Fuente única de verdad `spec/catalog.v1.json` (`cli/gen-catalog-spec.mjs`)**:
   - Generada automáticamente desde `ELEMENT_CATALOG`, `PROPS_CAPABILITY`, `STRICT_FLEXBOX_KEYS`, `SEMANTIC_PROPS`, `EXPR_OPS`, `EXPR_SIGNATURES`, `A2UI_CATALOG_SPEC` y `SIG_DOMAINS`.
   - Scripts `bun run gen:catalog-spec` y `bun run check:catalog-sync` verifican en CI que ningún SDK ni especificación quede desfasado respecto al core.
3. **Server TCK ejecutable (`cli/tck-server.mjs` → `elur sdui tck-server`)**:
   - Batería automatizada que certifica cualquier servidor HTTP en ejecución (`--url http://...`, `--tier GW-T1|GW-T2|GW-T3`) y emite un reporte estructurado `server-tck-report.json` verificable.

## Consecuencias

- Cualquier implementación de servidor (CLI `elur sdui gateway`, `@elurjs/sdui-server` en TS/JS, `github.com/elurjs/elur-sdui-go` en Go o servidores de terceros) puede certificarse objetivamente contra el mismo contrato.
