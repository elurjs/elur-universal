# Demo Google DevFest — Elur Universal × A2UI/SDUI en vivo

Guía para correr la demo y el workshop. Todo el flujo funciona desde npm
público: cualquier asistente con `bun` o `npm` (Node 20+) y un cliente
de IA con soporte MCP reproduce exactamente lo que se ve en escenario.

La demo muestra una sola cosa, bien: una IA escribiendo interfaces que
se materializan como **widgets nativos reales** — DOM en el navegador,
views en Android, GTK4 en Linux, WinUI 3 en Windows — sin recompilar
nada, con validación de layout/accesibilidad previa a la publicación y
firma Ed25519 en cada documento.

## Antes de empezar: cómo encaja todo

Hay tres formas de trabajar con Elur Universal; la demo vive en la
segunda:

| Modo | Quién pide la UI | Qué genera la IA | ¿Recompilar? |
| :--- | :--- | :--- | :--- |
| Código con copiloto | El programador en su IDE | `.ts` con templates `` ui` `` | Sí |
| **Desarrollo vivo (A2UI/SDUI + MCP)** | El programador en su cliente de IA | Documentos JSON (Google A2UI o Elur SDUI) validados y firmados | **No** |
| Agente en producción | El usuario final dentro de la app | El backend consulta a la IA, valida, firma y responde JSON | No |

En el modo vivo el agente no toca archivos ni corre comandos a mano:
usa las tools del servidor MCP `elur-sdui`, que el scaffold deja
registrado en las configs del proyecto. El agente valida con
`sdui_inspect`/`a2ui_inspect` (el oráculo de layout Taffy CLI/WASM mide geometría
real y reglas de accesibilidad) y solo entonces publica con
`sdui_publish`/`a2ui_publish`.

Una aclaración que ahorra preguntas: **nadie corre `elur sdui mcp` a
mano**. El archivo de configuración de cada cliente (`.mcp.json`,
`.agents/mcp_config.json`, `.cursor/mcp.json`, `opencode.json`) lo
levanta como proceso hijo cuando abres tu herramienta de IA en la
carpeta del proyecto. Lo único que dejas corriendo tú es el gateway
(`npm run gateway`, el puente en `:8471`) y las ventanas donde quieres
ver la app.

## Requisitos

Elur corre directamente sobre **Node.js 20+** (o Bun) sin requerir Bun
instalado, y funciona con cualquier package manager (los comandos de
abajo usan npm; con bun cambia `npx`→`bunx`, `npm install`→`bun install`,
`npm run`→`bun run`). El scaffold genera las configs MCP con
`"command": "node"` (o `"bun"` si lo creaste con `bunx`).

| Target | Herramientas |
| :--- | :--- |
| Web | Node.js 20+ (o Bun). Nada más. |
| Android | JDK 17, Android SDK + NDK, `adb`. `elur doctor` lo verifica. |
| Linux | GTK4 dev, libsoup-3.0 dev, CMake, pkg-config, C++ (`sudo apt install build-essential cmake pkg-config libgtk-4-dev libsoup-3.0-dev`). O el AppImage del host, sin compilar. |
| Windows | VS Build Tools 2022, Windows 11 SDK, CMake, Windows App SDK 1.6+, NuGet/CppWinRT. O el `elur-windows.exe` precompilado. |

Para la demo en escenario los hosts ya están compilados y el APK ya está
instalado — no se instala nada en vivo.

## 1. Crear el proyecto desde npm

```bash
npx @elurjs/universal@latest create mi-demo --template sdui
cd mi-demo
npm install
```

El scaffold deja el proyecto completo y firmado:

```text
mi-demo/
├── .mcp.json                    # MCP registrado para Claude Code / genéricos
├── .agents/mcp_config.json      # Antigravity (App/IDE/CLI agy)
├── .cursor/mcp.json             # Cursor
├── opencode.json                # OpenCode (esquema propio)
├── AGENTS.md                    # Reglas del agente: publicar solo por tools MCP
├── docs/
│   ├── home.envelope.json       # Pantalla inicial firmada (rev 1)
│   └── skills/elur-sdui-mcp/    # Skill operativa para el agente
├── keys/
│   ├── app.key                  # Ed25519 privada del proyecto (gitignored)
│   └── app.pub                  # Pública, embebida en src/app.ts
├── src/
│   ├── entry.ts                 # mountApp() — el mismo entry en los 4 targets
│   ├── app.ts                   # Shell conectado al gateway (SSE web / poll nativos)
│   └── verify.ts                # Verificación Ed25519 (WebCrypto + módulo nativo)
└── targets/android/             # Proyecto nativo propio, copiado del paquete
```

Las configs apuntan a `./node_modules/@elurjs/universal/cli/elur.mjs` —
cero rutas de la máquina de quien generó el scaffold.

## 2. Levantar el gateway y las ventanas

```bash
# Terminal A — el puente agente ↔ dispositivos
npm run gateway
# [sdui] gateway :8471 — POST /serve + /publish + /stream + /poll (firma exigida)

