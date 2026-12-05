// @vitest-environment node
// Fase 3 (ADR-0233, ADR-0234, ADR-0235):
// - Constrained Decoding (`compileSduiSchema` + `elur sdui schema`) & Signed Custom Catalogs
// - A2UI v1.0 deferreds (`@index`, `Slider.steps`, `ValidationResult.{code,severity}`,
//   `allowedParents`/`allowedChildren`, `allowedRendererFunctions`)
// - Visual/Interactive Feedback Loop (`renderWireframeSvg`, `simulateEnvelope`, `diffEnvelopes`)
// - MCP Next-Gen (Resources/Subscribe/Prompts/Tools) & Bidirectional RPC (`/rpc/agent`, `/rpc/response`)
// - Progressive Streaming (`createProgressiveFramer`), `<surface-slot>` Multi-Agent Isolation,
//   Offline-First Cache + PoP Outbox, and Realtime Client (`native-sse` + poll fallback)

import { describe, it, expect } from "vitest";
import {
    createPublicKey, generateKeyPairSync, sign as cryptoSign,
    verify as cryptoVerify,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    A2UI_BASIC_CATALOG_V1, catalogManifestSigPayload, compileSduiSchema,
    computeBackoffMs, createA2uiRenderer, createActionOutbox,
    createCatalogRegistry, createProgressiveFramer, createRealtimeClient,
    createSduiCacheStore, createSurfaceHost, createSurfaceSlot,
    defineCatalogComponent, diffEnvelopes, renderWireframeSvg, SDUI_VERSION,
    sigPayload, simulateEnvelope, skeletonComponent, verifyA2uiFrames,
    verifyCatalogManifest,
    type SduiEnvelope, type SduiSig, type SduiSigner, type SeqKv,
    type SignedCatalogManifest, type SignedClientAction,
} from "../../src/sdui/index";
import { createSduiGateway } from "../../packages/sdui-server/src/index";
import type { ModuleHandle } from "../../src/native/module";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ELUR_CLI = join(ROOT, "cli/elur.mjs");

const verifyEd25519 = (payload: string, sig: SduiSig): boolean => {
    try {
        return cryptoVerify(
            null,
            Buffer.from(payload, "utf8"),
            createPublicKey({
                key: { kty: "OKP", crv: "Ed25519", x: sig.key },
                format: "jwk",
            }),
            Buffer.from(sig.sig, "base64url"),
        );
    } catch {
        return false;
    }
};

function makeSigner(kid: string): SduiSigner & { pubX: string } {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pubX = publicKey.export({ format: "jwk" }).x!;
    return {
        alg: "ed25519",
        pubX,
        kid: () => kid,
        publicKey: () => pubX,
        sign: async (payload: string): Promise<SduiSig> => ({
            alg: "ed25519",
            kid,
            key: pubX,
            sig: cryptoSign(null, Buffer.from(payload, "utf8"), privateKey)
                .toString("base64url"),
        }),
    };
}

function makeMemoryKv(): SeqKv {
    const m = new Map<string, string>();
    return {
        get: (k) => Promise.resolve(m.get(k) ?? null),
        set: (k, v) => { m.set(k, v); return Promise.resolve(); },
        del: (k) => { m.delete(k); return Promise.resolve(); },
        keys: () => Promise.resolve(Array.from(m.keys())),
    };
}

