# ADR-0238 — Interoperabilidad A2A/AG-UI, Observabilidad OpenTelemetry y Estándar Abierto `elur-sdui-spec`

- **Estado**: Aceptado (2026-12-04)
- **Bloque**: Fase 4 — `E1`, `E2`, `E3` (`docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md`)
- **Alcance**: `src/sdui/interop.ts`, `src/sdui/telemetry.ts`, `packages/sdui-server/`, `server-sdks/go/`, `spec/elur-sdui-spec/`

## Contexto

El ecosistema agéntico converge en MCP (agente ↔ herramientas), A2A (agente ↔ agente) y A2UI / AG-UI (agente ↔ UI). Además, operar UI generada por IA en producción exige trazabilidad distribuida W3C Trace Context / OpenTelemetry y una especificación abierta independiente del runtime.

## Decisión

1. **Interoperabilidad A2A y AG-UI (`src/sdui/interop.ts`, `@elurjs/sdui-server`, `elur-sdui-go`)**:
   - `createAguiAdapter`: traduce eventos AG-UI (`RUN_STARTED`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `STATE_SNAPSHOT`, `STATE_DELTA`, `CUSTOM`, `RUN_FINISHED`, `RUN_ERROR`) a mensajes A2UI v1.0 (`createSurface`, `updateComponents`, `updateDataModel`) listos para firma y hash-chain.
   - `buildA2aAgentCard`: genera la A2A Agent Card estándar (`/.well-known/agent.json`) declarando `ui.extensions: ["a2ui/1.0", "elur-sdui/2.0"]` y los endpoints MCP / AG-UI.
   - Ambos SDKs de servidor (TS/JS y Go) exponen `GET /.well-known/agent.json` y `POST /interop/ag-ui`.

2. **Observabilidad OpenTelemetry (`src/sdui/telemetry.ts`, `@elurjs/sdui-server`, `elur-sdui-go`)**:
   - Propagación nativa de `traceparent` (W3C Trace Context: `parseTraceparent`, `formatTraceparent`, `createChildTraceparent`).
   - Colector opt-in `createSduiTelemetry` (desactivado por defecto, `samplingRate` configurable) con spans OTLP-compatibles y métricas estándar (`sdui.inspect.duration_ms`, `sdui.sign.duration_ms`, `sdui.reject.count`, `sdui.clients.active`, `sdui.patch.o1_count`, `sdui.remount.count`).

3. **Estándar abierto `spec/elur-sdui-spec/`**:
   - Paquete normativo autónomo bajo CC-BY-4.0 + OWFa 1.0 (consistente con ADR-0173) con índice de especificación, guía de conformidad TCK + corpus cross-language y guías de referencia Go, TS/Workers y A2UI v1.0 multi-superficie.

## Consecuencias

- Cualquier agente compatible con A2A, AG-UI o MCP puede renderizar en clientes nativos Elur (Web, Android, Linux, Windows) sin reescribir su orquestador.
- Las especificaciones externas viven como adaptadores sobre el núcleo estable (`IR_VERSION 10`, `SDUI_VERSION 2`).