# Terminal B — Web (http://localhost:3419)
npm run dev
```

Targets opcionales, cada uno en su terminal:

- **Linux** — con el host en `targets/linux/build/elur-linux` (AppImage
  descargado o compilado desde `node_modules/@elurjs/universal/targets/linux`):
  `npm run dev:linux`. Abre la ventana GTK4 y la reabre sola en cada
  rebuild.
- **Android** — primera vez `npm run dev:android --full` (compila APK,
  instala, lanza); después, `dev:android` solo empuja el bundle (~3 s).
- **Windows** — host remoto por SSH: `ELUR_WIN_SSH=usuario@host` +
  `elur dev --target windows` (rebuild + `scp` + relanzado), o copia
  `elur-windows.exe` y `generated/` a mano y ejecútalo allí.

Con todo abierto verás la tarjeta inicial en las cuatro pantallas:
*"Proyecto listo — esperando pantallas desde el agente (rev 1, firma
verificada)"*.

## 3. La parte que importa: pedirle la UI a la IA

En una tercera terminal, dentro de `mi-demo`, abre tu cliente de IA
(Claude Code, Antigravity, Cursor, OpenCode…). Al arrancar lee su
config y carga las nueve tools: `sdui_catalog`, `sdui_validate`,
`sdui_lower`, `sdui_render`, `sdui_inspect`, `a2ui_inspect`,
`sdui_publish`, `a2ui_publish`, `sdui_actions`.

Un prompt que funciona bien de entrada:

> Consulta primero el catálogo de Elur. Construye en formato Google
> A2UI una pantalla de check-in para el DevFest: nombre obligatorio,
> correo validado como email, selector de camiseta (S, M, L, XL) y
> botón de registro. Verifícala con el oráculo de layout y
> accesibilidad antes de publicarla.

El adaptador soporta A2UI v0.9 y v1.0; si el agente genera la v1.0 el
renderer la detecta por superficie (directivas `@path`/`@call`).

Lo que ocurre en los siguientes segundos, sin intervención:

1. El agente llama `sdui_catalog` → obtiene el vocabulario exacto
   (nodos, props, ops Expr, componentes A2UI) y las capacidades por
   plataforma.
2. Arma los mensajes A2UI (`createSurface` + `updateComponents`).
3. Llama `a2ui_inspect` → el oráculo de layout Taffy mide rects reales:
   desbordes, áreas táctiles pequeñas, labels accesibles ausentes. Si
   hay errores, el agente corrige su JSON y repite hasta cero.
4. Llama `a2ui_publish` → `POST /publish` al gateway.
5. El navegador recibe el push por SSE (`/stream`); Android, Linux y
   Windows lo recogen en el poll de 350 ms. Cada host pinta sus widgets
   nativos — `<input>`/`<button>` en web, `EditText` en Android,
   `GtkEntry` en GTK, `TextBox` en WinUI.

Nada se recompiló. Ninguna app se reinició.

## 4. El efecto que vale la pena mostrar: parcheo O(1)

Mientras el agente itera, haz clic en el campo de nombre y empieza a
escribir. Luego pídele que actualice solo datos — por ejemplo un
contador de entradas que baja cada medio segundo. El agente manda
`updateDataModel` con `append: true`: el parche viaja al signal exacto
sin remontar el árbol. El teclado no parpadea, el foco no se pierde y
el contador de la barra de estado muestra `mounts` sin incrementarse —
solo `data patches` subiendo.

## 5. El dialecto propio: Elur SDUI

A2UI es el punto de interop. Elur SDUI es el dialecto completo —
máquinas de estado, condicionales estructurales, worklets en scroll,
listas nativas con plantillas:

> Ahora pásalo a Elur SDUI: añade una máquina de estados
> (`explorar` → `confirmando` → `completado`), una nota condicional con
> `when` para asistentes VIP, y la lista de charlas con un efecto de
> atenuación en el banner al hacer scroll. Inspéctalo, fírmalo y
> publícalo.

`sdui_publish` firma el envelope con `keys/app.key` (Ed25519, `seq`
incremental); las apps lo verifican con `keys/app.pub` antes de montar.
La barra de estado pasa a `rev=N · Ed25519 OK`.

## 6. Modo producción: la IA dentro de la app

El mismo mecanismo funciona cuando la app ya está publicada y el que
pide la interfaz es el usuario final, no el programador:

```text
[ dispositivo del usuario ]
  "Muéstrame mis gastos del mes filtrables por categoría"
        │  POST api.tuempresa.com/agent { prompt, profile }
        ▼
[ tu backend ]
  1. Consulta al modelo con las tools de @elurjs/universal/sdui
  2. Valida layout/a11y con layout_oracle (Taffy) + reglas estáticas
  3. Firma Ed25519 y sirve con serveEnvelope(envelope, profile)
        │  200 JSON firmado — cero JS arbitrario
        ▼
[ dispositivo del usuario ]
  Verifica firma on-device → mountEnvelope / mountA2uiSurface
  → interfaz nativa a medida en ~1 s