describe("ADR-0233 — Constrained Decoding Schema Compiler & Signed Custom Catalogs", () => {
    it("compila json-schema, openai, anthropic, gemini y gbnf incluyendo componentes custom", async () => {
        const signer = makeSigner("cat-root");
        const manifestBase: SignedCatalogManifest = {
            version: 1,
            catalogId: "https://miapp.com/ui/v1",
            catalogVersion: "1.0.0",
            aud: "com.miapp",
            components: {
                MetricCard: defineCatalogComponent({
                    name: "MetricCard",
                    props: { title: { type: "string" }, value: { type: "number" } },
                    required: ["title"],
                    allowedChildren: ["Text"],
                    fallback: { type: "text", text: "[MetricCard]" },
                }).schema,
            },
        };
        const signedManifest: SignedCatalogManifest = {
            ...manifestBase,
            sig: await signer.sign(catalogManifestSigPayload(manifestBase)),
        };
        expect((await verifyCatalogManifest(
            signedManifest, verifyEd25519, { "cat-root": signer.pubX }, "com.miapp",
        )).ok).toBe(true);

        const js = compileSduiSchema({
            format: "json-schema",
            customCatalogs: [signedManifest],
        }) as Record<string, unknown>;
        expect(js.$schema).toContain("2020-12");
        expect(JSON.stringify(js)).toContain("MetricCard");

        const openai = compileSduiSchema({ format: "openai", customCatalogs: [signedManifest] }) as {
            type: string; json_schema: { strict: boolean };
        };
        expect(openai.type).toBe("json_schema");
        expect(openai.json_schema.strict).toBe(true);

        const anthropic = compileSduiSchema({ format: "anthropic" }) as { input_schema: unknown };
        expect(anthropic.input_schema).toBeDefined();

        const gemini = compileSduiSchema({ format: "gemini" }) as { type: string };
        expect(gemini.type).toBe("OBJECT");

        const gbnf = compileSduiSchema({ format: "gbnf", customCatalogs: [signedManifest] }) as string;
        expect(gbnf).toContain("component-name ::=");
        expect(gbnf).toContain("MetricCard");

        const cliOut = spawnSync("bun", [ELUR_CLI, "sdui", "schema", "--format", "gbnf"], {
            cwd: ROOT, encoding: "utf8",
        });
        expect(cliOut.status).toBe(0);
        expect(cliOut.stdout).toContain("root ::=");
    });

    it("OpenAI strict:true cumple contrato oficial en cada objeto (required exhaustivo, additionalProperties:false, sin oneOf ni objetos abiertos)", () => {
        const assertOpenAiStrict = (node: unknown, path = "$") => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node)) {
                node.forEach((item, idx) => assertOpenAiStrict(item, `${path}[${idx}]`));
                return;
            }
            const obj = node as Record<string, unknown>;
            expect(Object.keys(obj).length, `${path} no puede ser esquema vacío {}`).toBeGreaterThan(0);
            expect(obj.oneOf, `${path} no debe usar oneOf en OpenAI strict`).toBeUndefined();
            expect(obj.default, `${path} no debe usar default en OpenAI strict`).toBeUndefined();
            expect(obj.minItems, `${path} no debe usar minItems en OpenAI strict`).toBeUndefined();
            expect(obj.minLength, `${path} no debe usar minLength en OpenAI strict`).toBeUndefined();

            if (obj.type === "object" || (Array.isArray(obj.type) && obj.type.includes("object"))) {
                expect(obj.properties, `${path} object debe declarar properties`).toBeDefined();
                expect(obj.additionalProperties, `${path} additionalProperties debe ser false`).toBe(false);
                const propKeys = Object.keys(obj.properties as Record<string, unknown>).sort();
                const reqKeys = Array.isArray(obj.required) ? [...(obj.required as string[])].sort() : [];
                expect(reqKeys, `${path} required debe listar todas las properties`).toEqual(propKeys);
                for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
                    assertOpenAiStrict(v, `${path}.properties.${k}`);
                }
            }
            if (obj.items) assertOpenAiStrict(obj.items, `${path}.items`);
            if (Array.isArray(obj.anyOf)) {
                (obj.anyOf as unknown[]).forEach((v, idx) => assertOpenAiStrict(v, `${path}.anyOf[${idx}]`));
            }
        };

        for (const version of ["1.0", "0.9"] as const) {
            for (const profile of ["compact", "full"] as const) {
                const res = compileSduiSchema({ format: "openai", version, profile }) as {
                    type: string;
                    json_schema: { name: string; strict: boolean; schema: Record<string, unknown> };
                };
                expect(res.type).toBe("json_schema");
                expect(res.json_schema.strict).toBe(true);
                expect(res.json_schema.schema.type).toBe("object");
                assertOpenAiStrict(res.json_schema.schema);
            }
        }

        // Verificar también la salida directa del CLI `elur sdui schema --format openai --version 1.0`
        const cli = spawnSync("bun", [ELUR_CLI, "sdui", "schema", "--format", "openai", "--version", "1.0"], {
            cwd: ROOT, encoding: "utf8",
        });
        expect(cli.status).toBe(0);
        const parsed = JSON.parse(cli.stdout) as {
            json_schema: { strict: boolean; schema: Record<string, unknown> };
        };
        expect(parsed.json_schema.strict).toBe(true);
        assertOpenAiStrict(parsed.json_schema.schema);
    });

    it("A1.3: contratos estrictos por proveedor para Gemini, Anthropic y GBNF (v1.0/v0.9, compact/full y CLI)", () => {
        const VALID_GEMINI_TYPES = new Set(["OBJECT", "ARRAY", "STRING", "NUMBER", "INTEGER", "BOOLEAN"]);
        const assertGeminiValid = (node: unknown, path = "$"): void => {
            expect(node && typeof node === "object" && !Array.isArray(node), `${path} debe ser objeto`).toBe(true);
            const obj = node as Record<string, unknown>;
            expect(Object.keys(obj).length, `${path} no puede ser esquema vacío {}`).toBeGreaterThan(0);
            expect(obj.$schema, `${path} no debe incluir $schema`).toBeUndefined();
            expect(obj.additionalProperties, `${path} Gemini prohíbe additionalProperties`).toBeUndefined();
            expect(obj.oneOf, `${path} Gemini prohíbe oneOf`).toBeUndefined();
            expect(obj.default, `${path} Gemini no soporta default`).toBeUndefined();
            expect(obj.minLength, `${path} Gemini no soporta minLength`).toBeUndefined();
            if (obj.anyOf) {
                expect(Array.isArray(obj.anyOf)).toBe(true);
                (obj.anyOf as unknown[]).forEach((v, i) => assertGeminiValid(v, `${path}.anyOf[${i}]`));
                return;
            }
            expect(typeof obj.type === "string" && VALID_GEMINI_TYPES.has(obj.type), `${path} type inválido: ${String(obj.type)}`).toBe(true);
            if (obj.type === "OBJECT") {
                const props = obj.properties as Record<string, unknown> | undefined;
                expect(props && Object.keys(props).length > 0, `${path} OBJECT debe tener properties no vacías`).toBe(true);
                for (const [k, v] of Object.entries(props!)) {
                    assertGeminiValid(v, `${path}.properties.${k}`);
                }
            }
            if (obj.type === "ARRAY") {
                assertGeminiValid(obj.items, `${path}.items`);
            }
        };

        const assertAnthropicValid = (node: unknown, path = "$"): void => {
            expect(node && typeof node === "object" && !Array.isArray(node), `${path} debe ser objeto`).toBe(true);
            const obj = node as Record<string, unknown>;
            expect(Object.keys(obj).length, `${path} no puede ser esquema vacío {}`).toBeGreaterThan(0);
            expect(obj.$schema, `${path} no debe incluir $schema`).toBeUndefined();
            expect(obj.oneOf, `${path} debe usar anyOf en lugar de oneOf`).toBeUndefined();
            if (obj.properties && typeof obj.properties === "object") {
                for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
                    assertAnthropicValid(v, `${path}.properties.${k}`);
                }
            }
            if (obj.items) assertAnthropicValid(obj.items, `${path}.items`);
            if (Array.isArray(obj.anyOf)) {
                (obj.anyOf as unknown[]).forEach((v, i) => assertAnthropicValid(v, `${path}.anyOf[${i}]`));
            }
        };

        const assertGbnfValid = (grammar: string, version: "1.0" | "0.9"): void => {
            const lines = grammar.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
            const defined = new Set<string>();
            const bodies: string[] = [];
            for (const line of lines) {
                const m = /^([a-z][a-z0-9-]*)\s*::=\s*(.+)$/.exec(line);
                expect(m, `regla GBNF inválida: ${line}`).not.toBeNull();
                defined.add(m![1]);
                bodies.push(m![2]);
            }
            expect(defined.has("root")).toBe(true);
            // Verificar que cada no-terminal referenciado fuera de literales/char-classes existe
            for (const body of bodies) {
                const stripped = body
                    .replace(/"(?:\\.|[^"\\])*"/g, " ")
                    .replace(/\[(?:\\.|[^\]\\])*\]/g, " ");
                const refs = stripped.match(/\b[a-z][a-z0-9-]*\b/g) ?? [];
                for (const ref of refs) {
                    expect(defined.has(ref), `no-terminal GBNF indefinido: ${ref}`).toBe(true);
                }
            }
            expect(grammar).toContain(version === "1.0" ? "@path" : "path");
            expect(grammar).toContain("gridTemplateColumns");
        };

        for (const version of ["1.0", "0.9"] as const) {
            for (const profile of ["compact", "full"] as const) {
                const gem = compileSduiSchema({ format: "gemini", version, profile });
                assertGeminiValid(gem);

                const ant = compileSduiSchema({ format: "anthropic", version, profile }) as {
                    name: string;
                    description: string;
                    input_schema: Record<string, unknown>;
                };
                expect(ant.name).toBe("elur_a2ui_publish");
                expect(ant.input_schema.type).toBe("object");
                assertAnthropicValid(ant.input_schema);

                const gbnf = compileSduiSchema({ format: "gbnf", version, profile }) as string;
                assertGbnfValid(gbnf, version);
            }
        }

        // CLI live para los tres formatos
        for (const fmt of ["gemini", "anthropic", "gbnf"] as const) {
            const cli = spawnSync("bun", [ELUR_CLI, "sdui", "schema", "--format", fmt, "--version", "1.0"], {
                cwd: ROOT, encoding: "utf8",
            });
            expect(cli.status, `CLI --format ${fmt} falló`).toBe(0);
            if (fmt === "gemini") assertGeminiValid(JSON.parse(cli.stdout));
            if (fmt === "anthropic") assertAnthropicValid(JSON.parse(cli.stdout).input_schema);
            if (fmt === "gbnf") assertGbnfValid(cli.stdout, "1.0");
        }
    });
});

