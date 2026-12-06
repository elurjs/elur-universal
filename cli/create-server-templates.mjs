// cli/create-server-templates.mjs — generador de workspace multi-lenguaje
// (app/ + server/ + contracts/) para `elur create --mode universal-ai|hybrid
// --server go|ts|js` (ADR-0232). Templates delgados que delegan todo el peso
// protocolar/criptográfico a `@elurjs/sdui-server` o `github.com/elurjs/elur-sdui-go`.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Genera `contracts/`, `server/` (go|ts|js), `elur.workspace.json`, `.gitignore`
 *  y `package.json` raíz del workspace multi-lenguaje. */
export function scaffoldServerWorkspace(opts) {
    const {
        dest,
        root,
        appName,
        appId,
        mode,
        serverLang,
        authMode,
        storeMode,
        pubX,
        privPem,
        pkgVersion,
        isLocal,
        pm,
    } = opts;

    const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "elur-app";
    const sduiServerDep = isLocal
        ? `file:${join(root, "packages/sdui-server")}`
        : `^${pkgVersion}`;
    const universalDep = isLocal
        ? `file:${root}`
        : `^${pkgVersion}`;

    mkdirSync(join(dest, "contracts/keys"), { recursive: true });
    mkdirSync(join(dest, "server"), { recursive: true });

    writeFileSync(join(dest, "contracts/keys/app.key"), privPem);
    writeFileSync(join(dest, "contracts/keys/app.pub"), pubX + "\n");

    writeFileSync(join(dest, "contracts/policy.json"), JSON.stringify({
        version: 1,
        appId,
        mode,
        auth: authMode,
        store: storeMode,
        trustedSigners: { app: pubX },
        surfaces: ["home", "assistant"],
        grants: {
            app: {
                emit: ["*"],
                send: ["*"],
                worklets: [],
            },
        },
        endpoints: {
            gateway: "http://127.0.0.1:8471",
            mcp: "http://127.0.0.1:8471/mcp",
        },
    }, null, 2) + "\n");

    writeFileSync(join(dest, "contracts/catalog.custom.json"), JSON.stringify({
        catalogId: `https://${appId.replace(/\./g, "-")}.local/catalog/v1`,
        version: "1.0.0",
        components: {},
    }, null, 2) + "\n");

    writeFileSync(join(dest, "elur.workspace.json"), JSON.stringify({
        workspaceVersion: 1,
        name: appName,
        appId,
        mode,
        server: {
            lang: serverLang,
            dir: "server",
            auth: authMode,
            store: storeMode,
            port: 8471,
        },
        app: { dir: "app" },
        contracts: {
            policy: "contracts/policy.json",
            customCatalog: "contracts/catalog.custom.json",
            publicKey: "contracts/keys/app.pub",
        },
    }, null, 2) + "\n");

    writeFileSync(join(dest, ".gitignore"), [
        "node_modules/",
        "dist/",
        "generated/",
        "contracts/keys/*.key",
        "app/keys/*.key",
        ".sdui-state.json",
        "",
    ].join("\n"));

    if (serverLang === "go") {
        scaffoldGoServer({ dest, root, slug, appName, appId, isLocal, pkgVersion });
    } else if (serverLang === "ts") {
        scaffoldTsServer({ dest, slug, appName, appId, sduiServerDep, universalDep });
    } else if (serverLang === "js") {
        scaffoldJsServer({ dest, slug, appName, appId, sduiServerDep, universalDep });
    } else if (serverLang === "py") {
        scaffoldPythonServer({ dest, root, slug, appName, appId, isLocal, pkgVersion });
    }

    const serverDevCmd =
        serverLang === "go"
            ? "cd server && go mod tidy && go run ./cmd/server"
            : serverLang === "py"
                ? "cd server && python3 src/main.py"
                : `cd server && ${pm.run} dev`;

    const workspaces = (serverLang === "ts" || serverLang === "js")
        ? ["app", "server"]
        : ["app"];

    writeFileSync(join(dest, "package.json"), JSON.stringify({
        name: `${slug}-workspace`,
        private: true,
        type: "module",
        workspaces,
        devDependencies: {
            "@elurjs/universal": universalDep,
        },
        scripts: {
            "dev": "elur dev-workspace",
            "dev:server": serverDevCmd,
            "dev:app": `cd app && ${pm.run} dev`,
            "tck:server": `elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3 --key ./contracts/keys/app.key --aud ${appId}`,
            "keys:rotate": "elur sdui keygen --out ./contracts/keys/app-next",
        },
    }, null, 2) + "\n");

    const mcpStreamableConfig = {
        mcpServers: {
            "elur-sdui": {
                url: "http://127.0.0.1:8471/mcp",
            },
        },
    };
    writeFileSync(join(dest, ".mcp.json"), JSON.stringify(mcpStreamableConfig, null, 2) + "\n");
}

