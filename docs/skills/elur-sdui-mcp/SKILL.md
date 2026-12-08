---
name: elur-sdui-mcp
description: >
  Rules for driving live UI in @elurjs/universal SDUI/A2UI v2 projects through
  the `elur sdui mcp` MCP server (stdio) or `@elurjs/sdui-server` Streamable
  HTTP (`/mcp`) instead of CLI or file edits. Covers the 14 unified MCP tools
  (sdui_catalog, sdui_schema, sdui_validate, sdui_lower, sdui_render,
  sdui_inspect, a2ui_inspect, sdui_simulate, sdui_diff, sdui_publish,
  a2ui_publish, a2ui_call_renderer, a2ui_request_permission, sdui_actions),
  MCP Resources & Prompts, the mandatory inspect-before-publish flow (with Taffy
  CLI/WASM layout oracle supporting Flexbox + CSS Grid and PNG/SVG previews),
  A2UI v0.9/v1.0 updateDataModel O(1) patches vs updateComponents remounts,
  declarative action.mutation/requiresPermission/permission/module, Ed25519/v2
  signing & Control Plane auth, reading user actions via sdui_actions, and
  boundaries between the live surface and compiled app shell.
  USE FOR: publishing/changing UI at runtime in a universal-ai / sdui-template
  project, gateway, envelope, SDUI, A2UI, live UI updates.
license: MIT
compatibility: windsurf, devin, opencode, cursor, claude-code, antigravity
metadata:
  scope: project
  version: "0.5.x"
  author: deijose
  last_updated: "2026-12"
  requires: ""
---

# Elur SDUI/A2UI MCP Skill

## When to use this skill

You are inside a project created with `elur create --mode universal-ai`
(or `--template sdui` — markers: `keys/app.key`, `elur.workspace.json` o script
`gateway` en `package.json`, config MCP en el proyecto — `opencode.json` /
`.mcp.json` / `.vscode/mcp.json` / `.agents/mcp_config.json` / `.cursor/mcp.json`
— o el servidor `elur-sdui` registrado en tu cliente MCP) and the user asks you
to build, modify, or publish UI on the running app.

## THE RULE: publish UI only through MCP tools

The live surface is updated **exclusively** by MCP tools. The following are
**forbidden** for making UI changes visible:

| Desvío prohibido | Por qué no funciona / por qué es incorrecto |
| :--- | :--- |
| Editar `docs/*.envelope.json` o `docs/home.envelope.json` | El gateway sirve el **último documento publicado**, no el archivo del disco. Editar el fichero no cambia nada en vivo. |
| `elur sdui sign` + `curl POST /publish` | Saltas la inspección (oráculo de layout Taffy CLI/WASM, reglas a11y), `sdui_simulate`/`sdui_diff` y la gestión de `rev`/`seq`/auth de Control Plane que ya hace el MCP. |
| Construir el envelope firmado a mano | La firma Ed25519 (RFC 8785 JCS v2), `seq`, `docId`, `aud`, `etag` y `kid` las gestiona `sdui_publish`/`a2ui_publish` con `keys/app.key` o el signer del servidor. |
| Inventar props/nodos SDUI o mensajes A2UI | El vocabulario exacto lo dan `sdui_catalog` y `sdui_schema`. Nunca lo adivines. |
| Ejecutar `elur sdui mcp` a mano en terminal | El MCP stdio lo lanza tu cliente de IA desde su propia config MCP (ver §Configurar el servidor MCP en `AGENTS.md`). En servidores `@elurjs/sdui-server` también existe endpoint MCP Streamable HTTP (`POST /mcp`). |

Si las tools `sdui_*`/`a2ui_*` **no están visibles** en tu sesión MCP,
registra el servidor `elur-sdui` en la config MCP de tu cliente
(descriptor canónico y rutas por cliente en `AGENTS.md` §Configurar el
servidor MCP: `.mcp.json`, `.vscode/mcp.json`, `opencode.json`,
`.agents/mcp_config.json`, `.cursor/mcp.json`, `~/.gemini/config/mcp_config.json`,
`~/.config/devin/mcp_config.json`, `~/.codeium/windsurf/mcp_config.json`, …)
y reinicia la sesión. Si ni así aparecen, dilo al usuario en vez de improvisar
con el CLI.

## Herramientas, Recursos y Prompts MCP (`0.5.x`)

- **14 tools unificadas (paridad stdio ↔ Streamable HTTP `/mcp`)**:
  - Descubrimiento y constrained decoding: `sdui_catalog`, `sdui_schema`
    (`format: "json-schema"|"openai"|"anthropic"|"gemini"|"gbnf"`,
    `profile: "compact"|"full"`, `version: "1.0"|"0.9"`, filtro opcional `components`).
  - Validación, simulación y diff: `sdui_validate`, `sdui_lower`, `sdui_render`,
    `sdui_inspect`, `a2ui_inspect`, `sdui_simulate` (dry-run de eventos contra
    signals/statecharts antes de publicar), `sdui_diff` (diff semántico de
    nodos, signals y grants frente al envelope previo).
  - Publicación, permisos, RPC y bucle interactivo: `sdui_publish`, `a2ui_publish`,
    `a2ui_call_renderer` (RPC al renderer del cliente), `a2ui_request_permission`
    (push en vivo de solicitud/consulta de permiso del SO), `sdui_actions`.
