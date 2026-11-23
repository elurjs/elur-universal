import { describe, it, expect, afterEach } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    A2UI_BASIC_CATALOG, A2UI_COMPONENTS, EXPR_OPS, validateExpr,
} from "../../src/sdui";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ELUR_CLI = join(ROOT, "cli/elur.mjs");

function startMcp(extraArgs: string[] = []) {
    const proc = spawn("bun", [ELUR_CLI, "sdui", "mcp", ...extraArgs], {
        cwd: ROOT,
        stdio: ["pipe", "pipe", "pipe"],
    });
    const rl = createInterface({ input: proc.stdout! });
    const pending = new Map<number, (v: unknown) => void>();
    rl.on("line", (line) => {
        try {
            const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
            if (typeof msg.id === "number" && pending.has(msg.id)) {
                const res = pending.get(msg.id)!;
                pending.delete(msg.id);
                res(msg);
            }
        } catch {
            // ignorar línea no JSON
        }
    });
    let seq = 1;
    const rpc = <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
        new Promise((resolveRpc) => {
            const id = seq++;
            pending.set(id, resolveRpc as (v: unknown) => void);
            proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        });
    const callTool = async <T = Record<string, unknown>>(
        name: string,
        args: Record<string, unknown> = {},
    ): Promise<T> => {
        const res = await rpc<{ result?: { content?: Array<{ text: string }> } }>(
            "tools/call",
            { name, arguments: args },
        );
        const txt = res.result?.content?.[0]?.text ?? "{}";
        return JSON.parse(txt) as T;
    };
    return { proc, rpc, callTool };
}

