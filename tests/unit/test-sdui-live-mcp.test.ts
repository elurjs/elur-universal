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

        const pubWithManifest = await mcp.callTool<{
            published: boolean;
            diagnostics: Array<{ rule: string }>;
        }>("sdui_publish", {
            doc: "home",
            manifest: { actions: { "habit.bump": {} } },
            envelope: {
                sdui: 1,
                signals: { n: 0 },
                doc: {
                    root: {
                        type: "column",
                        style: { padding: 16 },
                        children: [{
                            type: "button",
                            id: "bump",
                            style: { minWidth: 44, minHeight: 44 },
                            events: { press: { do: [{ emit: "habit.bump" }] } },
                            children: [{ type: "text", text: "Sumar", style: { fontSize: 14 } }],
                        }],
                    },
                },
            },
        });
        expect(pubWithManifest.published).toBe(true);
        expect(pubWithManifest.diagnostics.some((d) => d.rule === "sdui.manifest.absent")).toBe(false);

        const catFull = await mcp.callTool<{
            exprSignatures: Record<string, string>;
            a2ui: {
                componentSchemas: Record<string, unknown>;
                actions: Record<string, unknown>;
                messages: Record<string, unknown>;
                icons: string[];
            };
        }>("sdui_catalog", {});
        expect(catFull.exprSignatures.formatNumber).toContain("decimals");
        expect(catFull.a2ui.componentSchemas.Button).toBeDefined();
        expect(catFull.a2ui.actions.event).toBeDefined();
        expect(catFull.a2ui.messages.createSurface).toBeDefined();
        expect(catFull.a2ui.icons).toContain("star");

        const catBtn = await mcp.callTool<{ component: string; schema: { required: string[] } }>(
            "sdui_catalog",
            { component: "Button", version: "0.9" },
        );
        expect(catBtn.component).toBe("Button");
        expect(catBtn.schema.required).toContain("child");

        const controlsInspect = await mcp.callTool<{
            ok: boolean;
            diagnostics: Array<{ rule: string }>;
        }>("a2ui_inspect", {
            messages: [
                { version: "v0.9", createSurface: { surfaceId: "ctrl", catalogId: A2UI_BASIC_CATALOG } },
                {
                    version: "v0.9",
                    updateComponents: {
                        surfaceId: "ctrl",
                        components: [
                            { id: "root", component: "Column", gap: 8, children: ["tf", "sl", "cb", "dt"] },
                            { id: "tf", component: "TextField", label: "Meta", value: { path: "/goal" } },
                            { id: "sl", component: "Slider", label: "Nivel", value: { path: "/lvl" }, minValue: 0, maxValue: 10 },
                            { id: "cb", component: "CheckBox", label: "Recordatorio", value: { path: "/rem" } },
                            { id: "dt", component: "DateTimeInput", label: "Hora", value: { path: "/hr" }, type: "time" },
                        ],
                    },
                },
            ],
        });
        expect(controlsInspect.ok).toBe(true);
        expect(controlsInspect.diagnostics).toEqual([]);

        const badA2ui = await mcp.callTool<{
            diagnostics: Array<{ rule: string }>;
        }>("a2ui_inspect", {
            messages: [
                { version: "v0.9", createSurface: { surfaceId: "bad", catalogId: A2UI_BASIC_CATALOG } },
                {
                    version: "v0.9",
                    updateComponents: {
                        surfaceId: "bad",
                        components: [
                            { id: "root", component: "Button", child: "t", style: { padding: 99 }, action: { name: "wrong" } },
                            { id: "t", component: "Text", text: { call: "formatNumber", args: { value: 12.345, maximumFractionDigits: 1 } } },
                        ],
                    },
                },
            ],
        });
        expect(badA2ui.diagnostics.some((d) => d.rule === "sdui.a2ui.prop")).toBe(true);
        expect(badA2ui.diagnostics.some((d) => d.rule === "sdui.a2ui.action")).toBe(true);
        expect(badA2ui.diagnostics.some((d) => d.rule === "sdui.a2ui.func")).toBe(true);

        const badExpr = validateExpr({ formatNumber: { value: 3.14, maximumFractionDigits: 1 } });
        expect(badExpr.some((d) => d.rule === "sdui.expr.option")).toBe(true);

        const hugeRes = await fetch(`${gwUrl}/publish`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pad: "x".repeat(1_200_000) }),
        });
        expect(hugeRes.status).toBe(413);
        const hugeBody = await hugeRes.json() as { diagnostics: Array<{ rule: string }> };
        expect(hugeBody.diagnostics[0].rule).toBe("sdui.gateway.body_too_large");

        // Nueva sesión MCP independiente: sincroniza seqFloor del gateway
        // para no emitir seq=2 repetido que rompa anti-rollback en clientes.
        const mcpRestarted = startMcp([
            "--key", `${keyPfx}.key`,
            "--kid", "app",
            "--gateway", gwUrl,
        ]);
        procs.push(mcpRestarted.proc);
        const pubAfterRestart = await mcpRestarted.callTool<{
            published: boolean;
            seq: number;
        }>("sdui_publish", {
            doc: "home",
            envelope: {
                sdui: 1,
                doc: { root: { type: "text", text: "Sesión MCP reiniciada", style: { fontSize: 16 } } },
            },
        });
        expect(pubAfterRestart.published).toBe(true);
        expect(pubAfterRestart.seq).toBeGreaterThan(pubSdui.seq);

        // ADR-0226 — S1/V1/V3/V6/F3/D2/D5: firma A2UI, rechazo de mensajes inválidos,
        // validación de /action, a2ui_inspect stateful sobre deltas, /poll regresión y --help.
        const helpRes = spawnSync("bun", [ELUR_CLI, "sdui", "gateway", "--help"], {
            cwd: ROOT,
            encoding: "utf8",
            timeout: 5000,
        });
        expect(helpRes.status).toBe(0);
        expect(helpRes.stdout).toContain("gateway");

        const dupGw = spawnSync("bun", [ELUR_CLI, "sdui", "gateway", "--port", String(port)], {
            cwd: ROOT,
            encoding: "utf8",
            timeout: 5000,
        });
        expect(dupGw.status).toBe(1);
        expect(dupGw.stderr).toContain("ocupado");

        const badAction = await fetch(`${gwUrl}/action`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ bad: 1 }),
        });
        expect(badAction.status).toBe(400);

        const pubV1 = await mcp.callTool<{
            ok: boolean;
            published: boolean;
            signed: boolean;
            rev: number;
            seq: number;
        }>("a2ui_publish", {
            surfaceId: "meteo",
            messages: [{
                version: "1.0",
                createSurface: {
                    surfaceId: "meteo",
                    catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                    metadata: { theme: { colorScheme: "dark", primaryColor: "#38BDF8", padding: 16 } },
                    dataModel: { city: "Cartagena" },
                    components: [
                        { id: "root", component: "Column", children: ["t"] },
                        { id: "t", component: "Text", text: { "@path": "/city" } },
                    ],
                },
            }],
        });
        expect(pubV1.published).toBe(true);
        expect(pubV1.signed).toBe(true);
        expect(typeof pubV1.seq).toBe("number");

        // V6: a2ui_inspect de un delta updateDataModel sin createSurface hidrata desde el gateway
        const deltaInspect = await mcp.callTool<{ ok: boolean; diagnostics: unknown[] }>(
            "a2ui_inspect",
            {
                surfaceId: "meteo",
                messages: [{
                    version: "1.0",
                    updateDataModel: { surfaceId: "meteo", path: "/city", value: "Bogotá" },
                }],
            },
        );
        expect(deltaInspect.ok).toBe(true);

        // V3: updateDataModel sin value en v1.0 falla cerrado y NO consume rev
        const revBeforeInvalid = pubV1.rev;
        const badPatch = await mcp.callTool<{ ok: boolean; published: boolean; diagnostics: Array<{ rule: string }> }>(
            "a2ui_publish",
            {
                surfaceId: "meteo",
                append: true,
                messages: [{
                    version: "1.0",
                    updateDataModel: { surfaceId: "meteo", path: "/city" },
                }],
            },
        );
        expect(badPatch.ok).toBe(false);
        expect(badPatch.published).toBe(false);
        expect(badPatch.diagnostics.some((d) => d.rule === "sdui.a2ui.data")).toBe(true);

        const pollCheckRev = await (await fetch(`${gwUrl}/poll?since=0`)).json() as { rev: number };
        expect(pollCheckRev.rev).toBe(revBeforeInvalid);

        // S1: frame A2UI con firma falsificada al gateway --require-sig se rechaza (400)
        const forgedA2ui = await fetch(`${gwUrl}/publish`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                kind: "a2ui",
                a2ui: 1,
                surfaceId: "meteo",
                append: true,
                seq: 9999,
                messages: [{ version: "1.0", updateDataModel: { surfaceId: "meteo", path: "/city", value: "Pwned" } }],
                sig: { alg: "ed25519", key: "AAAA", kid: "app", sig: "BBBB" },
            }),
        });
        expect(forgedA2ui.status).toBe(400);

        // F3: cliente adelantado (since > rev) recibe reset:true y snapshot para recuperarse
        const regressedPoll = await (await fetch(`${gwUrl}/poll?since=999999`)).json() as {
            changed: boolean;
            reset: boolean;
            rev: number;
        };
        expect(regressedPoll.changed).toBe(true);
        expect(regressedPoll.reset).toBe(true);
        expect(regressedPoll.rev).toBe(revBeforeInvalid);
    }, 30000);
});
