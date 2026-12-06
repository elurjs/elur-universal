import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    createPemSigner,
    createSduiGateway,
    createWasmOracle,
} from "../../packages/sdui-server/src/index";
import { findWorkspaceBoundary, resolveElurPkgDir } from "../../cli/lib-platforms.mjs";

const ROOT = resolve(__dirname, "../..");

async function mcpCall(
    gw: ReturnType<typeof createSduiGateway>,
    method: string,
    params?: Record<string, unknown>,
) {
    const res = await gw.fetch(new Request("http://127.0.0.1:8471/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
    }));
    expect(res.status).toBe(200);
    return (await res.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

function parseToolJson(rpc: { result?: Record<string, unknown>; error?: { code: number; message: string } }): Record<string, unknown> {
    expect(rpc.error).toBeUndefined();
    const content = (rpc.result?.content as Array<{ text?: string }>) ?? [];
    return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("MCP Streamable HTTP (/mcp) parity + Taffy WASM oracle + workspace hoisting (v0.5.2)", () => {
    it("expone e implementa todas las tools MCP en POST /mcp (catalog, inspect, publish, patch, requestPermission, actions)", async () => {
        const { privateKey } = generateKeyPairSync("ed25519");
        const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        const signer = await createPemSigner(privPem, "app");
        const wasmPath = resolve(ROOT, "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm");
        const oracle = await createWasmOracle(readFileSync(wasmPath));

        const gw = createSduiGateway({
            appId: "com.elur.mcp.test",
            publicKey: signer.publicKey(),
            requireSig: true,
            signer,
            oracle,
        });

        // 1) tools/list contiene las 12 tools completas
        const listed = await mcpCall(gw, "tools/list");
        const toolNames = ((listed.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
        for (const reqTool of [
            "sdui_catalog",
            "sdui_schema",
            "sdui_validate",
            "sdui_inspect",
            "a2ui_inspect",
            "sdui_publish",
            "a2ui_publish",
            "a2ui_request_permission",
            "sdui_actions",
            "sdui_simulate",
            "sdui_diff",
            "a2ui_call_renderer",
        ]) {
            expect(toolNames).toContain(reqTool);
        }

        // 2) sdui_catalog devuelve permisos estándar, hooks de ciclo de vida y oracle taffy
        const cat = parseToolJson(await mcpCall(gw, "tools/call", { name: "sdui_catalog", arguments: {} }));
        expect(cat.oracleEngine).toBe("taffy");
        expect(cat.standardPermissions).toContain("camera");
        expect(cat.standardPermissions).toContain("location");
        expect(cat.lifecycleHooks).toEqual(["onMount", "onFocus"]);

        // 3) a2ui_inspect evalúa layout real con Taffy WASM en phone/tablet/desktop
        const surfaceMsgs = [
            {
                version: "1.0",
                createSurface: {
                    surfaceId: "home",
                    catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
                    sendDataModel: true,
                    onMount: [
                        { permission: { action: "check", name: "location", statusPath: "/perms/location" } },
                    ],
                },
            },
            {
                version: "1.0",
                updateDataModel: {
                    surfaceId: "home",
                    value: { title: "MCP Live", count: 1, perms: { location: "prompt" } },
                },
            },
            {
                version: "1.0",
                updateComponents: {
                    surfaceId: "home",
                    components: [
                        { id: "root", component: "Column", children: ["hdr", "btn"], style: { padding: 16, gap: 12, backgroundColor: "#0F172A" } },
                        { id: "hdr", component: "Text", variant: "h2", text: { "@path": "/title" }, style: { color: "#F8FAFC" } },
                        {
                            id: "btn",
                            component: "Button",
                            child: "btnTxt",
                            style: { minHeight: 48, backgroundColor: "#2563EB", borderRadius: 10 },
                            action: {
                                requiresPermission: { permission: "camera", statusPath: "/perms/camera" },
                                event: { name: "ops.snap" },
                            },
                        },
                        { id: "btnTxt", component: "Text", text: "Capturar foto", style: { color: "#FFFFFF" } },
                    ],
                },
            },
        ];

        const inspected = parseToolJson(await mcpCall(gw, "tools/call", {
            name: "a2ui_inspect",
            arguments: { surfaceId: "home", messages: surfaceMsgs },
        }));
        expect(inspected.ok).toBe(true);
        expect(inspected.engine).toBe("taffy");
        const vps = inspected.viewports as Record<string, { ok: boolean; oracleEvaluated: boolean }>;
        expect(vps["phone-390x844"]?.oracleEvaluated).toBe(true);
        expect(vps["desktop-1280x800"]?.ok).toBe(true);

        // 4) a2ui_publish (superficie completa) + a2ui_publish (parche O(1) append:true) + a2ui_request_permission
        const pub = parseToolJson(await mcpCall(gw, "tools/call", {
            name: "a2ui_publish",
            arguments: { surfaceId: "home", messages: surfaceMsgs },
        }));
        expect(pub.ok).toBe(true);
        expect(pub.published).toBe(true);
        expect(typeof pub.frameHash).toBe("string");

        const patch = parseToolJson(await mcpCall(gw, "tools/call", {
            name: "a2ui_publish",
            arguments: {
                surfaceId: "home",
                append: true,
                messages: [{ version: "1.0", updateDataModel: { surfaceId: "home", path: "/count", value: 2 } }],
            },
        }));
        expect(patch.ok).toBe(true);
        expect(patch.append).toBe(true);
        expect(Number(patch.rev)).toBeGreaterThan(Number(pub.rev));

        const reqPerm = parseToolJson(await mcpCall(gw, "tools/call", {
            name: "a2ui_request_permission",
            arguments: {
                surfaceId: "home",
                permission: "microphone",
                mode: "request",
                statusPath: "/perms/mic",
                onResultEvent: "mic.done",
            },
        }));
        expect(reqPerm.ok).toBe(true);
        expect(reqPerm.published).toBe(true);

        // 5) sdui_publish firma y publica un SduiEnvelope v2
        const sduiPub = parseToolJson(await mcpCall(gw, "tools/call", {
            name: "sdui_publish",
            arguments: {
                doc: "about",
                envelope: {
                    sdui: 2,
                    signals: { msg: "Hola SDUI" },
                    doc: { root: { type: "text", text: { expr: { ref: "msg" } } } },
                },
            },
        }));
        expect(sduiPub.ok).toBe(true);
        expect(sduiPub.published).toBe(true);
        expect(sduiPub.doc).toBe("about");
    });

    it("resuelve paquetes @elurjs/* hoisted en workspaces (app/ → ../node_modules/@elurjs/*)", () => {
        const tmp = mkdtempSync(join(tmpdir(), "elur-ws-hoist-"));
        try {
            writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "ws", workspaces: ["app", "server"] }));
            mkdirSync(join(tmp, "app"), { recursive: true });
            writeFileSync(join(tmp, "app/package.json"), JSON.stringify({ name: "app" }));
            mkdirSync(join(tmp, "node_modules/@elurjs/android"), { recursive: true });
            writeFileSync(join(tmp, "node_modules/@elurjs/android/package.json"), JSON.stringify({ name: "@elurjs/android" }));

            expect(findWorkspaceBoundary(join(tmp, "app"))).toBe(tmp);
            expect(resolveElurPkgDir("android", join(tmp, "app"), ROOT)).toBe(join(tmp, "node_modules/@elurjs/android"));
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    });
});