- **Extensiones declarativas A2UI v1.0 (`0.5.x`, ADR-0242/0243)**:
  - `createSurface.onMount` / `createSurface.onFocus` (hooks de ciclo de vida, ej. re-comprobar permisos al volver de Ajustes).
  - `action.mutation`: ciclo automático `idle → pending → success | error` con parches optimistas y rollback exacto.
  - `action.requiresPermission` y `action.permission` (`check` / `request` / `openSettings`), acotados por `grants.permissions`.
  - `action.module`: invocación declarativa de módulos nativos (`camera.capturePhoto`, `microphone.record`, `files.pick`, `location.locate`), validada fail-closed contra `grants.modules`/`grants.hosts`/`manifest.modules` (módulos sensibles como `secure_storage`, `auth_session`, `crypto`, `kv` y `http` bloqueados por defecto sin concesión explícita).
- **Preview visual**: pasar `renderPreview: true` a `sdui_inspect` o
  `sdui_render` devuelve `previewSvg` y un bloque MCP `type: "image"`
  (`image/png`) rasterizado para verificación visual multimodal.
- **MCP Resources**: `elur://catalog`, `elur://actions/recent`
  (`resources.subscribe: true`).
- **MCP Prompts**: `design_screen`, `build_form`, `patch_data`.

## Flujo obligatorio para cualquier cambio de UI

1. **`sdui_catalog` / `sdui_schema`** — si no tienes el vocabulario exacto de
   esta versión, pídelo primero (`sdui_catalog` da nodos IR, props por
   plataforma `exact`/`approx`/`no`, ops `Expr`, intents, wrappers `when`/
   `switch` y catálogo A2UI; `sdui_schema` entrega JSON Schema / GBNF / Lark
   compacto para constrained decoding).
2. Construye el **envelope SDUI** (v2 recomendado con `sdui: 2`) o los
   **mensajes A2UI** (v1.0 recomendado).
3. **Inspecciona y simula antes de publicar** — `sdui_inspect` (envelope SDUI)
   o `a2ui_inspect` (mensajes A2UI — completos o deltas `updateDataModel`/
   `updateComponents` contra una superficie ya publicada en el gateway): corre
   el oráculo de layout Taffy real (`layout_oracle.wasm` / binario nativo,
   compatible con Flexbox L1 y CSS Grid; alias `yoga_oracle.wasm`) y
   devuelve diagnósticos de overflow, solapes, tamaños táctiles, legibilidad y
   labels; añade `renderPreview: true` si necesitas ver el wireframe PNG/SVG.
   Para flujos interactivos usa `sdui_simulate` (dry-run) y `sdui_diff` para
   revisar el cambio de grants/signals. Corrige lo que reporte; `sdui_validate`
   solo comprueba esquema/firma y `sdui_render` da rects sin reglas.
4. **Publica** — `sdui_publish` (envelope) o `a2ui_publish` (mensajes). Ambos
   firman Ed25519 con la llave del proyecto (`keys/app.key`), asignan `seq`
   monótono, `docId`/`aud` en v2, cabecera de Control Plane (RFC 9421 / Bearer
   según configuración) y suben `rev` en el gateway.
5. Verifica: los clientes abiertos (**Web, Android, Linux y Windows** reciben
   updates en tiempo real por **SSE nativo** vía `realtime` con reconexión
   `Last-Event-ID`, y fallback automático a `/poll` si el host no expone
   `realtime`) actualizan solos; la barra de estado muestra `rev=N+1` y
   `Ed25519 OK`.

## Reglas clave de esquema SDUI y responsive

- **Texto en nodos**: el texto siempre va en el campo directo `text` del nodo
  (`{ "type": "text", "text": "Hola" }` o `{ "expr": ... }`), **nunca** en
  `props.text`.
- **Estilos en camelCase**: `node.style` exige camelCase (`backgroundColor`,
  `fontSize`, `borderRadius`, `accentColor`), nunca kebab-case ni dentro de
  `node.props`.
- **Responsive pre-cableado**: el scaffold alimenta automáticamente `vw` y `vh`
  en signals SDUI (si las declaras en `envelope.signals`) y `/vw`, `/vh` en
  `dataModel` A2UI. Usa `when` + `then`/`else` para predicados booleanos
  (`{ "gte": [{ "ref": "vw" }, 840] }`) o `switch` + `cases`/`default` para
  claves discretas (los wrappers no llevan `type`).
- **`Expr` `get` dinámico**: `{ "get": [arrayOrObjExpr, indexOrKeyExpr] }`
  evalúa expresiones tanto en el contenedor como en la clave/índice.
- **Acciones `emit` + PoP/WYSIWYS**: cualquier `{ "emit": "dominio.accion",
  "args": {...} }` en `do`-blocks se envía por `POST /action` (con Proof-of-
  Possession y `frameHash` WYSIWYS si está activo en la política) y llega a
  `sdui_actions`.