describe("ADR-0234 — A2UI v1.0 Closure, Feedback Loop Visual/Interactivo y MCP Next-Gen", () => {
    it("cierra Slider.steps, ValidationResult.{code,severity}, @index en lista, allowedParents/Children y allowedRendererFunctions", () => {
        const reg = createCatalogRegistry();
        reg.registerComponent(
            "https://miapp.com/ui/v1",
            {
                name: "MetricCard",
                props: { title: { type: "string" } },
                allowedChildren: ["Text"],
                fallback: { type: "text", text: "fallback-metric" },
            },
            (props, children) => ({
                type: "column",
                children: [{ type: "text", text: String(props.title ?? "") }, ...children],
            }),
        );

        const renderer = createA2uiRenderer({
            catalogRegistry: reg,
            rendererFunctions: {
                getLocale: () => "es-CO",
                readSecret: () => "nope",
            },
            allowedRendererFunctions: ["getLocale"],
        });

        renderer.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "s1",
                catalogId: "https://miapp.com/ui/v1",
                dataModel: { vol: 50, email: "", rows: [{ name: "A" }] },
                components: [
                    { id: "root", component: "Column", children: ["sl", "tf", "mc", "lst"] },
                    { id: "sl", component: "Slider", value: { "@path": "/vol" }, minValue: 0, maxValue: 100, steps: 5 },
                    {
                        id: "tf",
                        component: "TextField",
                        label: "Email",
                        value: { "@path": "/email" },
                        "@checks": [{ valid: false, code: "ERR_EMAIL", severity: "warning", message: "Email requerido" }],
                    },
                    { id: "mc", component: "MetricCard", title: "Ventas", children: ["badChild"] },
                    { id: "badChild", component: "Button", child: "bt" },
                    { id: "bt", component: "Text", text: "X" },
                    { id: "lst", component: "List", children: { componentId: "row", "@path": "/rows" } },
                    { id: "row", component: "Text", text: { "@index": 0 } },
                ],
            },
        });

        const env = renderer.envelope("s1");
        expect(env).not.toBeNull();
        const diags = renderer.envelopeDiagnostics("s1");
        // allowedChildren violation on MetricCard -> Button
        expect(diags.some((d) => d.rule === "sdui.a2ui.hierarchy")).toBe(true);
        // Slider.steps lowered to props.step without deferred warning
        expect(JSON.stringify(env)).toContain('"step":5');
        // ValidationResult.{code, severity} propagated
        expect(JSON.stringify(env)).toContain("[ERR_EMAIL] Email requerido");
        expect(JSON.stringify(env)).toContain("#D97706");
        // @index inside collection template lowered cleanly without sdui.a2ui.index warning
        expect(diags.some((d) => d.rule === "sdui.a2ui.index")).toBe(false);

        // callRendererFunction: allowed succeeds, unauthorized fails closed
        renderer.apply({
            version: "1.0",
            callRendererFunction: { callId: "c-ok", functionCall: { call: "getLocale", args: {} } },
        });
        const denyDiags = renderer.apply({
            version: "1.0",
            callRendererFunction: { callId: "c-deny", functionCall: { call: "readSecret", args: {} } },
        });
        expect(denyDiags.some((d) => d.rule === "sdui.grant.renderer_function")).toBe(true);
        const out = renderer.takeOutbound();
        expect(out[0]).toMatchObject({ rendererFunctionResponse: { callId: "c-ok", value: "es-CO" } });
        expect(out[1]).toMatchObject({ error: { code: "FUNCTION_UNAUTHORIZED", functionCallId: "c-deny" } });
    });

    it("renderWireframeSvg, simulateEnvelope y diffEnvelopes cierran el feedback loop visual e interactivo", () => {
        const svg = renderWireframeSvg([
            { id: "root", type: "column", x: 0, y: 0, w: 390, h: 844, est: false },
            { id: "btn", type: "button", text: "Confirmar", x: 16, y: 20, w: 200, h: 48, est: true },
        ]);
        expect(svg).toContain("<svg");
        expect(svg).toContain("Confirmar");

        const env1: SduiEnvelope = {
            sdui: SDUI_VERSION,
            signals: { count: 0 },
            doc: {
                machines: {
                    flow: { initial: "idle", states: { idle: { on: { go: "done" } }, done: {} } },
                },
                root: {
                    type: "column",
                    id: "root",
                    children: [{
                        type: "button",
                        id: "inc",
                        events: {
                            press: {
                                do: [
                                    { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                    { emit: "counter.bump", args: { delta: 1 } },
                                    { send: { machine: "flow", event: "go" } },
                                ],
                            },
                        },
                        children: [{ type: "text", id: "lbl", text: "Sumar" }],
                    }],
                },
            },
        };
        const sim = simulateEnvelope(env1, [{ kind: "press", nodeId: "inc" }]);
        expect(sim.ok).toBe(true);
        expect(sim.finalSignals.count).toBe(1);
        expect(sim.finalSignals.flow).toBe("done");
        expect(sim.emittedIntents[0]?.name).toBe("counter.bump");
        expect(sim.opsCount).toBeGreaterThan(0);

        const env2: SduiEnvelope = {
            ...env1,
            signals: { count: 0, theme: "dark" },
            doc: {
                root: {
                    type: "column",
                    id: "root",
                    children: [
                        { type: "text", id: "banner", text: "Nuevo" },
                    ],
                },
            },
        };
        const diff = diffEnvelopes(env1, env2);
        expect(diff.addedNodes).toContain("banner");
        expect(diff.removedNodes).toContain("inc");
        expect(diff.addedSignals).toContain("theme");
        expect(diff.removedEmits).toContain("counter.bump");
    });

    it("@elurjs/sdui-server expone MCP Resources, Subscribe, Prompts, sdui_schema, sdui_simulate y RPC /rpc/agent", async () => {
        const gw = createSduiGateway({ appId: "com.elur.mcp" });
        const mcpCall = async (method: string, params: Record<string, unknown> = {}) => {
            const r = await gw.fetch(new Request("http://127.0.0.1/mcp", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
            }));
            expect(r.status).toBe(200);
            return await r.json() as { result?: Record<string, unknown> };
        };

        const init = await mcpCall("initialize");
        expect((init.result?.capabilities as { resources?: { subscribe?: boolean } })?.resources?.subscribe)
            .toBe(true);
        const resList = await mcpCall("resources/list");
        expect((resList.result?.resources as unknown[]).length).toBeGreaterThanOrEqual(3);
        await mcpCall("resources/subscribe", { uri: "elur://actions/recent" });
        const prompts = await mcpCall("prompts/list");
        expect((prompts.result?.prompts as unknown[]).length).toBe(3);

        // RPC bidirectional callAgentFunction + response
        const rpcIn = await gw.fetch(new Request("http://127.0.0.1/rpc/agent", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ callId: "rpc-1", surfaceId: "home", call: "priceQuote", args: { sku: "A1" } }),
        }));
        expect(rpcIn.status).toBe(200);
        const rpcOut = await gw.fetch(new Request("http://127.0.0.1/rpc/response", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ agentFunctionResponse: { callId: "rpc-1", value: { price: 42 } } }),
        }));
        expect(rpcOut.status).toBe(200);
        const readRes = await mcpCall("resources/read", { uri: "elur://actions/recent" });
        const text = ((readRes.result?.contents as Array<{ text: string }>)[0]).text;
        expect(text).toContain("priceQuote");
    });
});