async function startGateway(port: number, extraArgs: string[] = []): Promise<ChildProcess> {
    const proc = spawn("bun", [
        ELUR_CLI, "sdui", "gateway", "--port", String(port), ...extraArgs,
    ], {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        try {
            const r = await fetch(`http://127.0.0.1:${port}/poll?since=0`);
            if (r.ok) return proc;
        } catch {
            // esperando bind
        }
        await new Promise((r) => setTimeout(r, 80));
    }
    proc.kill("SIGTERM");
    throw new Error("gateway no arrancó a tiempo");
}

describe("SDUI/A2UI live gateway, MCP tools y --template sdui (ADR-0218)", () => {
    const tempDirs: string[] = [];
    const procs: ChildProcess[] = [];

    afterEach(() => {
        for (const p of procs.splice(0)) {
            try { p.kill("SIGTERM"); } catch { }
        }
        for (const d of tempDirs.splice(0)) {
            rmSync(d, { recursive: true, force: true });
        }
    });

    it("EXPR_OPS cubre las 37 operaciones admitidas por validateExpr y catalog", () => {
        expect(EXPR_OPS).toHaveLength(37);
        for (const op of EXPR_OPS) {
            const sample =
                op === "lit" ? { lit: 1 } :
                op === "ref" ? { ref: "x" } :
                op === "not" || op === "required" || op === "numeric" ||
                op === "email" || op === "len" || op === "abs" ? { [op]: 1 } :
                op === "and" || op === "or" || op === "add" || op === "mul" ||
                op === "concat" || op === "arrayConcat" || op === "min" ||
                op === "max" ? { [op]: [1, 2] } :
                op === "eq" || op === "neq" || op === "lt" || op === "lte" ||
                op === "gt" || op === "gte" || op === "sub" || op === "div" ||
                op === "mod" || op === "includes" ? { [op]: [1, 2] } :
                op === "get" ? { get: [{ lit: { a: 1 } }, "a"] } :
                op === "regex" ? { regex: ["abc", "^a"] } :
                op === "if" || op === "clamp" || op === "lerp" ? { [op]: [1, 0, 2] } :
                op === "interpolate" ? { interpolate: [5, 0, 10, 0, 100] } :
                op === "length" ? { length: { value: "hola", min: 1 } } :
                op === "formatNumber" ? { formatNumber: { value: 42 } } :
                op === "formatCurrency" ? { formatCurrency: { value: 42, currency: "USD" } } :
                op === "formatDate" ? { formatDate: { value: 0, format: "yyyy-MM-dd" } } :
                { pluralize: { value: 1, forms: { one: "1", other: "n" } } };
            const diags = validateExpr(sample);
            expect(diags.filter((d) => d.rule === "sdui.expr.op")).toHaveLength(0);
        }

        const catOut = spawnSync("bun", [ELUR_CLI, "sdui", "catalog", "--json"], {
            cwd: ROOT,
            encoding: "utf8",
        });
        expect(catOut.status).toBe(0);
        const cat = JSON.parse(catOut.stdout);
        expect(cat.exprOps).toEqual([...EXPR_OPS]);
        expect(cat.a2ui.components).toEqual([...A2UI_COMPONENTS]);
    });

    it("create --template sdui genera llaves Ed25519, MCP portable y limpia módulos Android", () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-tpl-sdui-"));
        tempDirs.push(dir);
        const appDir = join(dir, "demo");
        const r = spawnSync("bun", [
            ELUR_CLI, "create", appDir, "--template", "sdui", "--name", "DevFest App",
        ], { cwd: ROOT, encoding: "utf8" });
        expect(r.status).toBe(0);

        expect(existsSync(join(appDir, "keys/app.key"))).toBe(true);
        expect(existsSync(join(appDir, "keys/app.pub"))).toBe(true);
        expect(existsSync(join(appDir, "docs/home.envelope.json"))).toBe(true);
        expect(existsSync(join(appDir, ".agents/mcp_config.json"))).toBe(true);
        expect(existsSync(join(appDir, ".mcp.json"))).toBe(true);

        const agentsCfg = JSON.parse(readFileSync(join(appDir, ".agents/mcp_config.json"), "utf8"));
        expect(agentsCfg.mcpServers["elur-sdui"].args[0]).toBe(
            "./node_modules/@elurjs/universal/cli/elur.mjs",
        );

        const pkgJson = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
        expect(pkgJson.dependencies["@elurjs/universal"]).toMatch(/^\^/);
        expect(pkgJson.dependencies["@elurjs/kv"]).toBeUndefined();
        expect(existsSync(join(appDir, "targets/android"))).toBe(false);

        const addRes = spawnSync("bun", [
            ELUR_CLI, "add", "android", "--local", "--no-install",
        ], { cwd: appDir, encoding: "utf8" });
        expect(addRes.status).toBe(0);

        const registrar = readFileSync(
            join(appDir, "targets/android/app/src/main/java/com/elur/universal/ElurModuleRegistrar.kt"),
            "utf8",
        );
        expect(registrar).not.toContain("ElurKvModule");
        expect(registrar).not.toContain("ElurI18nModule");
        expect(registrar).not.toContain("ElurLocationModule");

        const val = spawnSync("bun", [
            ELUR_CLI, "sdui", "validate", join(appDir, "docs/home.envelope.json"),
            "--require-sig", "--pubkey", join(appDir, "keys/app.pub"),
        ], { cwd: ROOT, encoding: "utf8" });
        expect(val.status).toBe(0);
    });

    it("gateway + MCP publican SDUI firmado, A2UI live + append O(1), SSE/CORS y acciones", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-gw-live-"));
        tempDirs.push(dir);
        const keyPfx = join(dir, "test");
        expect(spawnSync("bun", [ELUR_CLI, "sdui", "keygen", "--out", keyPfx], {
            cwd: ROOT, encoding: "utf8",
        }).status).toBe(0);

        const port = 18471 + Math.floor(Math.random() * 1000);
        const gwUrl = `http://127.0.0.1:${port}`;
        const gw = await startGateway(port, [
            "--key", `${keyPfx}.key`,
            "--pubkey", `${keyPfx}.pub`,
            "--require-sig",
        ]);
        procs.push(gw);

        const optRes = await fetch(`${gwUrl}/serve`, { method: "OPTIONS" });
        expect(optRes.status).toBe(204);
        expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

        const mcp = startMcp([
            "--key", `${keyPfx}.key`,
            "--kid", "app",
            "--gateway", gwUrl,
        ]);
        procs.push(mcp.proc);

        const listRes = await mcp.rpc<{ result: { tools: Array<{ name: string }> } }>("tools/list");
        const toolNames = listRes.result.tools.map((t) => t.name);
        expect(toolNames).toContain("a2ui_inspect");
        expect(toolNames).toContain("a2ui_publish");
        expect(toolNames).toContain("sdui_publish");
        expect(toolNames).toContain("sdui_actions");

        const a2uiMsgs = [
            {
                version: "v0.9",
                createSurface: {
                    surfaceId: "checkin",
                    catalogId: A2UI_BASIC_CATALOG,
                    sendDataModel: true,
                },
            },
            {
                version: "v0.9",
                updateComponents: {
                    surfaceId: "checkin",
                    components: [
                        { id: "root", component: "Column", children: ["hdr", "cupos", "btn"] },
                        { id: "hdr", component: "Text", variant: "h2", text: "Check-in DevFest" },
                        { id: "cupos", component: "Text", text: { path: "/evento/cupos" } },
                        {
                            id: "btn", component: "Button", child: "btnTxt",
                            action: { event: { name: "registrar" } },
                        },
                        { id: "btnTxt", component: "Text", text: "Confirmar asistencia" },
                    ],
                },
            },
            {
                version: "v0.9",
                updateDataModel: {
                    surfaceId: "checkin",
                    path: "/evento",
                    value: { cupos: "Cupos: 50" },
                },
            },
        ];

        const inspectedA2ui = await mcp.callTool<{ ok: boolean; nodes: unknown[] }>(
            "a2ui_inspect",
            { messages: a2uiMsgs },
        );
        expect(inspectedA2ui.ok).toBe(true);
        expect(inspectedA2ui.nodes.length).toBeGreaterThan(0);

        const pubA2ui = await mcp.callTool<{ published: boolean; rev: number }>(
            "a2ui_publish",
            { messages: a2uiMsgs, surfaceId: "checkin" },
        );
        expect(pubA2ui.published).toBe(true);
        expect(pubA2ui.rev).toBe(1);

        const poll1 = await (await fetch(`${gwUrl}/poll?since=0`)).json() as {
            changed: boolean; kind: string; rev: number; messages: unknown[];
        };
        expect(poll1.changed).toBe(true);
        expect(poll1.kind).toBe("a2ui");
        expect(poll1.messages).toHaveLength(3);

        const pubDelta = await mcp.callTool<{ published: boolean; rev: number }>(
            "a2ui_publish",
            {
                surfaceId: "checkin",
                append: true,
                messages: [{
                    version: "v0.9",
                    updateDataModel: {
                        surfaceId: "checkin",
                        path: "/evento/cupos",
                        value: "Cupos: 49",
                    },
                }],
            },
        );
        expect(pubDelta.published).toBe(true);
        expect(pubDelta.rev).toBe(2);

        const pollDelta = await (await fetch(`${gwUrl}/poll?since=1`)).json() as {
            changed: boolean; append: boolean; messages: unknown[];
        };
        expect(pollDelta.changed).toBe(true);
        expect(pollDelta.append).toBe(true);
        expect(pollDelta.messages).toHaveLength(1);

        await fetch(`${gwUrl}/action`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: "a2ui.action", payload: { name: "registrar" } }),
        });
        const acts = await mcp.callTool<{ actions: Array<{ kind: string }> }>("sdui_actions");
        expect(acts.actions).toHaveLength(1);
        expect(acts.actions[0].kind).toBe("a2ui.action");

        const pubSdui = await mcp.callTool<{ published: boolean; signed: boolean; seq: number }>(
            "sdui_publish",
            {
                doc: "home",
                envelope: {
                    sdui: 1,
                    signals: { count: 0 },
                    doc: {
                        root: {
                            type: "column",
                            style: { padding: 16, gap: 12 },
                            children: [
                                { type: "text", text: "Agenda SDUI firmada", style: { fontSize: 18 } },
                            ],
                        },
                    },
                },
            },
        );
        expect(pubSdui.published).toBe(true);
        expect(pubSdui.signed).toBe(true);

        const served = await fetch(`${gwUrl}/serve`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                doc: "home",
                profile: { platform: "web", ir: 10, sdui: 1 },
            }),
        });
        expect(served.status).toBe(200);
        const servedJson = await served.json() as { mode: string; envelope: { sig?: { alg: string } } };
        expect(servedJson.mode).toBe("live");
        expect(servedJson.envelope.sig?.alg).toBe("ed25519");
    }, 20000);
});
