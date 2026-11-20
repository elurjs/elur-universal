#!/usr/bin/env bun
// cli/create-app.mjs — scaffold de app consumidora (ADR-0103,
// ownership híbrido): materializa un proyecto Elur en <dir> —
// package.json + elur.app.json + src/{app,entry}.ts + copia del
// template targets/android con applicationId/scheme sustituidos.
//
//   bun cli/elur.mjs create <dir> [--name "Mi App"] [--id com.x.app]
//       [--scheme miapp] [--template default|sdui] [--local]
//
// La copia del proyecto Android excluye outputs (.gradle/, build/,
// assets generados, local.properties — el SDK local nunca viaja). El
// proyecto copiado es del usuario: editable pero regenerable.

import {
    cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import {
    createPublicKey, generateKeyPairSync, sign as cryptoSign,
} from "node:crypto";
import { homedir } from "node:os";
import { resolve, dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { sigPayload } from "../src/sdui/sign.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const args = process.argv.slice(2);
const dest = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
};

if (!dest) {
    console.error(
        "uso: elur create <dir> [--name 'Mi App'] [--id com.x.app] [--scheme miapp] [--template default|sdui]");
    process.exit(1);
}
const template = opt("--template") ?? "default";
if (template !== "default" && template !== "sdui") {
    console.error(`[create] template desconocido: ${template} (default|sdui)`);
    process.exit(1);
}
if (existsSync(dest) && readdirSync(dest).length) {
    console.error(`[create] ${dest} existe y no está vacío`);
    process.exit(1);
}

const appName = opt("--name") ?? basename(dest);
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

mkdirSync(join(dest, "src"), { recursive: true });

const baseScripts = {
    doctor: "elur doctor",
    dev: "elur dev --target web --app src/entry.ts --dev-fast",
    "dev:android": "elur dev --target android --app src/entry.ts",
    "dev:linux": "elur dev --target linux --app src/entry.ts --dev-fast",
    "build:web": "elur build --target web --app src/entry.ts",
    "build:android":
        "elur build --target android --apk --app src/entry.ts",
    "build:linux": "elur build --target linux --app src/entry.ts",
    "gen:routes": "elur gen-routes --app src/app",
    "sdui:catalog": "elur sdui catalog",
};

if (template === "sdui") {
    baseScripts.gateway =
        "elur sdui gateway --dir docs --key keys/app.key --pubkey keys/app.pub --require-sig";
    baseScripts["sdui:inspect"] =
        "elur sdui inspect docs/home.envelope.json";
}

// Contexto de entorno/dev/build embebido en el AGENTS.md de todo
// scaffold — condensa docs/INSTALACION-Y-DEV.md (que además se copia
// íntegra a docs/ del proyecto).
const agentsDev = `## Entorno, desarrollo y build

Toolchain: el paquete instala el binario \`elur\`
(\`node_modules/.bin\`); los scripts de \`package.json\` ya lo invocan.
\`bun run doctor\` valida el entorno (web/android — linux/windows no
tienen checks aún).

Prerequisitos por plataforma:
- web — bun + navegador.
- android — JDK 17+, Android SDK (\`ANDROID_HOME\`/\`ANDROID_SDK_ROOT\`
  o \`targets/android/local.properties\` \`sdk.dir\`), \`cmake\` del
  SDK, Gradle via wrapper. Loop dev: device/emulador + \`adb\`; sin
  device online el bundle queda generado sin push.
- linux — \`libgtk-4-dev\`, \`libsoup-3.0\` dev, \`fontconfig\`,
  \`cmake\`, \`pkg-config\`, compilador C++20, X11/Wayland. El host se
  compila aparte: \`cmake -B targets/linux/build && cmake --build
  targets/linux/build\` (el scaffold no copia \`targets/linux\` — el
  source está en \`node_modules/@elurjs/universal/targets/linux\`).
- windows — host remoto por SSH: \`ELUR_WIN_SSH=user@host[:port]\`
  habilita el relanzado (scp a \`ELUR_WIN_DIR\` + \`schtasks /run
  /tn ELUR_WIN_TASK\`, ADR-0220).

Qué hace cada script:
- \`bun run dev\` — web: \`targets/web/dist\` + servidor en
  http://localhost:3419 con SSE auto-reload; \`--dev-fast\` omite
  ES5/HBC/QJSC (el host cae a source JS).
- \`bun run dev:android\` — sin dev-fast (genera además HBC/QJSC); hot
  path: \`adb push generated/elurApp.js\` → \`am start …dev -e appAsset
  elurApp.dev.js -e devSeq <ms>\` — hot reload con snapshot nav+app
  preservado (ADR-0111). Exige el APK \`.dev\` instalado una vez
  (\`bun run build:android\` + \`adb install\`, o \`elur dev --target
  android --full\` que compila, instala y lanza).
- \`bun run dev:linux\` — \`generated/elurApp.js\` + relanza
  \`targets/linux/build/elur-linux\` si hay binario + display;
  \`--full\` además corre \`cmake --build\` del host.
- \`bun run gen:routes\` — regenera \`src/routes.gen.ts\` cuando hay
  \`app/\` con \`page.ts\` (\`elur dev\` lo corre solo al detectarlo).
- Builds — \`build:web\` → \`targets/web/dist\` (app.js IIFE +
  index.html; \`--ssr\`/\`--ssg\` emiten aparte); \`build:android\` →
  assets JS + .hbc/.qjsc + APK debug (\`--aab\`/\`--release\`/
  \`--splits\`/\`--minify\`; release exige \`--engine\`);
  \`build:linux\` → \`generated/\` + registrar de módulos; packaging
  linux: \`bun node_modules/@elurjs/universal/cli/package-linux.mjs
  --format appimage|deb|rpm|flatpak\` (ADR-0186).
- \`elur dev --target <p>\` watch-reconstruye \`src/\`, \`packages/\` y
  el entry (debounce 400 ms); flags: \`--dev-fast\`, \`--no-serve\`,
  \`--full\`, \`--json\` (NDJSON).

Estructura: \`elur.app.json\` (identidad T-2), \`src/entry.ts\`
(composition root — \`mountApp\` resuelve \`mount.<plataforma>.ts\` en
build, ADR-0101), \`src/app.ts\` (pantalla raíz con el tag \`\` ui\` \`\`),
\`generated/\` (salida de build — nunca editar), \`targets/android/\`
(proyecto Gradle propio; los módulos de paquetes se reintegran en cada
build por los marcadores BEGIN/END ELUR MODULE *).

Referencia completa: \`docs/INSTALACION-Y-DEV.md\` (las rutas
\`cli/\`/\`targets/\`/\`native/\` que cita son del paquete instalado —
\`node_modules/@elurjs/universal/\`).`;

// Sección responsive compartida — modelo vigente en código y docs.
const agentsResponsive = `## Responsive

- Signals de entorno DOM-free (\`src/runtime/environment.ts\`):
  \`viewport\` = \`{width, height, breakpoint, fontScale}\` con
  breakpoints fijos — compact <600, medium <840, expanded ≥840;
  \`windowInsets\` (safe-area + \`imeBottom\` del teclado) y
  \`reducedMotion\`. El host las actualiza en resize/rotación/a11y; se
  consumen como cualquier signal (\`computed\` + interpolación en
  \`ui\`\`). No hay media queries: el modelo es breakpoint-signal +
  Yoga flexbox, igual en los 4 targets.
- Bifurcación por SO: \`Platform.select({android, web, …})\`.
- En documentos SDUI el \`style\` es el mismo Yoga (\`flex\`, \`%\`,
  \`flexWrap\`, \`minWidth\`/\`maxWidth\`, \`aspectRatio\`,
  \`columns\` en \`list\`) — la mayoría del responsive es intrínseco.
  Para layout estructural por tamaño: declara una signal en el doc
  (\`"signals": {"vw": 0}\`), aliméntala desde \`viewport\` en el
  código (\`mounted.signals["vw"].value = viewport.value.width\` o
  \`updateDataModel\` en A2UI) y usa \`when\`/\`switch\` con
  \`gte\`/\`lt\`. Ojo: el handshake \`profile\` solo lleva
  platform/ir/sdui — el gateway no conoce el tamaño de pantalla.`;

writeFileSync(join(dest, "package.json"), JSON.stringify({
    name: appName.toLowerCase().replace(/\s+/g, "-"),
    private: true,
    type: "module",
    scripts: baseScripts,
    dependencies: { "@elurjs/universal": universalDep },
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

if (template === "sdui") {
    mkdirSync(join(dest, "keys"), { recursive: true });
    mkdirSync(join(dest, "docs"), { recursive: true });
    mkdirSync(join(dest, ".agents"), { recursive: true });
    mkdirSync(join(dest, ".cursor"), { recursive: true });

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const privPem = privateKey.export({ format: "pem", type: "pkcs8" });
    const pubX = createPublicKey(privateKey).export({ format: "jwk" }).x;
    writeFileSync(join(dest, "keys/app.key"), privPem);
    writeFileSync(join(dest, "keys/app.pub"), pubX + "\n");

    const seedEnv = {
        sdui: 1,
        seq: 1,
        etag: "home@1",
        ttl: 300,
        signals: {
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
                                    text: "1) bun run gateway  2) bun run dev  3) ejecuta antigravity/opencode/claude en esta carpeta: las tools MCP publican en vivo sin recompilar.",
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
                command: "bun",
                args: [
                    "./node_modules/@elurjs/universal/cli/elur.mjs",
                    "sdui",
                    "mcp",
                    "--key",
                    "./keys/app.key",
                    "--kid",
                    "app",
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
\`{ "type": "local", "command": ["bun", ...args] }\` bajo
\`mcp.servers\`). Tras registrarlo reinicia el cliente/sesión para que
cargue las tools — si las \`sdui_*\`/\`a2ui_*\` no aparecen en tu
sesión, dilo al usuario; **no improvices** con el CLI ni editando
envelopes.

Requisito previo: \`bun install\` hecho (el server vive en el paquete) y
\`bun run gateway\` corriendo para que publish/serve respondan.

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
   layout/a11y; corrige lo que reporte ANTES de publicar.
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

## Arquitectura: código + superficie

- El shell compilado (\`src/app.ts\`) envuelve la región viva: el body
  se interpola como \`\${body}\` dentro del \`ui\`\`.
  \`fetchServed\` + \`materializeServed\` convierten el envelope firmado
  en \`{document, signals, handlers}\` (el mismo shape que produce
  \`ui\`\`); \`mountA2uiSurface\` hace lo propio con mensajes A2UI.
- Patrones válidos: doc como ruta entre rutas de código; doc embebido
  como sección dentro de una página compilada; N regiones vivas cada
  una con su propio ciclo de publicación.
- Puente de datos — doc→código: \`emitAction\` recibe intents
  \`{emit:"nombre", args:{…}}\` (formularios, taps → lógica, \`router\`,
  \`kv\`). Código→doc: \`updateDataModel\` con \`append:true\` (parche
  O(1) sin remount) o escritura en \`mounted.signals\`. El loop:
  doc emite → tu lógica resuelve → reescribes el dataModel.
- Estado: signals del doc (\`set\`/\`send\`/máquinas) viven dentro del
  documento; signals de la app viven en el código. El doc es **dato** —
  solo nodos del catálogo — así que los componentes de código
  contienen regiones de doc, nunca al revés.

${agentsDev}

${agentsResponsive}

## Fronteras

- MCP = la superficie server-driven. El shell (\`src/entry.ts\`,
  \`src/app.ts\`, barra de estado) es TypeScript compilado: cambiarlo =
  editar código + \`elur dev\` reconstruye. No se publica por MCP.
- Nunca tocar \`keys/app.key\` (privada), \`generated/\` ni el gateway.
- Cada proyecto firma con sus llaves: documentos de otro proyecto se
  rechazan (\`Ed25519 FAIL\`).
- Prerequisitos: \`bun run gateway\` corriendo + un cliente abierto
  (\`bun run dev\`, \`dev:android\` con APK instalado, o \`dev:linux\`
  con el binario en \`targets/linux/build/elur-linux\`).
- Guía detallada del flujo y anti-patrones:
  \`docs/skills/elur-sdui-mcp/SKILL.md\`
`);

    cpSync(join(root, "docs/skills"), join(dest, "docs/skills"), {
        recursive: true,
    });

    writeFileSync(join(dest, "src/verify.ts"), `import { ElurTextEncoder } from "@elurjs/universal";
import { resolveModule } from "@elurjs/universal/native";
import { CRYPTO_MODULE, moduleVerifier, type SduiSig, type VerifyFn } from "@elurjs/universal/sdui";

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
`);

    writeFileSync(join(dest, "src/app.ts"), `import {
    computed, createRouter, defineRoutes, HTTP_MODULE, httpTransport,
    IR_VERSION, signal, ui, type HttpRequest, type HttpResponse, type UIResult,
} from "@elurjs/universal";
import { resolveModule } from "@elurjs/universal/native";
import { Platform } from "@elurjs/universal/platform";
import {
    a2uiActions, createA2uiRenderer, createMemorySeqStore, fetchServed,
    materializeServed, mountA2uiSurface, SDUI_VERSION,
    type A2uiSurfaceHandle, type MountedSdui,
} from "@elurjs/universal/sdui";
import { createUniversalVerifier } from "./verify";

export const TRUSTED_SIGNERS: Record<string, string> = {
    app: "${pubX}",
};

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

const seqStore = createMemorySeqStore();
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
            Ejecuta "bun run gateway" en tu proyecto.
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

async function reportAction(kind: string, payload: Record<string, unknown>): Promise<void> {
    lastActionText.value = kind + ": " + JSON.stringify(payload);
    try {
        const t = makeTransport(gatewayUrl.value);
        await t({
            method: "POST",
            url: gatewayUrl.value + "/action",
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

function swapBody(mounted: MountedSdui): void {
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
    };
    const res = await fetchServed({
        url: base,
        doc: docName,
        profile: { platform: plat, ir: IR_VERSION, sdui: SDUI_VERSION },
        transport,
        verify,
        policy,
    });
    if (res.mode === "notModified") return;
    activeSurface?.destroy();
    activeSurface = null;
    activeSurfaceId = "";
    const mounted = materializeServed(res, {
        actions: {
            emitAction: (args) => { void reportAction("sdui.emit", args); },
        },
    }, undefined, policy);
    revNum.value = rev;
    modeBadge.value = "SDUI Signed";
    const seq = res.mode === "live" ? res.envelope.seq : "-";
    statusText.value = \`Ed25519 OK · doc=\${docName} · seq=\${seq ?? "-"}\`;
    swapBody(mounted);
}

function applyA2uiEvent(ev: {
    rev: number;
    surfaceId?: string;
    append?: boolean;
    messages?: unknown[];
}): void {
    const sid = ev.surfaceId ?? "agente";
    const msgs = ev.messages ?? [];
    if (!ev.append || activeSurfaceId !== sid || !activeSurface) {
        activeSurface?.destroy();
        a2uiRenderer.dispose(sid);
        activeSurfaceId = sid;
        activeSurface = mountA2uiSurface(a2uiRenderer, sid, {
            actions: a2uiActions({
                onAction: (a) => { void reportAction("a2ui.action", a); },
                onFunction: (f) => { void reportAction("a2ui.function", f); },
            }),
            mount: (m) => {
                swapBody(m);
            },
        });
        for (const m of msgs) activeSurface.apply(m);
        revNum.value = ev.rev;
        modeBadge.value = "A2UI Live";
        statusText.value = \`Surface "\${sid}" montada (\${msgs.length} msgs)\`;
        return;
    }
    const prevMounts = structuralMounts.value;
    for (const m of msgs) activeSurface.apply(m);
    if (structuralMounts.value === prevMounts) {
        dataPatches.value += msgs.length;
    }
    revNum.value = ev.rev;
    modeBadge.value = "A2UI Live";
    statusText.value = \`Surface "\${sid}" actualizada O(1) · \${lastActionText.value || "en vivo"}\`;
}

async function handleGatewayEvent(ev: Record<string, unknown>): Promise<void> {
    if (!ev || ev.changed !== true) return;
    const nextRev = typeof ev.rev === "number" ? ev.rev : 0;
    if (nextRev <= revNum.value) return;
    try {
        if (ev.kind === "a2ui") {
            applyA2uiEvent({
                rev: nextRev,
                surfaceId: typeof ev.surfaceId === "string" ? ev.surfaceId : undefined,
                append: ev.append === true,
                messages: Array.isArray(ev.messages) ? ev.messages : [],
            });
        } else {
            const doc = typeof ev.doc === "string" ? ev.doc : "home";
            await applySduiDoc(doc, nextRev);
        }
    } catch (err) {
        statusText.value = "Rechazado: " + (err instanceof Error ? err.message : String(err));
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
        void t({
            method: "GET",
            url: gatewayUrl.value + "/poll?since=" + revNum.value,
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

    writeFileSync(join(dest, "src/entry.ts"), `// Entry único (ADR-0101): mountApp resuelve la plataforma en
// build — este archivo sirve a web y Android tal cual.
import { mountApp } from "@elurjs/universal/app/mount";
import { createApp } from "./app";

void mountApp(createApp());
`);
}

// Contexto para agentes: la referencia completa de install/dev/build
// viaja en docs/ del proyecto (las rutas que cita son del paquete
// instalado — el AGENTS.md lo aclara).
mkdirSync(join(dest, "docs"), { recursive: true });
cpSync(
    join(root, "docs/INSTALACION-Y-DEV.md"),
    join(dest, "docs/INSTALACION-Y-DEV.md"),
);

if (template !== "sdui") {
    writeFileSync(join(dest, "AGENTS.md"), `# AGENTS — Elur project

App consumidora de \`@elurjs/universal\` (scaffold \`elur create\`,
ADR-0103). La UI vive en \`src/\` con el tag \`\` ui\` \`\` → IR
declarativo que \`mountApp\` aplica al backend de cada plataforma
(web/android/linux/windows).

${agentsDev}

${agentsResponsive}

## Reglas

- \`generated/\` y \`targets/*/dist/\` son salida de build — nunca
  editarlos.
- El toolchain está en el paquete:
  \`node_modules/@elurjs/universal/cli/\` (los scripts de
  \`package.json\` ya lo invocan).
`);
}

// Copia del host Android (template del framework — excluye outputs).
const tpl = join(root, "targets/android");
const out = join(dest, "targets/android");
mkdirSync(out, { recursive: true });
cpSync(tpl, out, {
    recursive: true,
    filter: (src) => {
        const rel = src.slice(tpl.length);
        return !/[/\\](\.gradle|build|captures|\.idea|\.cxx)([/\\]|$)/
            .test(rel) &&
            !/local\.properties$/.test(rel) &&
            !/[/\\]assets[/\\]elur/.test(rel) && // assets son por build
            !/[/\\]\.kotlin[/\\]/.test(rel) &&
            // tooling del repo — no de la app consumidora
            !/[/\\](benchmark|engines)([/\\]|$)/.test(rel) &&
            // artefactos Skia locales (gitignored, opt-in) — el cap
            // `skia` reporta false y el host degrada a Platform Views
            !/[/\\]skia-libs([/\\]|$)/.test(rel);
    },
});

// Sustituciones de identidad de app (ADR-0103 §2 — marcadores) y limpieza
// de módulos del monorepo para que la app consumidora arranque sin depender
// de plugins opcionales (@elurjs/i18n, @elurjs/kv, @elurjs/location).
const ktsPath = join(out, "app/build.gradle.kts");
writeFileSync(ktsPath, readFileSync(ktsPath, "utf8")
    .replace('applicationId = "com.elur.universal"',
        `applicationId = "${appId}"`)
    .replace(
        /\/\/ BEGIN ELUR MODULE SOURCES[\s\S]*?\/\/ END ELUR MODULE SOURCES/,
        "// BEGIN ELUR MODULE SOURCES (generated — do not edit)\n" +
        "            // END ELUR MODULE SOURCES",
    ));

const stringsPath = join(out, "app/src/main/res/values/strings.xml");
writeFileSync(stringsPath, readFileSync(stringsPath, "utf8")
    .replace(">Elur Universal<", `>${appName}<`));

const manifestPath = join(out, "app/src/main/AndroidManifest.xml");
writeFileSync(manifestPath, readFileSync(manifestPath, "utf8")
    .replace('android:scheme="elur"', `android:scheme="${scheme}"`)
    .replace(
        /<!-- BEGIN ELUR MODULE PERMISSIONS[\s\S]*?<!-- END ELUR MODULE PERMISSIONS -->/,
        "<!-- BEGIN ELUR MODULE PERMISSIONS (generated — do not edit) -->\n" +
        "    <!-- END ELUR MODULE PERMISSIONS -->",
    ));

const registrarPath = join(
    out, "app/src/main/java/com/elur/universal/ElurModuleRegistrar.kt");
if (existsSync(registrarPath)) {
    writeFileSync(registrarPath, `// Generated by cli/gen-host-integration.mjs — do not edit.
package com.elur.universal

import android.app.Activity

object ElurModuleRegistrar {
    fun registerAll(renderer: ElurHostRenderer, activity: Activity) {
    }
}
`);
}

// El scaffold consumidor solo lleva :app — :engines:hermesvm (publicación
// AAR) y :benchmark (macrobenchmark) son tooling del repo del framework.
const settingsPath = join(out, "settings.gradle.kts");
writeFileSync(settingsPath, readFileSync(settingsPath, "utf8")
    .split("\n")
    .filter((l) => !/include\(":(engines|benchmark)/.test(l))
    .join("\n"));

// CMakeLists resuelve framework/native subiendo 6 niveles desde cpp/ —
// en una app consumidora native/ vive dentro del paquete instalado.
const cmakePath = join(out, "app/src/main/cpp/CMakeLists.txt");
writeFileSync(cmakePath, readFileSync(cmakePath, "utf8")
    .replace("${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native",
        "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../node_modules/" +
        "@elurjs/universal/native"));

// local.properties nunca se copia del template — si el entorno de quien
// ejecuta `elur create` tiene SDK Android local, se genera apuntando a
// su ruta y queda cubierto por .gitignore.
const sdkCandidate = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), "Android/Sdk"),
    join(homedir(), "Library/Android/sdk"),
].find((p) => p && existsSync(p));
if (sdkCandidate) {
    writeFileSync(
        join(out, "local.properties"),
        `sdk.dir=${sdkCandidate.replace(/\\/g, "\\\\")}\n`,
    );
}

writeFileSync(join(dest, ".gitignore"), `node_modules/
generated/
dist/
keys/*.key
targets/web/dist/
targets/android/.gradle/
targets/android/**/build/
targets/android/app/.cxx/
targets/android/local.properties
targets/android/keystore/
targets/android/app/src/main/assets/elur*
`);

writeFileSync(join(dest, "README.md"), `# ${appName}

App Elur Universal — generada por \`elur create\` (ADR-0103).

## Setup

\`\`\`bash
bun install
bun run doctor            # verifica toolchain (SDK/NDK Android, engines)
\`\`\`

\`targets/android/local.properties\` con \`sdk.dir\` — el scaffold no lo
crea (ruta local de cada máquina).

## Desarrollo y build

\`\`\`bash
bun run dev               # web → targets/web/dist (abre dist/index.html)
bun run dev:android       # rebuild + push JS al device (app .dev instalada)
bun run build:web         # bundle web → targets/web/dist
bun run build:android     # assets JS/HBC/QJSC + APK debug
\`\`\`

## Estructura

- \`elur.app.json\` — identidad (name, applicationId, scheme, engine,
  surface: native|custom|auto).
- \`src/entry.ts\` — composition root único (\`mountApp\`).
- \`src/app.ts\` — pantalla raíz (template tag \`\` ui\`\` \`\` — IR declarativo).
- \`targets/android/\` — proyecto nativo propio: editable, regenerable.
  Los módulos de paquetes se reintegran en cada \`elur build\`
  (BEGIN/END ELUR MODULE SOURCES en app/build.gradle.kts).
`);

console.log(`[create] ${appName} → ${dest}`);
console.log(`  id=${appId} scheme=${scheme}://app — targets/android copiado`);
console.log(`  siguiente: bun install && elur doctor && elur build --target android`);