```

Esa es la diferencia con las demos habituales de "IA que pinta UI":
esto no es markup ni un WebView — son widgets nativos, firmados,
validados antes de servirse y seguros para las stores.

## Guion de escenario — 30 minutos

**0–5 · Contexto.** Una diapositiva: las tres opciones de hoy (web que
no se siente nativa, nativo con puente pesado, UI generada por IA que
rompe layout y accesibilidad). La arquitectura en tres líneas: IR
declarativo único + signals finas sin VDOM; DOM real en web y widgets
nativos en el resto; habla A2UI de serie y lo extiende con SDUI.

**5–10 · Crear el proyecto en vivo.** Pantalla dividida: terminal a la
izquierda, Chrome + emulador + ventana GTK4 (+ WinUI 3 si está lista) a
la derecha. `npx @elurjs/universal@latest create devfest-live --template
sdui` delante de la sala — el proyecto nace con llaves y MCP ya
registrado. Luego pasas a la instancia que ya tiene el APK instalado
para no compilar Gradle en vivo.

**10–18 · A2UI + parcheo O(1).** El prompt del check-in. Señala en el
log del agente la llamada a `a2ui_inspect` antes de `a2ui_publish`.
Las ventanas pintan a la vez. La prueba: cursor parpadeando en el input
mientras el contador de entradas baja — el foco no se mueve.

**18–26 · SDUI + seguridad.** La migración al dialecto propio con
`machines`/`when`/`scrollFx`. Después, 45 segundos de intento de
ataque: un `curl` inyectando un botón sin firma válida (o un `seq`
reutilizado). Las cuatro apps rechazan el paquete (`sdui.sig.invalid`)
y la UI legítima sigue intacta.

**26–30 · Cierre.** Bonus si hay tiempo: mismo binario, `--es surface
custom` / `ELUR_RENDERER=skia` — la lógica y el protocolo no cambian,
solo el motor de pintado. Q&A.

## Workshop con asistentes (60–120 min)

Los asistentes no necesitan el repo ni el NDK. Cada uno, en su laptop:

```bash
npx @elurjs/universal@latest create mi-devfest --template sdui
cd mi-devfest
npm install
npm run gateway      # terminal 1
npm run dev          # terminal 2 → http://localhost:3419
# terminal 3: su cliente de IA (ya tiene el MCP registrado por la config)
```

Para verlo en su propio teléfono sin Android Studio: proyecta un QR con
el APK Playground precompilado; cada asistente lo instala, escribe en la
barra superior la IP Wi-Fi de su laptop (`http://192.168.x.x:8471`) y
sus publicaciones aparecen en su navegador y su teléfono a la vez.

## Plan B si cae internet

Tres scripts locales en `examples/devfest/scripts/` que publican
directo a `127.0.0.1:8471` sin red externa:

1. `01-publish-a2ui-checkin.ts` — la superficie A2UI completa.
2. `02-stream-a2ui-counter.ts` — 15 `updateDataModel` a 400 ms para el
   parcheo O(1) mientras escribes en el input.
3. `03-publish-sdui-signed.ts` — oráculo + firma + publish del documento
   SDUI; `04-attack-unsigned.ts` para el rechazo por firma inválida.

## Qué se verificó end-to-end (2026-11-20)

Ejecutado por un agente contra la app viva (gateway `:8471` con
`--require-sig` + web `:3419` por SSE), usando solo las tools MCP:

| Paso | Tool | Resultado |
| --- | --- | --- |
| Vocabulario | `sdui_catalog` | 13 tipos de nodo, 36 ops Expr, catálogo A2UI |
| Envelope DevFest (header, agenda, `emit`+`set`+`when`) | `sdui_inspect` ×2 → `sdui_publish` | `rev=2`, `signed:true` |
| Verificación en vivo | `POST /serve {doc:"home"}` | `mode:"live"` |
| A2UI (createSurface + Card + Button) | `a2ui_inspect` → `a2ui_publish` | `rev=3`; `updateDataModel` O(1) → `rev=4` con `mounts=1` |
| Re-publish SDUI | `sdui_publish` | `rev=5` (el slot live es mono-documento) |
| Acciones de usuario | `sdui_actions` | `a2ui.action` con `dataModel` y `sdui.emit` con args exactos tras clicks reales vía Playwright |

Estado final en la barra de la app: `SDUI Signed · rev=5 · Ed25519 OK ·
doc=home · seq=2`, `mounts=1` tras el parche O(1).

Dos hallazgos corregidos durante esa verificación:

- El oráculo no infería `flexDirection` de `type:"row"` → falsos
  positivos `sdui.layout.zero-size`. Corregido en `src/sdui/oracle.ts`.
- El badge que parecía descentrado no era un bug: el rect Yoga está
  centrado; la diferencia son las métricas de fuente Pango vs Paint —
  divergencia residual esperada entre hosts.

Nota de versión: la verificación de 2026-11-20 corrió con el adaptador
A2UI v0.9. Desde entonces el renderer soporta también v1.0 por
superficie (ADR-0222): directivas `@path`/`@call`/`@index`, mixins
`@checks`/`@accessibility`/`@catalogId`, `createSurface` inline,
`null`-delete y RPC bidireccional — el flujo del taller no cambia.