function scaffoldGoServer({ dest, root, slug, appName, appId, isLocal, pkgVersion }) {
    mkdirSync(join(dest, "server/cmd/server"), { recursive: true });
    mkdirSync(join(dest, "server/internal/surfaces"), { recursive: true });
    mkdirSync(join(dest, "server/internal/agents"), { recursive: true });

    const goModLines = [
        `module ${slug}/server`,
        "",
        "go 1.23",
        "",
        `require github.com/elurjs/elur-universal/server-sdks/go v${pkgVersion}`,
    ];
    if (isLocal) {
        goModLines.push("", `replace github.com/elurjs/elur-universal/server-sdks/go => ${join(root, "server-sdks/go")}`);
    }
    writeFileSync(join(dest, "server/go.mod"), goModLines.join("\n") + "\n");

    writeFileSync(join(dest, "server/internal/surfaces/home.go"), `package surfaces

// InitialHomeSurface returns the initial signed A2UI v1.0 surface messages.
func InitialHomeSurface(appName string) []any {
	return []any{
		map[string]any{
			"version": "1.0",
			"createSurface": map[string]any{
				"surfaceId": "home",
				"catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
				"dataModel": map[string]any{
					"status": "Listo (Go server)",
					"clicks": 0,
				},
				"components": []any{
					map[string]any{"id": "root", "component": "Column", "children": []any{"title", "status", "btn"}},
					map[string]any{"id": "title", "component": "Text", "variant": "h2", "text": appName},
					map[string]any{"id": "status", "component": "Text", "text": map[string]any{"@path": "/status"}},
					map[string]any{
						"id":        "btn",
						"component": "Button",
						"child":     "btnTxt",
						"action":    map[string]any{"event": map[string]any{"name": "demo.ping"}},
					},
					map[string]any{"id": "btnTxt", "component": "Text", "text": "Disparar acción al servidor Go"},
				},
			},
		},
	}
}
`);

    writeFileSync(join(dest, "server/internal/agents/actions.go"), `package agents

import (
	"context"
	"fmt"
	"sync/atomic"

	elursdui "github.com/elurjs/elur-universal/server-sdks/go"
)

// RegisterActionHooks connects client actions to signed O(1) A2UI patches.
func RegisterActionHooks(gw *elursdui.Gateway) {
	var counter atomic.Int64
	gw.OnAction("a2ui.action", func(ctx context.Context, _ map[string]any) error {
		n := counter.Add(1)
		_, _, err := gw.PublishDataPatch(ctx, "home", map[string]any{
			"/clicks": n,
			"/status": fmt.Sprintf("Parche O(1) firmado #%d desde Go", n),
		})
		return err
	})
}
`);

    writeFileSync(join(dest, "server/cmd/server/main.go"), `package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"${slug}/server/internal/agents"
	"${slug}/server/internal/surfaces"
	elursdui "github.com/elurjs/elur-universal/server-sdks/go"
)

func main() {
	addr := os.Getenv("ELUR_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8471"
	}
	pubPath := os.Getenv("ELUR_PUBKEY_FILE")
	if pubPath == "" {
		pubPath = filepath.Join("..", "contracts", "keys", "app.pub")
	}
	keyPath := os.Getenv("ELUR_KEY_FILE")
	if keyPath == "" {
		keyPath = filepath.Join("..", "contracts", "keys", "app.key")
	}

	var signer elursdui.Signer
	if pemBytes, err := os.ReadFile(keyPath); err == nil {
		if s, err := elursdui.NewEd25519SignerFromPEM("app", pemBytes); err == nil {
			signer = s
		}
	}
	pubKey := ""
	if pubBytes, err := os.ReadFile(pubPath); err == nil {
		pubKey = strings.TrimSpace(string(pubBytes))
	} else if signer != nil {
		pubKey = signer.PublicKey()
	}

	gw := elursdui.NewGateway(elursdui.Config{
		AppID:        "${appId}",
		PublicKey:    pubKey,
		RequireSig:   pubKey != "",
		Signer:       signer,
		AuthToken:    os.Getenv("ELUR_PUBLISH_TOKEN"),
		AllowAnyCORS: strings.HasPrefix(addr, "127.0.0.1:") || strings.HasPrefix(addr, "localhost:"),
	})

	agents.RegisterActionHooks(gw)
	if signer != nil {
		if _, _, err := gw.PublishA2UI(context.Background(), "home", surfaces.InitialHomeSurface("${appName}"), false); err != nil {
			log.Printf("[elur-go] aviso al sembrar superficie inicial: %v", err)
		}
	}

	log.Printf("[elur-go] SDUI/A2UI server escuchando en http://%s (aud=${appId})", addr)
	log.Fatal(http.ListenAndServe(addr, gw.Handler()))
}
`);
}

