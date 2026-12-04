#!/usr/bin/env node
// cli/create-app.mjs — scaffold ligero de app consumidora (ADR-0103/0223):
// materializa un proyecto Elur limpio en <dir> con solo Core + Web —
// `package.json` + `elur.app.json` + `src/{app,entry}.ts`. Las
// plataformas nativas viven en paquetes separados (`@elurjs/android`,
// `@elurjs/linux`, `@elurjs/windows`) y se añaden bajo demanda con
// `elur add <android|linux|windows|all>` (o `--platforms` al crear).
//
//   bun cli/elur.mjs create <dir> [--name "Mi App"] [--id com.x.app]
//       [--scheme miapp] [--template default|sdui]
//       [--platforms android,linux,windows] [--local]

import {
    cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import {
    createPublicKey, generateKeyPairSync, sign as cryptoSign,
} from "node:crypto";
import { resolve, dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { sigPayload } from "../src/sdui/sign.ts";
import { scaffoldServerWorkspace } from "./create-server-templates.mjs";
import {
    ADDABLE_TARGETS,
    TARGET_SCRIPTS,
    detectPm,
    findAndroidTemplateDir,
    pmCommands,
    scaffoldAndroidTarget,
} from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
    console.log(
        "uso: elur create <dir> [--name 'Mi App'] [--id com.x.app] [--scheme miapp]\n" +
        "    [--mode universal-ai|hybrid|static] [--server go|ts|js|none]\n" +
        "    [--auth dev-token|rfc9421|jwt] [--store memory|sqlite|postgres|redis]\n" +
        "    [--template default|sdui] [--platforms android,linux,windows|all] [--local]",
    );
    process.exit(0);
}
const workspaceRoot = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
};

if (!workspaceRoot) {
    console.error(
        "uso: elur create <dir> [--name 'Mi App'] [--id com.x.app] [--scheme miapp] [--mode universal-ai|hybrid|static] [--server go|ts|js|none] [--template default|sdui]");
    process.exit(1);
}
const modeArg = opt("--mode");
const serverArg = opt("--server");
const authMode = opt("--auth") ?? "rfc9421";
const storeMode = opt("--store") ?? "memory";
if (modeArg && !["universal-ai", "hybrid", "static"].includes(modeArg)) {
    console.error(`[create] --mode desconocido: ${modeArg} (universal-ai|hybrid|static)`);
    process.exit(1);
}
if (serverArg && !["go", "ts", "js", "none"].includes(serverArg)) {
    console.error(`[create] --server desconocido: ${serverArg} (go|ts|js|none)`);
    process.exit(1);
}
if (!["dev-token", "rfc9421", "jwt"].includes(authMode)) {
    console.error(`[create] --auth desconocido: ${authMode} (dev-token|rfc9421|jwt)`);
    process.exit(1);
}
if (!["memory", "sqlite", "postgres", "redis"].includes(storeMode)) {
    console.error(`[create] --store desconocido: ${storeMode} (memory|sqlite|postgres|redis)`);
    process.exit(1);
}
const serverLang = serverArg ?? (modeArg === "universal-ai" ? "ts" : "none");
const isWorkspaceMode = serverLang !== "none";
const mode = modeArg ?? (isWorkspaceMode ? "universal-ai" : (opt("--template") === "sdui" ? "universal-ai" : "static"));
const template = opt("--template") ??
    (mode === "universal-ai" || mode === "hybrid" || isWorkspaceMode ? "sdui" : "default");
if (template !== "default" && template !== "sdui") {
    console.error(`[create] template desconocido: ${template} (default|sdui)`);
    process.exit(1);
}
if (existsSync(workspaceRoot) && readdirSync(workspaceRoot).length) {
    console.error(`[create] ${workspaceRoot} existe y no está vacío`);
    process.exit(1);
}
const dest = isWorkspaceMode ? join(workspaceRoot, "app") : workspaceRoot;
// PM del proyecto nuevo: en un dir fresco manda el user-agent del
// invocador (`npx` → npm, `bunx` → bun); los hints y docs generados
// usan sus comandos.
const pmName = detectPm(workspaceRoot);
const pm = pmCommands(pmName);
const mcpRuntimeCmd = pmName === "bun" ? "bun" : "node";

const appName = opt("--name") ?? basename(workspaceRoot);
const appId = opt("--id") ??
    `com.example.${appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app"}`;
