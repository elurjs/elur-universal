# ADR-0234 — Cierre de A2UI v1.0, RPC Bidireccional, MCP de Nueva Generación (Resources/Push/Prompts) y Feedback Loop Visual/Interactivo

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

Los agentes IA seguían dependiendo de polling manual sobre `sdui_actions`, carecían de visibilidad visual o simulación interactiva antes de publicar, y el RPC bidireccional A2UI v1.0 (`callAgentFunction`/`callRendererFunction`) junto con los diferidos de ADR-0222 (`@index`, `Slider.steps`, `ValidationResult.{code,severity}`, `allowedParents`/`allowedChildren`) permanecían sin cablear al transporte del gateway y MCP.

## Decisión

1. **Cierre de diferidos A2UI v1.0 (`src/sdui/lower.ts`, `src/sdui/a2ui.ts`, `src/sdui/envelope.ts`, `src/sdui/trust.ts`)**:
   - `@index` disponible en el scope de `list.renderItem`.
   - `Slider.steps` bajado a prop `step` en el IR (`(max - min) / steps` o `steps` directo).
   - Propagación de `ValidationResult.{code, severity}` en `@checks` (diferenciación visual `error`/`warning`/`info` y metadato de código).
   - Enforcement de `allowedParents`/`allowedChildren` vía `CatalogRegistry` opcional en `createA2uiRenderer` (`sdui.a2ui.hierarchy`) y soporte de componentes custom con `fallback`.
   - `SignerGrants.rendererFunctions` protege `callRendererFunction` bajo mínimo privilegio (`FUNCTION_UNAUTHORIZED` / `sdui.grant.renderer_function`).
2. **Feedback Loop Visual e Interactivo (`src/sdui/feedback.ts`)**:
   - `renderWireframeSvg(nodes, opts)`: wireframe SVG determinista desde rects de `yoga_oracle` (<1 ms, DOM-free).
   - `simulateEnvelope(env, events)`: dry-run interactivo de `press`/`input`/`toggle`/`send` sobre `mountEnvelope` + `createReconciler` + máquinas de estado.
   - `diffEnvelopes(prev, next)`: delta de nodos, signals e intents/grants requeridos.
   - `sdui_inspect` soporta `viewports[]`, `fontScales[]` y `renderPreview: true`.
3. **RPC Bidireccional y MCP de Nueva Generación (`cli/sdui.mjs`, `@elurjs/sdui-server`, `elur-sdui-go`)**:
   - Rutas `POST /rpc/agent` (cliente → agente `callAgentFunction`) y `POST /rpc/response` (agente → cliente `agentFunctionResponse` / `callRendererFunction` difundidos por SSE `/stream` + `/poll`).
   - MCP expone `sdui_schema`, `sdui_simulate`, `sdui_diff`, `a2ui_call_renderer`, **Resources** suscribibles (`elur://catalog`, `elur://surfaces`, `elur://surface/{id}/state`, `elur://actions/recent` con `notifications/resources/updated`) y **Prompts** (`design_screen`, `build_form`, `patch_data`).

## Consecuencias

- El agente dispone de verificación estática, geométrica multi-viewport, visual (SVG), comportamental (`simulate`) y diferencial (`diff`) antes de publicar.
- A2UI v1.0 queda completo extremo a extremo con RPC bidireccional autorizado por `SignerGrants`.