function scaffoldTsServer({ dest, slug, appName, appId, sduiServerDep, universalDep }) {
    mkdirSync(join(dest, "server/src"), { recursive: true });
    writeFileSync(join(dest, "server/package.json"), JSON.stringify({
        name: `${slug}-server`,
        private: true,
        type: "module",
        scripts: {
            dev: "tsx src/index.ts",
            start: "tsx src/index.ts",
        },
        dependencies: {
            "@elurjs/sdui-server": sduiServerDep,
            "@elurjs/universal": universalDep,
        },
        devDependencies: {
            tsx: "^4.23.13",
            typescript: "^7.0.2",
            "@types/node": "^22.0.0",
        },
    }, null, 2) + "\n");

    writeFileSync(join(dest, "server/tsconfig.json"), JSON.stringify({
        compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            noEmit: true,
        },
        include: ["src"],
    }, null, 2) + "\n");

    writeFileSync(join(dest, "server/src/surfaces.ts"), `import { buildA2uiSurfaceMessages } from "@elurjs/sdui-server";

export function initialHomeSurface() {
    return buildA2uiSurfaceMessages({
        surfaceId: "home",
        dataModel: { status: "Listo (TypeScript server)", clicks: 0 },
        components: [
            { id: "root", component: "Column", children: ["title", "status", "btn"] },
            { id: "title", component: "Text", variant: "h2", text: "${appName}" },
            { id: "status", component: "Text", text: { "@path": "/status" } },
            {
                id: "btn",
                component: "Button",
                child: "btnTxt",
                action: { event: { name: "demo.ping" } },
            },
            { id: "btnTxt", component: "Text", text: "Disparar acción al servidor TS" },
        ],
    });
}
`);

    writeFileSync(join(dest, "server/src/agent.ts"), `import type { SduiGateway } from "@elurjs/sdui-server";

export function registerAgentHooks(gw: SduiGateway): void {
    let clicks = 0;
    gw.onAction("a2ui.action", async () => {
        clicks += 1;
        await gw.publishDataPatch("home", {
            "/clicks": clicks,
            "/status": \`Parche O(1) firmado #\${clicks} desde TS\`,
        });
    });
}
`);

    writeFileSync(join(dest, "server/src/index.ts"), `import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import {
    createPemSigner, createSduiGateway, createWasmOracle, toNodeHandler,
} from "@elurjs/sdui-server";
import { registerAgentHooks } from "./agent";
import { initialHomeSurface } from "./surfaces";

const host = process.env.ELUR_HOST ?? "127.0.0.1";
const port = Number(process.env.ELUR_PORT ?? "8471");
const keyPath = resolve(process.env.ELUR_KEY_FILE ?? "../contracts/keys/app.key");
const pubPath = resolve(process.env.ELUR_PUBKEY_FILE ?? "../contracts/keys/app.pub");

const signer = existsSync(keyPath)
    ? await createPemSigner(readFileSync(keyPath, "utf8"), "app")
    : undefined;
const publicKey = existsSync(pubPath)
    ? readFileSync(pubPath, "utf8").trim()
    : signer?.publicKey();

let oracle = undefined;
try {
    const req = createRequire(import.meta.url);
    const univDir = dirname(req.resolve("@elurjs/universal/package.json"));
    const wasmPath = join(univDir, "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm");
    if (existsSync(wasmPath)) {
        oracle = await createWasmOracle(readFileSync(wasmPath));
    }
} catch { /* oracle opcional */ }

export const gateway = createSduiGateway({
    appId: "${appId}",
    publicKey,
    requireSig: Boolean(publicKey),
    signer,
    oracle,
    authToken: process.env.ELUR_PUBLISH_TOKEN,
    corsOrigins: host === "127.0.0.1" || host === "localhost" || host === "0.0.0.0" ? "*" : [],
});

registerAgentHooks(gateway);
if (signer) {
    await gateway.publishA2ui("home", initialHomeSurface(), { append: false });
}

createServer(toNodeHandler(gateway)).listen(port, host, () => {
    console.log(\`[elur-ts] SDUI/A2UI server escuchando en http://\${host}:\${port} (aud=${appId}, mcp=/mcp, oracle=\${oracle?.engine ?? "none"})\`);
});
`);
}