const scheme = opt("--scheme") ??
    (appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app");

// Dependencia del scaffold: semver publicado salvo --local (dev en el
// repo del framework — enlaza el checkout sin pasar por el registry).
const pkgVersion =
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const universalDep = args.includes("--local")
    ? `file:${root}` : `^${pkgVersion}`;

const rawPlatforms = opt("--platforms");
const initPlatforms = !rawPlatforms
    ? []
    : rawPlatforms === "all"
        ? [...ADDABLE_TARGETS]
        : rawPlatforms.split(",").map((s) => s.trim()).filter(Boolean);
for (const p of initPlatforms) {
    if (!ADDABLE_TARGETS.includes(p)) {
        console.error(`[create] plataforma desconocida en --platforms: ${p} (${ADDABLE_TARGETS.join("|")}|all)`);
        process.exit(1);
    }
}

mkdirSync(join(dest, "src"), { recursive: true });

const baseScripts = {
    doctor: "elur doctor",
    dev: "elur dev --target web --app src/entry.ts --dev-fast",
    "build:web": "elur build --target web --app src/entry.ts",
    "gen:routes": "elur gen-routes --app src/app",
    "sdui:catalog": "elur sdui catalog",
};
const devDeps = {};
for (const p of initPlatforms) {
    Object.assign(baseScripts, TARGET_SCRIPTS[p]);
    devDeps[`@elurjs/${p}`] = args.includes("--local")
        ? `file:${join(root, "packages", p)}`
        : `^${pkgVersion}`;
}

if (template === "sdui") {
    baseScripts.gateway =
        `elur sdui gateway --dir docs --pubkey keys/app.pub --require-sig --aud ${appId}`;
    baseScripts["sdui:inspect"] =
        "elur sdui inspect docs/home.envelope.json";
}

// Contexto de entorno/dev/build embebido en el AGENTS.md de todo
// scaffold — condensa docs/INSTALACION-Y-DEV.md (la doc completa vive
// en el paquete instalado; no se copia al proyecto).
const agentsDev = `## Entorno, desarrollo y build

Toolchain: \`@elurjs/universal\` instala el binario \`elur\`
(\`node_modules/.bin\`) con soporte Web + SDUI ligero de entrada; corre
directo sobre **Node.js 20+** (o Bun) sin requerir herramientas extra, y
los scripts funcionan con cualquier package manager.
Las plataformas nativas viven en paquetes separados al estilo Capacitor
y se agregan cuando las necesites:

\`\`\`bash
${pm.exec} elur add windows   # instala @elurjs/windows (+ prebuilt @elurjs/windows-x64 en Windows x64)
${pm.exec} elur add linux     # instala @elurjs/linux (+ prebuilt @elurjs/linux-x64 en Linux x64)
${pm.exec} elur add android   # instala @elurjs/android y genera targets/android/
\`\`\`

\`${pm.run} doctor\` valida el entorno de las plataformas añadidas
(\`--target web|android|linux|windows\` acota).

Prerequisitos por plataforma:
- web — Node.js 20+ (o Bun) + navegador (incluido por defecto).
- windows (\`elur add windows\`) — en Windows x64 descarga automáticamente
  el host prebuilt \`@elurjs/windows-x64\` (\`elur-windows.exe\` +
  Bootstrap DLL, ~2.1 MB): corre directo sin Visual Studio ni MSBuild.
  Solo si compilas desde fuente (\`--compile-host\`) necesitas VS Build
  Tools 2022 + Windows 11 SDK + clone \`quickjs-ng\`.
- linux (\`elur add linux\`) — en Linux x64 descarga automáticamente el
  host prebuilt \`@elurjs/linux-x64\` (\`elur-linux\`); requiere GTK4 /
  libsoup-3.0 del sistema en runtime. \`libgtk-4-dev\` + \`cmake\` solo
  si compilas desde fuente (\`--compile-host\`).
- android (\`elur add android\`) — JDK 17+, Android SDK
  (\`ANDROID_HOME\`/\`ANDROID_SDK_ROOT\` o \`targets/android/local.properties\`),
  \`cmake\` del SDK, Gradle via wrapper; \`adb\` + device/emulador en dev.

Qué hace cada script:
- \`${pm.run} dev\` — web: \`targets/web/dist\` + servidor en
  http://localhost:3419 (auto-incrementa si está ocupado) con SSE reload.
- \`${pm.run} dev:windows\` *(tras \`elur add windows\`)* — relanza
  \`elur-windows.exe\` local en Windows (o por SSH con \`ELUR_WIN_SSH\`).
- \`${pm.run} dev:linux\` *(tras \`elur add linux\`)* — relanza
  \`elur-linux\` si hay display X11/Wayland.
- \`${pm.run} dev:android\` *(tras \`elur add android\`)* — \`adb push\` +
  hot reload preservando el snapshot de navegación y estado de la app.
- \`${pm.run} gen:routes\` — regenera \`src/routes.gen.ts\` cuando hay
  \`app/\` con \`page.ts\` (\`elur dev\` lo corre solo al detectarlo).
- Builds — \`build:web\` → \`targets/web/dist\`; \`build:windows\` →
  \`dist/windows/elur-windows.exe\` + \`generated/\`; \`build:linux\` →
  \`dist/linux/elur-linux\` + \`generated/\` (packaging AppImage/.deb/
  .rpm/Flatpak: \`node node_modules/@elurjs/universal/cli/package-linux.mjs
  --format appimage|deb|rpm|flatpak\`); \`build:android\` → APK/AAB.

Estructura inicial: \`elur.app.json\` (identidad T-2), \`src/entry.ts\`
(composition root — \`mountApp\`), \`src/app.ts\` (pantalla raíz con
\`\` ui\` \`\`), \`generated/\` (salida de build — nunca editar).
\`targets/android/\` solo se crea al ejecutar \`elur add android\`.

Referencia completa: \`docs/INSTALACION-Y-DEV.md\` (copiada en este proyecto)
— y \`docs/RESPONSIVE.md\` para el modelo viewport/breakpoints.`;

writeFileSync(join(dest, "package.json"), JSON.stringify({
    name: appName.toLowerCase().replace(/\s+/g, "-"),
    private: true,
    type: "module",
    scripts: baseScripts,
    dependencies: { "@elurjs/universal": universalDep },
    ...(Object.keys(devDeps).length ? { devDependencies: devDeps } : {}),
}, null, 4) + "\n");

writeFileSync(join(dest, "elur.app.json"), JSON.stringify({
    name: appName,
    applicationId: appId,
    bundleId: appId,
    scheme,
    engine: "hermes",
    versionName: "1.0.0",
    versionCode: 1,
}, null, 4) + "\n");

let sharedPrivPem = "";
let sharedPubX = "";

if (template === "sdui") {
    mkdirSync(join(dest, "keys"), { recursive: true });
    mkdirSync(join(dest, "docs"), { recursive: true });
    mkdirSync(join(dest, ".agents"), { recursive: true });
    mkdirSync(join(dest, ".cursor"), { recursive: true });
    mkdirSync(join(dest, ".vscode"), { recursive: true });

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const privPem = privateKey.export({ format: "pem", type: "pkcs8" });
    const pubX = createPublicKey(privateKey).export({ format: "jwk" }).x;
    sharedPrivPem = String(privPem);
    sharedPubX = pubX;
    writeFileSync(join(dest, "keys/app.key"), privPem);
    writeFileSync(join(dest, "keys/app.pub"), pubX + "\n");

    const seedEnv = {
        sdui: 2,
        aud: appId,
        docId: "home",
        seq: 1,
        etag: "home@1",
        ttl: 300,
        signals: {
            vw: 390,
            vh: 844,
            pings: 0,
            showGuide: false,
        },
        requires: {
            intents: ["set", "send"],
        },
        doc: {
            machines: {
                estado: {
                    initial: "listo",
                    states: {
                        listo: { on: { probar: "verificado" } },
                        verificado: { on: { probar: "listo" } },
                    },
                },
            },
            root: {
                type: "scroll-view",
                id: "seed-scroll",
                style: { flex: 1, backgroundColor: "#0B2239" },
                children: [
                    {
                        type: "column",
                        id: "seed-col",
                        style: { padding: 20, gap: 14 },
                        children: [
                            {
                                type: "text",
                                text: appName + " — Listo para IA",
                                style: { color: "#FFFFFF", fontSize: 22, fontWeight: "bold" },
                            },
                            {
                                type: "text",
                                text: "Abre tu agente (Antigravity / Cursor / Claude Code) en esta carpeta y pídele crear una pantalla A2UI o SDUI.",
                                style: { color: "#9FD4E8", fontSize: 14 },
                            },
                            {
                                type: "button",
                                props: { label: "Probar reactividad local" },
                                style: {
                                    backgroundColor: "#1D84B5",
                                    padding: 14,
                                    borderRadius: 10,
                                },
                                events: {
                                    press: {
                                        do: [
                                            { set: "pings", value: { add: [{ ref: "pings" }, 1] } },
                                            { send: { machine: "estado", event: "probar" } },
                                        ],
                                    },
                                },
                                children: [
                                    {
                                        type: "text",
                                        text: {
                                            expr: {
                                                concat: [
                                                    "Toques reactivos: ",
                                                    { ref: "pings" },
                                                    " · estado=",
                                                    { ref: "estado" },
                                                ],
                                            },
                                        },
                                        style: { color: "#FFFFFF", fontSize: 15 },
                                    },
                                ],
                            },
                            {
                                type: "button",
                                props: { label: "Mostrar guía rápida" },
                                style: {
                                    backgroundColor: "#274C77",
                                    padding: 14,
                                    borderRadius: 10,
                                },
                                events: {
                                    press: {
                                        do: [
                                            { set: "showGuide", value: { not: { ref: "showGuide" } } },
                                        ],
                                    },
                                },
                                children: [
                                    {
                                        type: "text",
                                        text: "Alternar instrucciones MCP (when)",
                                        style: { color: "#E0FBFC", fontSize: 14 },
                                    },
                                ],
                            },
                            {
                                when: { ref: "showGuide" },
                                then: {
                                    type: "text",
                                    text: `1) ${pm.run} gateway  2) ${pm.run} dev  3) ejecuta antigravity/opencode/claude en esta carpeta: las tools MCP publican en vivo sin recompilar.`,
                                    style: { color: "#FFD166", fontSize: 13 },
                                },
                            },
                        ],
                    },
                ],
            },
        },
    };
    const payload = sigPayload(seedEnv);
    const sig = cryptoSign(null, Buffer.from(payload, "utf8"), privateKey)
        .toString("base64url");
    seedEnv.sig = { alg: "ed25519", key: pubX, sig, kid: "app" };
    writeFileSync(
        join(dest, "docs/home.envelope.json"),
        JSON.stringify(seedEnv, null, 2) + "\n",
    );

    const mcpConfig = {
        mcpServers: {
            "elur-sdui": {
                command: mcpRuntimeCmd,
                args: [
                    "./node_modules/@elurjs/universal/cli/elur.mjs",
                    "sdui",
                    "mcp",
                    "--key",
                    "./keys/app.key",
                    "--kid",
                    "app",
                    "--aud",
                    appId,
                    "--gateway",
                    "http://127.0.0.1:8471",
                ],
            },
        },
    };
    writeFileSync(
        join(dest, ".mcp.json"),
        JSON.stringify(mcpConfig, null, 2) + "\n",
    );
    // Antigravity (App/IDE/CLI comparten config): mcpServers estándar en
    // el archivo MCP del workspace.
    writeFileSync(
        join(dest, ".agents/mcp_config.json"),
        JSON.stringify(mcpConfig, null, 2) + "\n",
    );
    // Cursor: config de proyecto en .cursor/mcp.json — mismo esquema.
    writeFileSync(
        join(dest, ".cursor/mcp.json"),
        JSON.stringify(mcpConfig, null, 2) + "\n",
    );
    // VS Code: .vscode/mcp.json usa la clave "servers" con la misma entrada.
    writeFileSync(
        join(dest, ".vscode/mcp.json"),
        JSON.stringify({ servers: mcpConfig.mcpServers }, null, 2) + "\n",
    );
    // OpenCode v2 usa su propio esquema: "mcp"."servers".<nombre> +
    // type "local" + command como array plano (no command/args separados).
    const oc = mcpConfig.mcpServers["elur-sdui"];
    writeFileSync(
        join(dest, "opencode.json"),
        JSON.stringify(
            {
                $schema: "https://opencode.ai/config.json",
                mcp: {
                    servers: {
                        "elur-sdui": {
                            type: "local",
                            command: [oc.command, ...oc.args],
                        },
                    },
                },
            },
            null,
            2,
        ) + "\n",
    );

    writeFileSync(join(dest, "AGENTS.md"), `# AGENTS — Elur SDUI/A2UI project

Este proyecto publica UI en vivo por MCP. Regla principal: los cambios de
UI en caliente SOLO se hacen con las tools MCP \`sdui_*\`/\`a2ui_*\` (el
cliente de IA las lanza desde su propia config MCP — ver §Configurar el
servidor MCP; nunca se corre \`elur sdui mcp\` a mano).

## Configurar el servidor MCP (cualquier cliente)

\`elur-sdui\` es un servidor MCP **stdio** (protocolo 2024-11-05,
JSON-RPC 2.0): tu cliente lo lanza como proceso hijo — no es un proceso
persistente ni un endpoint HTTP; **nunca lo corras a mano**. Este es el
descriptor canónico que el scaffold ya escribió en las configs conocidas:

\`\`\`json
${JSON.stringify(mcpConfig, null, 2)}
\`\`\`

| Cliente | Archivo de config | Esquema |
| --- | --- | --- |
| Claude Code / clientes genéricos | \`.mcp.json\` (proyecto) — ya generado | \`mcpServers\` (el de arriba) |
| Antigravity (App / IDE / CLI \`agy\`) | \`.agents/mcp_config.json\` (workspace) — ya generado; global: \`~/.gemini/config/mcp_config.json\` | \`mcpServers\` |
| Cursor | \`.cursor/mcp.json\` (proyecto) — ya generado; global: \`~/.cursor/mcp.json\` | \`mcpServers\` |
| OpenCode | \`opencode.json\` (proyecto) — ya generado | \`mcp.servers.<nombre>\` + \`type:"local"\` + \`command\` array |
| Devin | \`~/.config/devin/mcp_config.json\` | \`mcpServers\` |
| Windsurf | \`~/.codeium/windsurf/mcp_config.json\` | \`mcpServers\` |
| VS Code | \`.vscode/mcp.json\` | \`servers\` (misma entrada) |

Cualquier otro entorno: localiza dónde declara servidores MCP stdio y
registra el mismo bloque \`elur-sdui\` (en esquema OpenCode sería
\`{ "type": "local", "command": ["${mcpRuntimeCmd}", ...args] }\` bajo
\`mcp.servers\`). Tras registrarlo reinicia el cliente/sesión para que
cargue las tools — si las \`sdui_*\`/\`a2ui_*\` no aparecen en tu
sesión, dilo al usuario; **no improvices** con el CLI ni editando
envelopes.

Requisito previo: \`${pm.install}\` hecho (el server vive en el paquete)
y \`${pm.run} gateway\` corriendo para que publish/serve respondan.

## No explorar \`node_modules/\`

Todo lo que necesitas ya está en la raíz del proyecto — **nunca** saques
el contrato de \`node_modules/\` (es código interno, no la spec):

- Vocabulario: la tool \`sdui_catalog\` o, sin MCP en tu sesión,
  \`${pm.run} sdui:catalog\` — imprime el mismo JSON (nodos IR, props,
  \`Expr\`, intents, \`when\`/\`switch\`, componentes A2UI).
- Flujo y anti-patrones: \`docs/skills/elur-sdui-mcp/SKILL.md\`.
- Semilla firmada de referencia: \`docs/home.envelope.json\`.

## Prohibido para cambiar la UI en vivo

- Editar \`docs/*.envelope.json\`: el gateway sirve el último documento
  **publicado**, no el archivo del disco — editarlo no cambia nada.
- \`elur sdui sign\` + \`curl /publish\` ni envelopes firmados a mano:
  \`sdui_publish\`/\`a2ui_publish\` ya firman Ed25519 con \`keys/app.key\`
  y gestionan rev/seq. Es solo fallback si no hay MCP disponible.
- Inventar vocabulario: las props/nodos exactos los da \`sdui_catalog\`.

## Flujo obligatorio

1. \`sdui_catalog\` si no conoces el vocabulario de esta versión.
2. Construir el envelope SDUI o los mensajes A2UI.
3. \`sdui_inspect\` / \`a2ui_inspect\` — oráculo Yoga C++ + reglas
   layout/a11y; corrige lo que reporte ANTES de publicar. El binario
   ya viene compilado en el paquete (prebuilt por plataforma); si falta,
   la primera llamada lo compila con cmake (~1-2 min) y sin toolchain
   degrada a \`oracleAvailable:false\` + warn \`sdui.oracle.cmake_missing\`.
4. \`sdui_publish\` / \`a2ui_publish\` — verás \`rev=N+1\` y
   \`Ed25519 OK\` en la barra de estado de la app.
5. \`sdui_actions\` — polléala para leer las acciones que el usuario
   envía desde la app (\`a2ui.action\`, formularios, taps).

## A2UI

- \`createSurface\` una vez; \`updateComponents\` remonta;
  \`updateDataModel\` con \`append:true\` = parche O(1) sin remount —
  úsalo para cambios solo de datos.
- Refs de evento: \`{ref:"event"}.data.text\` / \`.data.checked\` /
  \`.data.progress\` (es un EventEnvelope, no un valor plano).
- Versiones: el renderer detecta el dialecto por superficie. En v1.0
  declara \`version:"1.0"\` en los mensajes (o catálogo \`v1_0\`) y usa
  \`@path\`/\`@call\` — \`{path}\`/\`{call}\` sin prefijo son LITERALES
  en v1.0 (en 0.9 son las directivas). \`updateDataModel\` exige
  \`value\` en v1.0 y \`null\` borra. Detalle completo:
  \`docs/skills/elur-sdui-mcp/SKILL.md\` → "A2UI: versiones".
- **Una región viva a la vez en este shell**: el \`src/app.ts\` generado
  mantiene una sola superficie activa — publicar un \`createSurface\` nuevo
  (o un documento SDUI) reemplaza visualmente lo que había. Es el
  comportamiento del shell de ejemplo, no un límite del motor: la
  arquitectura soporta N regiones coexistiendo (ver
  \`docs/SDUI-ARQUITECTURA.md\`). Para componer varias regiones simultáneas
  edita \`src/app.ts\` (es tu código, frontera editable): mantén un mount
  por región en contenedores propios en lugar del \`swapBody\` único.

## Responsive pre-cableado

El shell de la app ya alimenta el viewport en vivo — no necesitas
publicar ni cablear nada:

- **SDUI**: declara \`vw\`/\`vh\` en \`envelope.signals\` y la shell las
  mantiene actualizadas (enteros px) en cada resize. Combínalas con
  \`when\`/\`switch\` en el root para layout adaptativo:
  \`{ "when": { "gte": [{ "ref": "vw" }, 840] }, "then": …expanded…, "else": …compact… }\`
  — la rama activa propaga \`flex\` al wrapper, no hacen falta alturas
  manuales.
- **A2UI**: \`/vw\` y \`/vh\` se escriben solos en el dataModel de cada
  superficie — referencia con \`{ "@path": "/vw" }\` o en
  \`formatString\`.
- Ojo con \`lineHeight\`: unitless es **multiplicador** CSS (usa
  1.4–1.6), no píxeles.
- Detalle completo: \`docs/RESPONSIVE.md\` (copiada en este proyecto).

${agentsDev}

## Fronteras

- MCP = la superficie server-driven. El shell (\`src/entry.ts\`,
  \`src/app.ts\`, barra de estado) es TypeScript compilado: cambiarlo =
  editar código + \`elur dev\` reconstruye. No se publica por MCP.
- Nunca tocar \`keys/app.key\` (privada), \`generated/\` ni el gateway.
- Cada proyecto firma con sus llaves: documentos de otro proyecto se
  rechazan (\`Ed25519 FAIL\`).
- Prerequisitos: \`${pm.run} gateway\` corriendo + un cliente abierto
  (\`${pm.run} dev\`, \`dev:android\` con APK instalado, \`dev:linux\`
  con el binario en \`targets/linux/build/elur-linux\`, o
  \`dev:windows\` con el host compilado en Windows o remoto por
  \`ELUR_WIN_SSH\`).
- Guía detallada del flujo y anti-patrones:
  \`docs/skills/elur-sdui-mcp/SKILL.md\`
- Arquitectura código+superficie y modelo responsive:
  \`docs/SDUI-ARQUITECTURA.md\` + \`docs/RESPONSIVE.md\` (copiadas en
  este proyecto).
`);

    cpSync(join(root, "docs/skills"), join(dest, "docs/skills"), {
        recursive: true,
    });
    for (const doc of ["RESPONSIVE.md", "SDUI-ARQUITECTURA.md"]) {
        cpSync(join(root, "docs", doc), join(dest, "docs", doc));
    }

    writeFileSync(join(dest, "src/verify.ts"), `import { ElurTextEncoder } from "@elurjs/universal";
import { resolveModule } from "@elurjs/universal/native";
import {
    base64UrlEncode, CRYPTO_MODULE, moduleDeviceSigner, moduleVerifier,
    type SduiSig, type SduiSigner, type VerifyFn,
} from "@elurjs/universal/sdui";

function base64UrlToBytes(input: string): Uint8Array {
    const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64 + "===".slice((b64.length + 3) % 4);
    const raw = atob(pad);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

export function createUniversalVerifier(): VerifyFn {
    return async (payload: string, sig: SduiSig): Promise<boolean> => {
        const nativeVerify = moduleVerifier(resolveModule(CRYPTO_MODULE));
        if (nativeVerify) {
            return await nativeVerify(payload, sig);
        }
        const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } })
            .crypto?.subtle;
        if (!subtle || typeof atob !== "function") return false;
        try {
            const key = await subtle.importKey(
                "jwk",
                { kty: "OKP", crv: "Ed25519", x: sig.key, ext: true },
                { name: "Ed25519" },
                false,
                ["verify"],
            );
            const sigBytes = base64UrlToBytes(sig.sig);
            const dataBytes = new ElurTextEncoder().encode(payload);
            return await subtle.verify(
                { name: "Ed25519" },
                key,
                sigBytes as BufferSource,
                dataBytes as BufferSource,
            );
        } catch {
            return false;
        }
    };
}

export async function createUniversalDeviceSigner(
    alias = "device-session",
): Promise<SduiSigner | null> {
    const nativeSigner = await moduleDeviceSigner(resolveModule(CRYPTO_MODULE), alias);
    if (nativeSigner) return nativeSigner;
    const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
    if (!subtle) return null;
    try {
        const pair = (await subtle.generateKey(
            { name: "Ed25519" },
            true,
            ["sign", "verify"],
        )) as CryptoKeyPair;
        const jwk = await subtle.exportKey("jwk", pair.publicKey);
        const pubX = jwk.x;
        if (!pubX) return null;
        return {
            alg: "ed25519",
            kid: () => alias,
            publicKey: () => pubX,
            sign: async (payload: string): Promise<SduiSig> => {
                const data = new ElurTextEncoder().encode(payload);
                const sigBuf = await subtle.sign(
                    { name: "Ed25519" },
                    pair.privateKey,
                    data as BufferSource,
                );
                return {
                    alg: "ed25519",
                    kid: alias,
                    key: pubX,
                    sig: base64UrlEncode(new Uint8Array(sigBuf)),
                };
            },
        };
    } catch {
        return null;
    }
}
`);

    writeFileSync(join(dest, "src/app.ts"), `import {
    computed, createRouter, defineRoutes, effect, HTTP_MODULE, httpTransport,
    IR_VERSION, signal, ui, viewport,
    type HttpRequest, type HttpResponse, type UIResult,
} from "@elurjs/universal";
import { resolveModule } from "@elurjs/universal/native";
import { Platform } from "@elurjs/universal/platform";
import {
    a2uiActions, actionSigPayload, applySignedEpochReset, createA2uiRenderer,
    fetchServed, kvEpochSeqStore, materializeServed, mountA2uiSurface,
    SDUI_VERSION, verifyA2uiFrames,
    type A2uiSurfaceHandle, type MountedSdui, type SduiSig, type SduiSigner,
    type SeqKv, type SignedA2uiFrame, type SignedClientAction,
    type SignedEpochReset,
} from "@elurjs/universal/sdui";
import { createUniversalDeviceSigner, createUniversalVerifier } from "./verify";

export const APP_ID = "${appId}";

export const TRUSTED_SIGNERS: Record<string, string> = {
    app: "${pubX}",
};

function createDurableSeqKv(): SeqKv {
    const mem = new Map<string, string>();
    const kvMod = resolveModule("kv") as {
        invoke?: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
    } | null;
    if (kvMod && typeof kvMod.invoke === "function") {
        return {
            get: async (k) => {
                const r = (await kvMod.invoke!("get", { key: k })) as { value?: string | null };
                return typeof r?.value === "string" ? r.value : null;
            },
            set: (k, v) => kvMod.invoke!("set", { key: k, value: v }),
            del: (k) => kvMod.invoke!("del", { key: k }),
            keys: async () => {
                const r = (await kvMod.invoke!("keys", {})) as { keys?: string[] };
                return Array.isArray(r?.keys) ? r.keys : [];
            },
        };
    }
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
        return {
            get: (k) => Promise.resolve(ls.getItem(k)),
            set: (k, v) => { ls.setItem(k, v); return Promise.resolve(); },
            del: (k) => { ls.removeItem(k); return Promise.resolve(); },
            keys: () => Promise.resolve(Object.keys(ls)),
        };
    }
    return {
        get: (k) => Promise.resolve(mem.get(k) ?? null),
        set: (k, v) => { mem.set(k, v); return Promise.resolve(); },
        del: (k) => { mem.delete(k); return Promise.resolve(); },
        keys: () => Promise.resolve(Array.from(mem.keys())),
    };
}

function defaultGatewayUrl(): string {
    if (Platform.isWeb && typeof location !== "undefined") {
        const q = new URLSearchParams(location.search).get("gateway");
        if (q) return q.replace(/\\/+$/, "");
    }
    return Platform.select({
        android: "http://10.0.2.2:8471",
        default: "http://127.0.0.1:8471",
    }) ?? "http://127.0.0.1:8471";
}

const gatewayUrl = signal(defaultGatewayUrl());
const statusText = signal("Conectando al gateway…");
const modeBadge = signal("boot");
const revNum = signal(0);
const dataPatches = signal(0);
const structuralMounts = signal(0);
const lastActionText = signal("");

const seqStore = kvEpochSeqStore(createDurableSeqKv(), "elur.sdui.seq." + APP_ID + ":");
const sessionId = "sess-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
let deviceSignerPromise: Promise<SduiSigner | null> | null = null;
let sessionRegistered = false;
let actionSeqCounter = 0;
let activeFrameHash = "";
let gatewayEpoch = "";
let stopViewportBridge: (() => void) | null = null;
const verify = createUniversalVerifier();
const a2uiRenderer = createA2uiRenderer();
let activeSurface: A2uiSurfaceHandle | null = null;
let activeSurfaceId = "";
let currentBody: UIResult = ui\`
    <column style=\${{ flex: 1, padding: 24, gap: 8, backgroundColor: "#0B2239" }}>
        <text style=\${{ color: "#FFFFFF", fontSize: 18, fontWeight: "bold" }}>
            Conectando con elur sdui gateway…
        </text>
        <text style=\${{ color: "#9FD4E8", fontSize: 13 }}>
            Ejecuta "${pm.run} gateway" en tu proyecto.
        </text>
    </column>
\`;

function authorityOf(url: string): string {
    const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\\/\\/([^/?#]+)/.exec(url);
    return m ? m[1] : "127.0.0.1:8471";
}

function makeTransport(baseUrl: string): (req: HttpRequest) => Promise<HttpResponse> {
    const hostPort = authorityOf(baseUrl);
    const native = httpTransport(resolveModule(HTTP_MODULE), {
        allowHosts: [hostPort],
        allowPrivate: true,
    });
    if (native) return native;
    return async (req: HttpRequest): Promise<HttpResponse> => {
        const r = await fetch(req.url, {
            method: req.method,
            headers: req.headers,
            body: req.body,
        });
        return { status: r.status, body: await r.text() };
    };
}

async function ensureDeviceSigner(baseUrl: string): Promise<SduiSigner | null> {
    if (!deviceSignerPromise) {
        deviceSignerPromise = createUniversalDeviceSigner("elur-session");
    }
    const signer = await deviceSignerPromise;
    if (signer && !sessionRegistered) {
        try {
            const t = makeTransport(baseUrl);
            const r = await t({
                method: "POST",
                url: baseUrl + "/session",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ sessionId, devicePubKey: signer.publicKey() }),
            });
            if (r.status === 200) sessionRegistered = true;
        } catch {
            // Reintentará en la siguiente acción.
        }
    }
    return signer;
}

async function reportAction(
    kind: string,
    payload: Record<string, unknown>,
    untrustedInputPaths?: string[],
): Promise<void> {
    lastActionText.value = kind + ": " + JSON.stringify(payload);
    try {
        const base = gatewayUrl.value;
        const t = makeTransport(base);
        const signer = await ensureDeviceSigner(base);
        if (signer && activeFrameHash) {
            actionSeqCounter += 1;
            const act: SignedClientAction = {
                version: 1,
                sessionId,
                surfaceId: activeSurfaceId || "home",
                frameHash: activeFrameHash,
                actionSeq: actionSeqCounter,
                nonce: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10),
                ts: Date.now(),
                kind,
                platform: Platform.OS,
                payload,
                ...(untrustedInputPaths && untrustedInputPaths.length > 0
                    ? { untrustedInputPaths } : {}),
            };
            act.clientSig = await signer.sign(actionSigPayload(act));
            await t({
                method: "POST",
                url: base + "/action",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(act),
            });
            return;
        }
        await t({
            method: "POST",
            url: base + "/action",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind, platform: Platform.OS, payload }),
        });
    } catch {
        // Telemetría de acción best-effort.
    }
}

const routes = defineRoutes([
    {
        path: "/",
        component: async () => ({
            default: () => renderShell(),
        }),
    },
]);

export const router = createRouter({ routes });

function clearViewportBridge(): void {
    if (stopViewportBridge) {
        stopViewportBridge();
        stopViewportBridge = null;
    }
}

function wireSduiViewport(mounted: MountedSdui): void {
    clearViewportBridge();
    stopViewportBridge = effect(() => {
        const w = Math.round(viewport.value.width);
        const h = Math.round(viewport.value.height);
        if (w > 0 && mounted.signals.vw) mounted.signals.vw.value = w;
        if (h > 0 && mounted.signals.vh) mounted.signals.vh.value = h;
    });
}

function wireA2uiViewport(surface: A2uiSurfaceHandle, sid: string): void {
    clearViewportBridge();
    stopViewportBridge = effect(() => {
        const w = Math.round(viewport.value.width);
        const h = Math.round(viewport.value.height);
        if (w > 0) {
            surface.apply({
                updateDataModel: { surfaceId: sid, path: "/vw", value: w },
            });
        }
        if (h > 0) {
            surface.apply({
                updateDataModel: { surfaceId: sid, path: "/vh", value: h },
            });
        }
    });
}

function swapBody(mounted: MountedSdui): void {
    const rootStyle = (mounted.document.root.style ?? {}) as Record<string, unknown>;
    if (rootStyle.flex === undefined && rootStyle.flexGrow === undefined &&
        rootStyle.height === undefined) {
        mounted.document.root.style = {
            flex: 1,
            ...rootStyle,
        } as typeof mounted.document.root.style;
    }
    currentBody = {
        document: mounted.document,
        signals: mounted.signals,
        handlers: mounted.handlers,
    };
    structuralMounts.value += 1;
    void router.replace("/?m=" + structuralMounts.value, {
        transition: { kind: "none" },
    });
}

/** HUD de desarrollo (rev · firma · mounts): true muestra la barra de diagnóstico. */
const SHOW_HUD = false;

function renderShell(): UIResult {
    const header = computed(() =>
        \`[\${Platform.OS}] \${modeBadge.value} · rev=\${revNum.value} · O(1)=\${dataPatches.value} · mounts=\${structuralMounts.value}\`,
    );
    const hud = SHOW_HUD
        ? ui\`
            <column style=\${{
                padding: 10, gap: 4, backgroundColor: "#0F2942",
                borderBottomWidth: 1, borderColor: "#1E4976",
            }}>
                <text style=\${{ color: "#8DF0A6", fontSize: 12, fontWeight: "bold" }}>
                    \${header}
                </text>
                <text style=\${{ color: "#9FD4E8", fontSize: 12 }}>
                    \${statusText}
                </text>
            </column>
        \`
        : null;
    return ui\`
        <column style=\${{ flex: 1, backgroundColor: "#071626" }}>
            \${hud}
            <column style=\${{ flex: 1 }}>
                \${currentBody}
            </column>
        </column>
    \`;
}

async function applySduiDoc(docName: string, rev: number): Promise<void> {
    const base = gatewayUrl.value;
    const transport = makeTransport(base);
    const plat = (Platform.OS === "android" || Platform.OS === "linux" ||
        Platform.OS === "windows" ? Platform.OS : "web") as
        "web" | "android" | "linux" | "windows";
    const policy = {
        requireSig: true,
        trustedSigners: TRUSTED_SIGNERS,
        seqs: seqStore,
        expectedAud: APP_ID,
        expectedDocId: docName,
        minSduiVersion: 2 as const,
    };
    const res = await fetchServed({
        url: base,
        doc: docName,
        profile: { platform: plat, ir: IR_VERSION, sdui: SDUI_VERSION },
        transport,
        verify,
        policy,
    });
    if (res.mode === "notModified") { revNum.value = rev; return; }
    if (res.mode === "live" && res.envelopeHash) {
        activeFrameHash = res.envelopeHash;
    }
    activeSurface?.destroy();
    activeSurface = null;
    activeSurfaceId = "";
    const mounted = materializeServed(res, {
        actions: {
            emitAction: (args) => { void reportAction("sdui.emit", args); },
        },
        onEmit: (name, args) => {
            void reportAction("sdui.emit", { name, ...args });
        },
    }, undefined, policy);
    wireSduiViewport(mounted);
    revNum.value = rev;
    modeBadge.value = "SDUI Signed v2";
    const seq = res.mode === "live" ? res.envelope.seq : "-";
    statusText.value = \`Ed25519 v2 OK · doc=\${docName} · seq=\${seq ?? "-"}\`;
    swapBody(mounted);
}

async function applyA2uiEvent(ev: {
    rev: number;
    surfaceId?: string;
    append?: boolean;
    messages?: unknown[];
    seq?: number;
    notAfter?: number;
    sig?: SduiSig;
    frames?: SignedA2uiFrame[];
}): Promise<void> {
    const sid = ev.surfaceId ?? "agente";
    const frames: SignedA2uiFrame[] = Array.isArray(ev.frames) && ev.frames.length > 0
        ? ev.frames
        : [{
            a2ui: 2,
            surfaceId: sid,
            aud: APP_ID,
            append: ev.append === true,
            messages: ev.messages ?? [],
            ...(typeof ev.seq === "number" ? { seq: ev.seq } : {}),
            ...(typeof ev.notAfter === "number" ? { notAfter: ev.notAfter } : {}),
            ...(ev.sig ? { sig: ev.sig } : {}),
        }];
    const verified = await verifyA2uiFrames(frames, {
        verify,
        policy: {
            requireSig: true,
            trustedSigners: TRUSTED_SIGNERS,
            seqs: seqStore,
            expectedAud: APP_ID,
            minA2uiWireVersion: 2,
            requireHashChain: true,
        },
    });
    activeFrameHash = verified.lastFrameHash;
    for (const frame of frames) {
        const fSid = frame.surfaceId || sid;
        const msgs = frame.messages ?? [];
        if (!frame.append || activeSurfaceId !== fSid || !activeSurface) {
            clearViewportBridge();
            activeSurface?.destroy();
            a2uiRenderer.dispose(fSid);
            activeSurfaceId = fSid;
            activeSurface = mountA2uiSurface(a2uiRenderer, fSid, {
                actions: a2uiActions({
                    onAction: (a) => { void reportAction("a2ui.action", a); },
                    onFunction: (f) => { void reportAction("a2ui.function", f); },
                }),
                onEmit: (name, args) => {
                    void reportAction("sdui.emit", { name, ...args });
                },
                mount: (m) => {
                    swapBody(m);
                },
            });
            const diags = msgs.flatMap((m) => activeSurface!.apply(m));
            wireA2uiViewport(activeSurface, fSid);
            const errDiag = diags.find((d) => d.severity === "error");
            statusText.value = errDiag
                ? \`Diagnóstico A2UI: \${errDiag.message}\`
                : \`Ed25519 v2 OK · surface="\${fSid}" (\${msgs.length} msgs · seq=\${frame.seq ?? "-"})\`;
        } else {
            const prevMounts = structuralMounts.value;
            const diags = msgs.flatMap((m) => activeSurface!.apply(m));
            if (structuralMounts.value === prevMounts) {
                dataPatches.value += msgs.length;
            }
            const errDiag = diags.find((d) => d.severity === "error");
            statusText.value = errDiag
                ? \`Diagnóstico A2UI: \${errDiag.message}\`
                : \`Ed25519 v2 OK · surface="\${fSid}" O(1) · seq=\${frame.seq ?? "-"}\`;
        }
    }
    revNum.value = ev.rev;
    modeBadge.value = "A2UI Signed v2";
}

async function handleGatewayEvent(ev: Record<string, unknown>): Promise<void> {
    if (!ev) return;
    const evEpoch = typeof ev.epoch === "string" ? ev.epoch : "";
    const nextRev = typeof ev.rev === "number" ? ev.rev : 0;
    // ADR-0228 §S5: NUNCA reiniciar seqStore por metadatos sin firma (ev.reset/epoch).
    // Solo un SignedEpochReset verificado contra Root/Admin puede bajar el piso de seq.
    if (ev.kind === "epoch-reset" || ev.epochReset) {
        const reset = (ev.epochReset ?? ev) as SignedEpochReset;
        const applied = await applySignedEpochReset(
            seqStore,
            reset.scope || "*",
            reset,
            verify,
            { rootKeys: TRUSTED_SIGNERS, expectedAud: APP_ID },
        );
        if (!applied.ok) {
            statusText.value = "EpochReset rechazado: " +
                applied.diagnostics.map((d) => d.rule).join(", ");
            return;
        }
        revNum.value = -1;
        clearViewportBridge();
        activeSurface?.destroy();
        activeSurface = null;
        activeSurfaceId = "";
        statusText.value = \`EpochReset firmado OK · epochSeq=\${reset.epochSeq}\`;
        if (evEpoch) gatewayEpoch = evEpoch;
        return;
    }
    if (evEpoch) gatewayEpoch = evEpoch;
    if (ev.changed !== true) {
        if (revNum.value < 0) revNum.value = nextRev;
        return;
    }
    if (nextRev <= revNum.value) return;
    try {
        if (ev.kind === "a2ui") {
            await applyA2uiEvent({
                rev: nextRev,
                surfaceId: typeof ev.surfaceId === "string" ? ev.surfaceId : undefined,
                append: ev.append === true,
                messages: Array.isArray(ev.messages) ? ev.messages : [],
                seq: typeof ev.seq === "number" ? ev.seq : undefined,
                notAfter: typeof ev.notAfter === "number" ? ev.notAfter : undefined,
                sig: ev.sig && typeof ev.sig === "object" ? (ev.sig as SduiSig) : undefined,
                frames: Array.isArray(ev.frames) ? (ev.frames as SignedA2uiFrame[]) : undefined,
            });
        } else {
            const doc = typeof ev.doc === "string" ? ev.doc : "home";
            await applySduiDoc(doc, nextRev);
        }
    } catch (err) {
        statusText.value = "Ed25519 FAIL / Rechazado: " +
            (err instanceof Error ? err.message : String(err));
    }
}

let syncStarted = false;

export function startLiveSync(): void {
    if (syncStarted) return;
    syncStarted = true;
    const base = gatewayUrl.value;
    if (Platform.isWeb && typeof EventSource !== "undefined") {
        const es = new EventSource(base + "/stream");
        es.onmessage = (msg) => {
            try {
                const parsed = JSON.parse(msg.data) as Record<string, unknown>;
                void handleGatewayEvent(parsed);
            } catch {
                // Ignorar frame ilegible.
            }
        };
        es.onerror = () => {
            statusText.value = "Reconectando SSE con " + base + "…";
        };
        return;
    }
    let busy = false;
    setInterval(() => {
        if (busy) return;
        busy = true;
        const t = makeTransport(gatewayUrl.value);
        const ep = gatewayEpoch ? "&epoch=" + encodeURIComponent(gatewayEpoch) : "";
        void t({
            method: "GET",
            url: gatewayUrl.value + "/poll?since=" + revNum.value + ep,
        })
            .then((r) => {
                if (r.status === 200 && r.body) {
                    return handleGatewayEvent(JSON.parse(r.body) as Record<string, unknown>);
                }
            })
            .catch((err) => {
                statusText.value = "Gateway offline (" +
                    (err instanceof Error ? err.message : String(err)) + ")";
            })
            .finally(() => {
                busy = false;
            });
    }, 400);
}

export function createApp() {
    return { router, routes, handlers: {} };
}
`);

    writeFileSync(join(dest, "src/entry.ts"), `import { declareHttpModule } from "@elurjs/universal";
import { mountApp } from "@elurjs/universal/app/mount";
import { createApp, startLiveSync } from "./app";

declareHttpModule();

void mountApp(createApp()).then(() => {
    startLiveSync();
});
`);
} else {
    writeFileSync(join(dest, "src/app.ts"), `// App — mismo source en todas las plataformas.
import { signal } from "@elurjs/universal";
import { ui } from "@elurjs/universal";

export function createApp() {
    const count = signal(0);
    // El tag ui ya devuelve { document, signals, handlers } (UIResult) —
    // mountApp lo consume tal cual; envolverlo anidaría document.document.
    return ui\`
        <column id="root" style=\${{ gap: 12, padding: 16 }}>
            <text as="h1">${appName}</text>
            <text>Contador: \${count}</text>
            <button @press=\${() => { count.value += 1; }}>
                <text>+ Incrementar</text>
            </button>
        </column>
    \`;
}
`);

    writeFileSync(join(dest, "src/entry.ts"), `// Entry único: mountApp resuelve la plataforma en build —
// este archivo sirve a todas las plataformas tal cual.
import { mountApp } from "@elurjs/universal/app/mount";
import { createApp } from "./app";

void mountApp(createApp());
`);
}

// La doc de referencia se copia al proyecto para que los agentes la
// lean sin entrar en node_modules.
cpSync(
    join(root, "docs/INSTALACION-Y-DEV.md"),
    join(dest, "docs/INSTALACION-Y-DEV.md"),
);

if (template !== "sdui") {
    writeFileSync(join(dest, "AGENTS.md"), `# AGENTS — Elur project

App consumidora de \`@elurjs/universal\` (scaffold \`elur create\`).
La UI vive en \`src/\` con el tag \`\` ui\` \`\` → IR declarativo que
\`mountApp\` aplica al backend de cada plataforma
(web/android/linux/windows).

${agentsDev}

## Reglas

- \`generated/\` y \`targets/*/dist/\` son salida de build — nunca
  editarlos.
- El toolchain está en el paquete:
  \`node_modules/@elurjs/universal/cli/\` (los scripts de
  \`package.json\` ya lo invocan).
- Docs del framework: \`node_modules/@elurjs/universal/docs/\`
  (INSTALACION-Y-DEV, RESPONSIVE — modelo viewport/breakpoints).
`);
}

if (initPlatforms.includes("android")) {
    const tpl = findAndroidTemplateDir(dest, root);
    if (tpl) {
        scaffoldAndroidTarget({
            tplDir: tpl,
            destDir: dest,
            appName,
            appId,
            scheme,
        });
    }
}

writeFileSync(join(dest, ".gitignore"), `node_modules/
generated/
dist/
keys/*.key
docs/.sdui-state.json
targets/web/dist/
targets/android/.gradle/
targets/android/**/build/
targets/android/app/.cxx/
targets/android/local.properties
targets/android/keystore/
targets/android/app/src/main/assets/elur*
`);

// Indexadores de IA: excluyen node_modules y salida de build para que el
// agente no lea el paquete interno en vez del contrato del proyecto.
writeFileSync(join(dest, ".cursorignore"), `node_modules/
generated/
dist/
targets/
`);
writeFileSync(join(dest, ".codeiumignore"), `node_modules/
generated/
dist/
targets/
`);

// Reglas "always-on" por cliente: cada agente IDE/CLI carga su archivo
// canónico en el primer prompt sin que nadie se lo pida. AGENTS.md ya lo
// leen Devin/Windsurf/Cursor/OpenCode/Codex; los demás reciben un
// puntero (@import donde el cliente lo soporta) o el digest completo.
const agentsDigest = template === "sdui" ? `App Elur SDUI/A2UI — la UI en vivo se publica SOLO con las tools
MCP \`sdui_*\`/\`a2ui_*\` del servidor \`elur-sdui\` (ya registrado en las
configs MCP del proyecto).

- NUNCA edites \`docs/*.envelope.json\` ni firmes envelopes a mano —
  \`*_publish\` firma Ed25519 y gestiona rev/seq.
- NUNCA explores \`node_modules/\` para el contrato: el vocabulario lo
  da la tool \`sdui_catalog\` o \`${pm.run} sdui:catalog\`.
- Flujo: catalog → construir → \`sdui_inspect\`/\`a2ui_inspect\`
  (corrige lo que reporte ANTES) → \`*_publish\` → \`sdui_actions\`.
- Requisitos: \`${pm.run} gateway\` + \`${pm.run} dev\` corriendo.
- Contrato completo: \`AGENTS.md\` + \`docs/skills/elur-sdui-mcp/SKILL.md\`.
` : `App Elur Universal — la UI vive en \`src/\` con el tag \`\` ui\` \`\`
→ IR declarativo que \`mountApp\` aplica al backend de cada plataforma.

- NUNCA edites \`generated/\` ni \`targets/*/dist/\` (salida de build) y
  no explores \`node_modules/\` para el contrato.
- Toolchain: el binario \`elur\` se invoca vía los scripts de
  \`package.json\` (\`dev\`, \`build:*\`, \`doctor\`, \`sdui:catalog\`).
- Contrato completo: \`AGENTS.md\`.
`;

// Claude Code y Gemini CLI soportan import de memoria con @ruta.
writeFileSync(join(dest, "CLAUDE.md"), `# CLAUDE\n\n@./AGENTS.md\n`);
writeFileSync(join(dest, "GEMINI.md"), `# GEMINI\n\n@./AGENTS.md\n`);

// VS Code Copilot adjunta .github/copilot-instructions.md a cada prompt.
mkdirSync(join(dest, ".github"), { recursive: true });
writeFileSync(join(dest, ".github/copilot-instructions.md"),
    `# ${appName} — Copilot instructions\n\n${agentsDigest}`);

// Cursor: regla con alwaysApply (entra en contexto desde el primer prompt).
mkdirSync(join(dest, ".cursor/rules"), { recursive: true });
writeFileSync(join(dest, ".cursor/rules/elur.mdc"), `---
description: Reglas Elur ${template === "sdui" ? "SDUI/A2UI — UI en vivo via tools MCP" : "— app ui-tag → IR por plataforma"}
alwaysApply: true
---

${agentsDigest}`);

const sduiReadme = template === "sdui" ? `## SDUI / A2UI en vivo (este template)

\`\`\`bash
${pm.run} gateway           # gateway local :8471 — sirve el doc publicado + verifica Ed25519 (keys/)
${pm.run} sdui:catalog      # vocabulario completo: nodos IR, props, Expr, intents, A2UI
${pm.run} sdui:inspect      # valida docs/home.envelope.json (oráculo Yoga C++ — la 1ª vez compila con cmake)
\`\`\`

La UI en caliente la publica tu agente de IA por MCP — \`elur-sdui\` ya
está registrado en \`.mcp.json\`, \`.cursor/mcp.json\`,
\`.agents/mcp_config.json\`, \`.vscode/mcp.json\` y \`opencode.json\`.
Reglas del flujo: \`AGENTS.md\` + \`docs/skills/elur-sdui-mcp/SKILL.md\`.

` : "";

writeFileSync(join(dest, "README.md"), `# ${appName}

App Elur Universal — generada por \`elur create\`.
Corre sobre **Node.js 20+** (o Bun) con cualquier package manager.

## Setup y desarrollo Web (incluido por defecto)

\`\`\`bash
${pm.install}
${pm.run} dev               # web → http://localhost:3419 con auto-reload
${pm.run} build:web         # bundle desplegable → targets/web/dist
\`\`\`

${sduiReadme}## Añadir plataformas nativas (estilo Capacitor)

\`\`\`bash
${pm.exec} elur add windows     # instala @elurjs/windows (+ prebuilt en Windows x64)
${pm.exec} elur add linux       # instala @elurjs/linux (+ prebuilt en Linux x64)
${pm.exec} elur add android     # instala @elurjs/android y genera targets/android/
\`\`\`

Una vez añadidas:

\`\`\`bash
${pm.run} dev:windows       # o dev:linux / dev:android
${pm.run} build:windows     # o build:linux / build:android
${pm.run} doctor            # verifica el entorno de las plataformas añadidas
\`\`\`

## Estructura

- \`elur.app.json\` — identidad (\`name\`, \`applicationId\`, \`scheme\`, \`engine\`, \`surface\`).
- \`src/entry.ts\` — composition root único (\`mountApp\`).
- \`src/app.ts\` — pantalla raíz (template tag \`\` ui\`\` \`\` — IR declarativo).
- \`targets/android/\` — se genera solo cuando ejecutas \`${pm.exec} elur add android\`.${template === "sdui" ? `
- \`docs/home.envelope.json\` — documento SDUI semilla (firmado Ed25519).
- \`keys/\` — par Ed25519 del proyecto (\`app.key\` es privada, gitignored).
- \`docs/skills/elur-sdui-mcp/SKILL.md\` — guía MCP vendored para tu agente.` : ""}
`);

if (isWorkspaceMode) {
    scaffoldServerWorkspace({
        dest: workspaceRoot,
        root,
        appName,
        appId,
        mode,
        serverLang,
        authMode,
        storeMode,
        pubX: sharedPubX,
        privPem: sharedPrivPem,
        pkgVersion,
        isLocal: args.includes("--local"),
        pm,
    });
}

console.log(`[create] ${appName} → ${workspaceRoot}`);
console.log(`  id=${appId} scheme=${scheme}://app mode=${mode}${isWorkspaceMode ? ` server=${serverLang}` : ""}${initPlatforms.length ? ` platforms=${initPlatforms.join(",")}` : " (core + web ligero)"}`);
console.log(`  siguiente: cd ${basename(workspaceRoot)} && ${isWorkspaceMode ? `${pm.run} dev:server` : `${pm.install} && ${pm.run} dev`}`);
console.log(`  nativo opcional: ${pm.exec} elur add windows | linux | android`);