## A2UI: versiones (v0.9 / v1.0)

El renderer soporta ambos dialectos y los detecta **por superficie**:
pon `version: "1.0"` en tus mensajes (o `catalogId` con `v1_0` en
`createSurface`); sin pistas se asume **0.9**. Si generas directivas
`@path`/`@call`/`@index` sin declarar la versión, se interpretan como literales
y la UI sale vacía o sin binding — declara siempre la versión que estás
escribiendo.

En v1.0 (completado en `0.3.x`, ADR-0233..0235):

- Directivas dinámicas: `{"@path":"/x"}`, `{"@call":"fn","args":{}}`,
  `{"@index":{}}` (en templates de colección `list`, resuelto en `lower.ts`).
- `{path}`/`{call}` **sin prefijo son literales**, no bindings — el error
  silencioso más común. Para un `@` literal usa `@@`.
- Mixins del componente van prefijados: `@checks` (propaga `code` y `severity`
  de `ValidationResult`), `@accessibility`, `@catalogId` (con soporte de
  catálogos firmados en `CatalogRegistry` y enforcement de `allowedParents`/
  `allowedChildren`), `@metadata`.
- `Slider.steps` mapea a la prop nativa `step` en los 4 aplicadores (Web,
  Android, Linux y Windows).
- `updateDataModel` exige `value` siempre; `value:null` **borra** la entrada
  (en 0.9 `null` se asigna literal).
- `createSurface` puede llevar `components` + `dataModel` inline (superficie
  completa en un mensaje) y tokens de diseño opcionales en `metadata.theme`
  (`{ colorScheme: "dark"|"light", primaryColor, backgroundColor, cardColor,
  textColor, mutedTextColor, borderColor, padding }`; `createSurface.theme` de
  0.9 fue retirado en v1.0).
- Los bindings two-way (`value:{path:"/x"}`) aceptan ambas formas.
- **RPC bidireccional v1.0**: `callAgentFunction` / `agentFunctionResponse`
  operan sobre `/rpc/agent` y `/rpc/response` del servidor sin `eval`.

En 0.9 sigue la forma clásica `{path}`/`{call}`/`checks` sin prefijo.
No mezcles catálogos de versiones distintas en una misma superficie.

## A2UI: parche O(1) vs remount

- `createSurface` → crea la superficie (una vez).
- `updateComponents` → **remonta** el árbol (sube `mounts`).
- `updateDataModel` con `a2ui_publish { append: true }` → **parche O(1)**:
  muta signals sin remontar, sin perder foco ni scroll (sube `O(1)`, `mounts`
  no cambia). Úsalo siempre que el cambio sea solo de datos.
- Refs de eventos: el valor está en `event.data.*` (`{ref:"event"}.data.text`,
  `.data.checked`, `.data.progress`) — es un EventEnvelope, no un valor plano.

## Reaccionar a la interacción del usuario

- **`sdui_actions`** lee las acciones que el usuario envió desde la app
  (`a2ui.action` con `dataModel`, submits de formularios, taps). Después de
  publicar UI interactiva, consúltala para continuar el bucle agente↔usuario en
  vez de quedarte en pantalla estática. `clear:true` consume la cola.
- En servidores `@elurjs/sdui-server` (o Go SDK) también están disponibles
  **AG-UI** (`/interop/ag-ui`) y **A2A Agent Card** (`/.well-known/agent.json`)
  para interoperabilidad con clientes externos.

## Frontera de responsabilidad y ciclo de vida (`eject` / `promote`)

- **MCP/publish** = la superficie server-driven que la app monta (el documento
  SDUI/A2UI dentro de `<surface-slot>`). Cambios en caliente, sin recompilar.
- **Shell de la app** (`src/entry.ts`, `src/app.ts`, barra de estado, router) =
  TypeScript compilado. Cambiarlo exige editar código y dejar que `elur dev`
  reconstruya — NUNCA se "publica" por MCP.
- Si una superficie madura y debe pasar a código compilado nativo, usa
  `elur sdui eject <envelope.json> --out src/screens/MiPantalla.ts` (o
  `elur sdui promote` en sentido inverso).
- Nunca toques `keys/app.key` (privada, solo firma en servidor/gateway),
  `generated/` (salida del build) ni el gateway corriendo.

## Prerequisitos del entorno

- `npm run gateway` (o el servidor en `server/` con `@elurjs/sdui-server` / Go
  SDK) corriendo en el proyecto (puerto 8471 por defecto).
- Al menos un cliente abierto para ver el efecto: `npm run dev` (Web),
  `dev:android` (emulador/dispositivo con APK instalado), `dev:linux`
  (`@elurjs/linux-x64` prebuilt o build local), `dev:windows`
  (`@elurjs/windows-x64` prebuilt o build local).
- Cada proyecto tiene **sus propias llaves** — un documento publicado en el
  gateway de otro proyecto será rechazado (`Ed25519 FAIL`).