function scaffoldJsServer({ dest, slug, appName, appId, sduiServerDep, universalDep }) {
    mkdirSync(join(dest, "server/src"), { recursive: true });
    writeFileSync(join(dest, "server/package.json"), JSON.stringify({
        name: `${slug}-server`,
        private: true,
        type: "module",
        scripts: {
            dev: "node src/index.mjs",
            start: "node src/index.mjs",
        },
        dependencies: {
            "@elurjs/sdui-server": sduiServerDep,
            "@elurjs/universal": universalDep,
        },
        devDependencies: {
            "@types/node": "^22.0.0",
        },
    }, null, 2) + "\n");

    writeFileSync(join(dest, "server/src/surfaces.mjs"), `// @ts-check
import { buildA2uiSurfaceMessages } from "@elurjs/sdui-server";

export function initialHomeSurface() {
    return buildA2uiSurfaceMessages({
        surfaceId: "home",
        dataModel: { status: "Listo (JavaScript ESM server)", clicks: 0 },
        components: [
            { id: "root", component: "Column", children: ["title", "status", "btn"] },
            { id: "title", component: "Text", variant: "h2", text: "${appName}" },
            { id: "status", component: "Text", text: { "@path": "/status" } },
            {
                id: "btn",
                component: "Button",
                child: "btnTxt",
                action: { event: { name: "demo.ping" } },
            },
            { id: "btnTxt", component: "Text", text: "Disparar acción al servidor JS" },
        ],
    });
}
`);

    writeFileSync(join(dest, "server/src/agent.mjs"), `// @ts-check
/** @param {import("@elurjs/sdui-server").SduiGateway} gw */
export function registerAgentHooks(gw) {
    let clicks = 0;
    gw.onAction("a2ui.action", async () => {
        clicks += 1;
        await gw.publishDataPatch("home", {
            "/clicks": clicks,
            "/status": \`Parche O(1) firmado #\${clicks} desde JS\`,
        });
    });
}
`);

    writeFileSync(join(dest, "server/src/index.mjs"), `// @ts-check
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import {
    createPemSigner, createSduiGateway, createWasmOracle, toNodeHandler,
} from "@elurjs/sdui-server";
import { registerAgentHooks } from "./agent.mjs";
import { initialHomeSurface } from "./surfaces.mjs";

const host = process.env.ELUR_HOST ?? "127.0.0.1";
const port = Number(process.env.ELUR_PORT ?? "8471");
const keyPath = resolve(process.env.ELUR_KEY_FILE ?? "../contracts/keys/app.key");
const pubPath = resolve(process.env.ELUR_PUBKEY_FILE ?? "../contracts/keys/app.pub");

const signer = existsSync(keyPath)
    ? await createPemSigner(readFileSync(keyPath, "utf8"), "app")
    : undefined;
const publicKey = existsSync(pubPath)
    ? readFileSync(pubPath, "utf8").trim()
    : signer?.publicKey();

let oracle = undefined;
try {
    const req = createRequire(import.meta.url);
    const univDir = dirname(req.resolve("@elurjs/universal/package.json"));
    const wasmPath = join(univDir, "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm");
    if (existsSync(wasmPath)) {
        oracle = await createWasmOracle(readFileSync(wasmPath));
    }
} catch { /* oracle opcional */ }

export const gateway = createSduiGateway({
    appId: "${appId}",
    publicKey,
    requireSig: Boolean(publicKey),
    signer,
    oracle,
    authToken: process.env.ELUR_PUBLISH_TOKEN,
    corsOrigins: host === "127.0.0.1" || host === "localhost" || host === "0.0.0.0" ? "*" : [],
});

registerAgentHooks(gateway);
if (signer) {
    await gateway.publishA2ui("home", initialHomeSurface(), { append: false });
}

createServer(toNodeHandler(gateway)).listen(port, host, () => {
    console.log(\`[elur-js] SDUI/A2UI server escuchando en http://\${host}:\${port} (aud=${appId}, mcp=/mcp, oracle=\${oracle?.engine ?? "none"})\`);
});
`);
}