describe("ADR-0235 — Progressive Streaming, Multi-Slot Isolation, Offline Cache & Realtime Client", () => {
    it("createProgressiveFramer emite skeleton + chunks encadenados por prevHash verificados en verifyA2uiFrames", async () => {
        const signer = makeSigner("agent-stream");
        const framer = createProgressiveFramer({
            surfaceId: "copilot",
            aud: "com.elur.ai",
            signer,
        });
        const f1 = await framer.emitSkeleton([
            { id: "root", component: "Column", children: ["sk1"] },
            skeletonComponent({ id: "sk1", height: 80 }),
            { id: "sk1:label", component: "Text", text: "Cargando..." },
        ], { answer: "" });
        const f2 = await framer.emitDataChunk({ "/answer": "Hola mundo" }, { answer: "Hola mundo" });

        const batch = await verifyA2uiFrames([f1, f2], {
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                trustedSigners: { "agent-stream": signer.pubX },
                expectedAud: "com.elur.ai",
                requireHashChain: true,
            },
        });
        expect(batch.lastSeq).toBe(2);
        expect(batch.lastFrameHash).toBe(framer.lastHash());
    });

    it("createSurfaceHost aísla N slots multi-agente: un fallo en slot A nunca afecta a slot B", async () => {
        const signerA = makeSigner("agent-a");
        const signerB = makeSigner("agent-b");

        const slotA = createSurfaceSlot({
            id: "promo",
            verify: verifyEd25519,
            policy: { requireSig: true, trustedSigners: { "agent-a": signerA.pubX }, expectedDocId: "promo" },
        });
        const slotB = createSurfaceSlot({
            id: "main",
            verify: verifyEd25519,
            policy: { requireSig: true, trustedSigners: { "agent-b": signerB.pubX }, expectedDocId: "main" },
        });
        const host = createSurfaceHost([slotA, slotB]);

        const envBBase: SduiEnvelope = {
            sdui: SDUI_VERSION, docId: "main", seq: 1,
            doc: { root: { type: "text", text: "Main OK" } },
        };
        const envB: SduiEnvelope = { ...envBBase, sig: await signerB.sign(sigPayload(envBBase)) };
        expect(await host.dispatchEvent({ kind: "sdui", doc: "main", envelope: envB })).toBe(true);
        expect(slotB.status()).toBe("mounted");

        // Enviar envelope firmado por B al slot A (clave equivocada) → slot A falla, slot B intacto!
        const badForA: SduiEnvelope = {
            sdui: SDUI_VERSION, docId: "promo", seq: 1,
            doc: { root: { type: "text", text: "Hack" } },
            sig: await signerB.sign(sigPayload({ sdui: SDUI_VERSION, docId: "promo", seq: 1, doc: { root: { type: "text", text: "Hack" } } })),
        };
        expect(await host.dispatchEvent({ kind: "sdui", doc: "promo", envelope: badForA })).toBe(false);
        expect(slotA.status()).toBe("error");
        expect(slotB.status()).toBe("mounted");
        host.destroyAll();
    });

    it("createSduiCacheStore respeta notAfter y createActionOutbox drena FIFO al reconectar", async () => {
        const kv = makeMemoryKv();
        const cache = createSduiCacheStore(kv);
        const now = 1796000000000;
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            notAfter: now + 5000,
            doc: { root: { type: "text", text: "Offline" } },
        };
        await cache.saveEnvelope("home", env, "HASH1", now);
        expect((await cache.loadEnvelope("home", now + 1000))?.frameHash).toBe("HASH1");
        // Expirado → null (fail-closed)
        expect(await cache.loadEnvelope("home", now + 10000)).toBeNull();

        const outbox = createActionOutbox(kv);
        const mkAct = (seq: number): SignedClientAction => ({
            version: 1, sessionId: "s", surfaceId: "home", frameHash: "H",
            actionSeq: seq, nonce: `nonce-000000${seq}`, ts: now, kind: "a2ui.action",
        });
        await outbox.enqueue(mkAct(1));
        await outbox.enqueue(mkAct(2));
        await outbox.enqueue(mkAct(3));
        const delivered: number[] = [];
        const r1 = await outbox.flush(async (a) => {
            if (a.actionSeq === 2) return false; // simula corte de red en el 2º
            delivered.push(a.actionSeq);
            return true;
        });
        expect(r1).toEqual({ sent: 1, remaining: 2 });
        const r2 = await outbox.flush(async (a) => {
            delivered.push(a.actionSeq);
            return true;
        });
        expect(r2).toEqual({ sent: 2, remaining: 0 });
        expect(delivered).toEqual([1, 2, 3]);
    });

    it("createRealtimeClient usa módulo nativo SSE con Last-Event-ID y calcula backoff acotado", async () => {
        expect(computeBackoffMs(0, 500, 15000)).toBeGreaterThanOrEqual(500);
        expect(computeBackoffMs(20, 500, 15000)).toBeLessThanOrEqual(15000);

        let listener: ((p: unknown) => void) | null = null;
        const mockEntry = {
            invoke: async (cmd: string) => cmd === "open" ? { streamId: "st-1" } : { ok: true },
            on: (_ev: string, cb: (p: unknown) => void) => {
                listener = cb;
                return () => { listener = null; };
            },
        } as unknown as ModuleHandle;

        const seen: Record<string, unknown>[] = [];
        const client = createRealtimeClient({
            baseUrl: "http://127.0.0.1:8471",
            nativeEntry: mockEntry,
            onEvent: (ev) => { seen.push(ev); },
        });
        expect(client.mode()).toBe("native-sse");
        listener!({ streamId: "st-1", id: "42", data: JSON.stringify({ rev: 42, changed: true }) });
        expect(client.lastEventId()).toBe("42");
        expect(seen[0]?.rev).toBe(42);
        client.close();
        expect(client.mode()).toBe("stopped");
    });
});
