---
name: elur-sdui-mcp
description: >
  Rules for driving live UI in @elurjs/universal SDUI/A2UI projects through the
  `elur sdui mcp` MCP server instead of CLI or file edits. Covers the 9 MCP tools
  (sdui_catalog, sdui_validate, sdui_lower, sdui_render, sdui_inspect,
  a2ui_inspect, sdui_publish, a2ui_publish, sdui_actions), the mandatory
  inspect-before-publish flow, A2UI updateDataModel O(1) patches vs
  updateComponents remounts, Ed25519 signing handled by the gateway, reading
  user actions via sdui_actions, and the boundaries between the server-driven
  surface and the compiled app shell. USE FOR: publishing/changing UI at runtime
  in an sdui-template project, gateway, envelope, SDUI, A2UI, live UI updates.
license: MIT
compatibility: windsurf, devin, opencode
metadata:
  scope: project
  version: "0.1.x"
  author: deijose
  last_updated: "2026-06"
  requires: ""
---

# Elur SDUI/A2UI MCP Skill

## When to use this skill

You are inside a project created with `elur create --template sdui`
(markers: `keys/app.key`, a `gateway` script in package.json, an MCP
config in the project — `opencode.json` / `.mcp.json` /
`.agents/mcp_config.json` / `.cursor/mcp.json` — or the `elur-sdui`
server already registered in your client's MCP config) and the user
asks you to build, modify, or publish UI on the running app.

## THE RULE: publish UI only through MCP tools

The live surface is updated **exclusively** by MCP tools. The following are
**forbidden** for making UI changes visible:

| Desvío prohibido | Por qué no funciona / por qué es incorrecto |
| :--- | :--- |
| Editar `docs/*.envelope.json` o `docs/home.envelope.json` | El gateway sirve el **último documento publicado**, no el archivo del disco. Editar el fichero no cambia nada en vivo. |
| `elur sdui sign` + `curl POST /publish` | Saltas la inspección (oráculo Yoga C++, reglas a11y) y la gestión de rev/seq que ya hace el MCP. |
| Construir el envelope firmado a mano | La firma Ed25519, `rev`, `seq` y `kid` las gestiona `sdui_publish`/`a2ui_publish` con `keys/app.key`. |
| Inventar props/nodos SDUI o mensajes A2UI | El vocabulario exacto lo da `sdui_catalog`. Nunca lo adivines. |
| Ejecutar `elur sdui mcp` a mano en terminal | El MCP lo lanza tu cliente de IA desde su propia config MCP (es un servidor stdio hijo del cliente — ver §Configurar el servidor MCP en `AGENTS.md`). Nunca es un proceso persistente del usuario. |

Si las tools `sdui_*`/`a2ui_*` **no están visibles** en tu sesión MCP,
registra el servidor `elur-sdui` en la config MCP de tu cliente
(descriptor canónico y rutas por cliente en `AGENTS.md` §Configurar el
servidor MCP: `.mcp.json`, `opencode.json`, `.agents/mcp_config.json`,
`.cursor/mcp.json`, `~/.gemini/config/mcp_config.json`,
`~/.config/devin/mcp_config.json`, `~/.codeium/windsurf/mcp_config.json`,
…) y reinicia la sesión. Si ni
así aparecen, dilo al usuario en vez de improvisar con el CLI.

## Flujo obligatorio para cualquier cambio de UI

1. **`sdui_catalog`** — si no tienes el vocabulario exacto de esta versión,
   pídelo primero. Devuelve nodos IR, props por plataforma (exact/approx/no),
   ops `Expr`, intents, wrappers `when`/`switch` y componentes Google A2UI.
2. Construye el **envelope SDUI** o los **mensajes A2UI**.
3. **Inspecciona antes de publicar** — `sdui_inspect` (envelope SDUI) o
   `a2ui_inspect` (mensajes A2UI — completos o deltas `updateDataModel`/
   `updateComponents` contra una superficie ya publicada en el gateway): corre
   el oráculo Yoga C++ real y devuelve diagnósticos de overflow, solapes,
   tamaños táctiles, legibilidad y labels. Corrige lo que reporte;
   `sdui_validate` solo comprueba esquema/firma, `sdui_render` da rects sin
   reglas — inspección completa es `*_inspect`.
4. **Publica** — `sdui_publish` (envelope) o `a2ui_publish` (mensajes). Ambos
   firman Ed25519 con la llave del proyecto (`keys/app.key`), asignan `seq`
   monótono y suben `rev` en el gateway.
5. Verifica: los clientes abiertos (Web por SSE, Android/Linux por poll ~350 ms)
   actualizan solos; la barra de estado de la app muestra `rev=N+1` y
   `Ed25519 OK`.

## Reglas clave de esquema SDUI y responsive

- **Texto en nodos**: el texto siempre va en el campo directo `text` del nodo
  (`{ "type": "text", "text": "Hola" }` o `{ "expr": ... }`), **nunca** en
  `props.text`.
- **Estilos en camelCase**: `node.style` exige camelCase (`backgroundColor`,
  `fontSize`, `borderRadius`, `accentColor`), nunca kebab-case ni dentro de
  `node.props`.
- **Responsive pre-cableado**: el scaffold `--template sdui` alimenta
  automáticamente `vw` y `vh` en signals SDUI (si las declaras en
  `envelope.signals`) y `/vw`, `/vh` en `dataModel` A2UI. Usa `when` + `then`/
  `else` para predicados booleanos (`{ "gte": [{ "ref": "vw" }, 840] }`) o
  `switch` + `cases`/`default` para claves discretas (los wrappers no llevan
  `type`).
- **`Expr` `get` dinámico**: `{ "get": [arrayOrObjExpr, indexOrKeyExpr] }`
  evalúa expresiones tanto en el contenedor como en la clave/índice.
- **Acciones `emit`**: cualquier `{ "emit": "dominio.accion", "args": {...} }`
  en `do`-blocks se reenvía automáticamente a `sdui_actions` por el shell.

## A2UI: versiones (v0.9 / v1.0)

El renderer soporta ambos dialectos y los detecta **por superficie**:
pon `version: "1.0"` en tus mensajes (o `catalogId` con `v1_0` en
`createSurface`); sin pistas se asume **0.9**. Si generas directivas
`@path`/`@call` sin declarar la versión, se interpretan como literales
y la UI sale vacía o sin binding — declara siempre la versión que
estás escribiendo.

En v1.0:

- Directivas dinámicas: `{"@path":"/x"}`, `{"@call":"fn","args":{}}`,
  `{"@index":{}}` (solo en templates de colección).
- `{path}`/`{call}` **sin prefijo son literales**, no bindings — el
  error silencioso más común. Para un `@` literal usa `@@`.
- Mixins del componente van prefijados: `@checks`, `@accessibility`,
  `@catalogId`, `@metadata`.
- `updateDataModel` exige `value` siempre; `value:null` **borra** la
  entrada (en 0.9 `null` se asigna literal).
- `createSurface` puede llevar `components` + `dataModel` inline
  (superficie completa en un mensaje) y tokens de diseño opcionales en
  `metadata.theme` (`{ colorScheme: "dark"|"light", primaryColor, backgroundColor, cardColor, textColor, mutedTextColor, borderColor, padding }`;
  `createSurface.theme` de 0.9 fue retirado en v1.0).
- Los bindings two-way (`value:{path:"/x"}`) aceptan ambas formas.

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
  publicar UI interactiva, polléala para continuar el bucle agente↔usuario en
  vez de quedarte en pantalla estática. `clear:true` consume la cola.

## Frontera de responsabilidad

- **MCP/publish** = la superficie server-driven que la app monta (el documento
  SDUI/A2UI). Cambios en caliente, sin recompilar.
- **Shell de la app** (`src/entry.ts`, `src/app.ts`, barra de estado, router) =
  TypeScript compilado. Cambiarlo exige editar código y dejar que `elur dev`
  reconstruya — NUNCA se "publica" por MCP.
- Nunca toques `keys/app.key` (privada, solo firma en servidor/gateway),
  `generated/` (salida del build) ni el gateway corriendo.

## Prerequisitos del entorno

- `npm run gateway` corriendo en el proyecto (puerto 8471 por defecto).
- Al menos un cliente abierto para ver el efecto: `npm run dev` (Web),
  `dev:android` (emulador/dispositivo con APK instalado), `dev:linux`
  (requiere binario host en `targets/linux/build/elur-linux`).
- Cada proyecto tiene **sus propias llaves** — un documento publicado en el
  gateway de otro proyecto será rechazado (`Ed25519 FAIL`).