function scaffoldPythonServer({ dest, root, slug, appName, appId, isLocal, pkgVersion }) {
    mkdirSync(join(dest, "server/src"), { recursive: true });
    const pySdkPath = join(root, "server-sdks/python");
    const depLine = isLocal && existsSync(pySdkPath)
        ? `-e ${pySdkPath}`
        : `elur-sdui-server @ git+https://github.com/elurjs/elur-universal.git@v${pkgVersion}#subdirectory=server-sdks/python`;

    writeFileSync(join(dest, "server/requirements.txt"), `${depLine}\n`);
    writeFileSync(join(dest, "server/pyproject.toml"), `[project]
name = "${slug}-server"
version = "0.1.0"
requires-python = ">=3.10"
dependencies = [
    "${isLocal && existsSync(pySdkPath) ? "cryptography>=41.0.0" : `elur-sdui-server>=${pkgVersion}`}",
]
`);

    writeFileSync(join(dest, "server/src/main.py"), `"""Servidor SDUI/A2UI en Python para ${appName} (SDUI_GATEWAY_VERSION 1)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

${isLocal && existsSync(pySdkPath) ? `sys.path.insert(0, ${JSON.stringify(pySdkPath)})\n` : ""}from elur_sdui_server import Ed25519Signer, Gateway, GatewayConfig


def initial_home_surface() -> list[dict]:
    return [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "home",
                "catalogId": "https://a2ui.org/specification/v1_0/basic_catalog.json",
                "dataModel": {"clicks": 0, "status": "Listo (Python SDUI SDK)"},
                "components": [
                    {"id": "root", "component": "Column", "style": {"padding": 20, "gap": 12}, "children": ["title", "status"]},
                    {"id": "title", "component": "Text", "text": "${appName}", "style": {"fontSize": 22, "fontWeight": "bold"}},
                    {"id": "status", "component": "Text", "text": {"@path": "/status"}},
                ],
            },
        }
    ]


def main() -> None:
    host = os.environ.get("ELUR_HOST", "127.0.0.1")
    port = int(os.environ.get("ELUR_PORT", "8471"))
    key_path = Path(os.environ.get("ELUR_KEY_FILE", "../contracts/keys/app.key"))
    pub_path = Path(os.environ.get("ELUR_PUBKEY_FILE", "../contracts/keys/app.pub"))

    signer = Ed25519Signer.from_pem(key_path.read_text("utf-8"), kid="app") if key_path.exists() else None
    pubkey = pub_path.read_text("utf-8").strip() if pub_path.exists() else (signer.public_key if signer else "")

    gateway = Gateway(
        GatewayConfig(
            app_id="${appId}",
            public_key=pubkey,
            require_sig=bool(pubkey),
            signer=signer,
            auth_token=os.environ.get("ELUR_PUBLISH_TOKEN", ""),
            allow_any_cors=host in ("127.0.0.1", "localhost"),
        )
    )

    if signer is not None:
        gateway.publish_a2ui("home", initial_home_surface(), append=False)

    server = gateway.create_http_server(host, port)
    print(f"[elur-py] SDUI/A2UI server escuchando en http://{host}:{port} (aud=${appId})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
`);
}
