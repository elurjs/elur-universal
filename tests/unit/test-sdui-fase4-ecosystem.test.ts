// tests/unit/test-sdui-fase4-ecosystem.test.ts — verificación end-to-end de
// Fase 4: S7 (HPKE + PQC híbrido + Merkle Transparency Log), A8 (eject/promote
// bidireccional + equivalencia IR + CLI), E1 (AG-UI + A2A Agent Card) y
// E2 (W3C Trace Context + OpenTelemetry metrics). ADR-0236..0238.

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    A2UI_BASIC_CATALOG_V1, SDUI_VERSION, auditCheckpointSigPayload,
    buildA2aAgentCard, checkEjectPromoteEquivalence, checkSigShape,
    createA2uiRenderer, createAguiAdapter, createChildTraceparent,
    createSduiTelemetry, createTransparencyLog, ejectA2uiToTs,
    ejectEnvelopeToTs, formatTraceparent, hpkeAadForEnvelope,
    openSensitivePayload, parseTraceparent, promoteUiSourceToEnvelope,
    sealSensitivePayload, verifyA2aAgentCardSupport, verifyHybridSignature,
    verifyMerkleProof, type SduiEnvelope, type SduiSig,
} from "../../src/sdui/index";
import {
    createNodeHpkeProvider, createSduiGateway, createWebCryptoSigner,
    createWebCryptoVerifier, generateX25519KeyPair,
} from "../../packages/sdui-server/src/index";

describe("Fase 4 — S7: HPKE (RFC 9180), PQC híbrido y Merkle Transparency Log", () => {
    it("HPKE real X25519 + HKDF-SHA256 + AES-256-GCM cifra, verifica AAD y rechaza manipulación", async () => {
        const provider = createNodeHpkeProvider();
        const recipient = generateX25519KeyPair();
        const aad = hpkeAadForEnvelope({
            aud: "com.elur.bank",
            docId: "balance",
            tenant: "tenant-42",
            seq: 7,
        });
        const secretData = { account: "ES91-2100", balance: 12500.5, currency: "EUR" };

        const sealed = await sealSensitivePayload(
            secretData, recipient.publicKey, aad, provider, "dev-x25519-1",
        );
        expect(sealed.v).toBe(1);
        expect(sealed.suite).toBe(provider.suite);
        expect(sealed.ct).not.toContain("ES91-2100");

        const opened = await openSensitivePayload<typeof secretData>(
            sealed, recipient.privateKeyPem, aad, provider,
        );
        expect(opened.ok).toBe(true);
        if (opened.ok) {
            expect(opened.payload).toEqual(secretData);
        }

        // AAD de otro contexto debe fallar fail-closed
        const wrongAad = hpkeAadForEnvelope({
            aud: "com.elur.other",
            docId: "balance",
            tenant: "tenant-42",
            seq: 7,
        });
        const badAad = await openSensitivePayload(sealed, recipient.privateKeyPem, wrongAad, provider);
        expect(badAad.ok).toBe(false);

        // Ciphertext alterado debe fallar por tag GCM
        const tampered = { ...sealed, ct: sealed.ct.slice(0, -4) + "AAAA" };
        const badCt = await openSensitivePayload(tampered, recipient.privateKeyPem, aad, provider);
        expect(badCt.ok).toBe(false);
    });

    it("Agilidad PQC híbrida ed25519+ml-dsa-65 exige ambas componentes válidas (fail-closed)", async () => {
        const signer = await createWebCryptoSigner("root-hybrid");
        const verifyEd = createWebCryptoVerifier();
        const payload = "elur.keyset.v1\0{\"keysetVersion\":1}";
        const classicSig = await signer.sign(payload);

        const hybridSig: SduiSig = {
            ...classicSig,
            alg: "ed25519+ml-dsa-65",
            pqcKey: "mldsa65-pub-test",
            pqcSig: "mldsa65-sig-valid",
        };

        const envStub = {
            sdui: SDUI_VERSION,
            seq: 1,
            doc: { root: { type: "text", text: "ok" } },
            sig: hybridSig,
        } as SduiEnvelope;
        expect(checkSigShape(envStub, true)).toHaveLength(0);

        // Sin pqcSig -> error de forma fail-closed
        const missingPqcEnv = {
            ...envStub,
            sig: { ...classicSig, alg: "ed25519+ml-dsa-65" },
        } as SduiEnvelope;
        expect(checkSigShape(missingPqcEnv, true).some((d) => d.rule === "sdui.sig.shape")).toBe(true);

        // Ambas válidas -> ok
        const pqcOk = (_p: string, s: string, k: string) =>
            s === "mldsa65-sig-valid" && k === "mldsa65-pub-test";
        const okRes = await verifyHybridSignature(payload, hybridSig, verifyEd, pqcOk, { requireHybrid: true });
        expect(okRes.ok).toBe(true);

        // PQC inválida aunque Ed25519 sea válida -> rechazo
        const badPqc = await verifyHybridSignature(
            payload,
            { ...hybridSig, pqcSig: "forged" },
            verifyEd,
            pqcOk,
        );
        expect(badPqc.ok).toBe(false);
        expect(badPqc.diagnostics[0].rule).toBe("sdui.sig.pqc_invalid");

        // Política requireHybrid rechaza ed25519 solo
        const onlyClassic = await verifyHybridSignature(payload, classicSig, verifyEd, pqcOk, { requireHybrid: true });
        expect(onlyClassic.ok).toBe(false);
        expect(onlyClassic.diagnostics[0].rule).toBe("sdui.sig.pqc_required");
    });

    it("Merkle Transparency Log genera pruebas de inclusión verificables y checkpoint firmado", async () => {
        const log = createTransparencyLog();
        const signer = await createWebCryptoSigner("audit-root");
        const verifyEd = createWebCryptoVerifier();

        for (let i = 0; i < 7; i++) {
            log.append({
                ts: 1796000000000 + i * 1000,
                kind: i % 2 === 0 ? "a2ui" : "action",
                kid: "agent-1",
                payloadHash: `hash-${i}`,
                surfaceId: "checkout",
                modelId: "gemini-2.5-pro",
            });
        }
        expect(log.size()).toBe(7);

        // Verificar prueba de inclusión para TODOS los índices (0..6)
        for (let i = 0; i < 7; i++) {
            const proof = log.inclusionProof(i);
            expect(proof).not.toBeNull();
            expect(verifyMerkleProof(proof!)).toBe(true);
            // Alterar leafHash invalida la prueba
            expect(verifyMerkleProof({ ...proof!, leafHash: "0".repeat(64) })).toBe(false);
        }

        const cp = await log.signCheckpoint(signer, 1796009999000);
        expect(cp.size).toBe(7);
        expect(cp.root).toBe(log.root());
        const cpOk = await verifyEd(auditCheckpointSigPayload(cp), cp.sig);
        expect(cpOk).toBe(true);
    });
});

describe("Fase 4 — A8: Puente bidireccional eject / promote y equivalencia IR", () => {
    const sampleEnv: SduiEnvelope = {
        sdui: SDUI_VERSION,
        seq: 3,
        docId: "home",
        aud: "com.elur.demo",
        signals: { titulo: "Hola Elur", count: 0 },
        doc: {
            root: {
                type: "column",
                id: "root",
                style: { padding: 16, gap: 12 },
                children: [
                    { type: "text", id: "heading", text: { expr: { ref: "titulo" } } },
                    {
                        type: "button",
                        id: "cta",
                        text: "Confirmar",
                        events: {
                            press: {
                                do: [
                                    { emit: "checkout.confirm", args: { step: 1 } },
                                    { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                ],
                            },
                        },
                    },
                ],
            },
        },
    };

    it("round-trip envelope → ejectEnvelopeToTs → promoteUiSourceToEnvelope preserva equivalencia IR", () => {
        const eq = checkEjectPromoteEquivalence(sampleEnv);
        expect(eq.equivalent).toBe(true);
        expect(eq.code).toContain("import { signal, ui } from \"@elurjs/universal\";");
        expect(eq.code).toContain("checkout.confirm");

        const promoted = promoteUiSourceToEnvelope(eq.code, { docId: "home", aud: "com.elur.demo" });
        expect(promoted.ok).toBe(true);
        expect(promoted.envelope?.signals).toEqual({ titulo: "Hola Elur", count: 0 });
    });

    it("ejectA2uiToTs congela una superficie A2UI v1.0 a código TypeScript", () => {
        const res = ejectA2uiToTs([
            { version: "1.0", createSurface: { surfaceId: "tarjeta", catalogId: A2UI_BASIC_CATALOG_V1 } },
            {
                version: "1.0",
                updateComponents: {
                    surfaceId: "tarjeta",
                    components: [
                        { id: "root", component: "Column", children: ["t1"] },
                        { id: "t1", component: "Text", text: "Resumen mensual" },
                    ],
                },
            },
        ], { componentName: "ResumenScreen" });
        expect(res.ok).toBe(true);
        expect(res.code).toContain("export function ResumenScreen");
        expect(res.code).toContain("Resumen mensual");
    });

    it("promoteUiSourceToEnvelope falla cerrado ante código imperativo (window/while/eval)", () => {
        const bad = `
            const x = signal(1);
            while (x.value < 5) { window.alert("no"); }
            const view = ui\`<text>x</text>\`;
        `;
        const res = promoteUiSourceToEnvelope(bad);
        expect(res.ok).toBe(false);
        expect(res.diagnostics.some((d) => d.rule === "sdui.promote.unsupported_imperative")).toBe(true);
    });

    it("CLI `elur sdui eject` y `elur sdui promote` operan sobre disco sin errores", () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-f4-cli-"));
        try {
            const envPath = join(dir, "home.envelope.json");
            const tsPath = join(dir, "HomeScreen.ts");
            const outEnvPath = join(dir, "promoted.envelope.json");
            writeFileSync(envPath, JSON.stringify(sampleEnv));

            const sduiCli = resolve(process.cwd(), "cli/sdui.mjs");
            execFileSync("bun", [sduiCli, "eject", envPath, "--out", tsPath, "--name", "HomeScreen"], {
                encoding: "utf8",
            });
            const generatedTs = readFileSync(tsPath, "utf8");
            expect(generatedTs).toContain("export function HomeScreen");

            execFileSync("bun", [sduiCli, "promote", tsPath, "--out", outEnvPath, "--doc-id", "home"], {
                encoding: "utf8",
            });
            const promoted = JSON.parse(readFileSync(outEnvPath, "utf8")) as SduiEnvelope;
            expect(promoted.sdui).toBe(SDUI_VERSION);
            expect(promoted.docId).toBe("home");
            expect(promoted.doc.root?.type).toBe("column");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("Fase 4 — E1 & E2: AG-UI, A2A Agent Card y OpenTelemetry / W3C Trace Context", () => {
    it("createAguiAdapter traduce eventos AG-UI a A2UI v1.0 válidos y montables", () => {
        const adapter = createAguiAdapter({ surfaceId: "copilot", title: "Asistente" });
        const renderer = createA2uiRenderer();

        const msgs = [
            ...adapter.handleEvent({ type: "RUN_STARTED", runId: "r1" }),
            ...adapter.handleEvent({ type: "TEXT_MESSAGE_START", messageId: "m1" }),
            ...adapter.handleEvent({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Hola " }),
            ...adapter.handleEvent({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "mundo" }),
            ...adapter.handleEvent({ type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "buscar_saldo" }),
            ...adapter.handleEvent({ type: "STATE_DELTA", delta: [{ op: "replace", path: "/total", value: 99 }] }),
            ...adapter.handleEvent({ type: "RUN_FINISHED", runId: "r1" }),
        ];

        for (const m of msgs) {
            const diags = renderer.apply(m);
            expect(diags.filter((d) => d.severity === "error")).toHaveLength(0);
        }
        const built = renderer.envelope("copilot");
        expect(built).not.toBeNull();
        expect(adapter.state().messages.m1).toBe("Hola mundo");
        expect(adapter.state().status).toBe("done");
    });

    it("buildA2aAgentCard + gateway TS sirven /.well-known/agent.json, /interop/ag-ui y /metrics con traceparent", async () => {
        const signer = await createWebCryptoSigner("gw-f4");
        const gw = createSduiGateway({
            appId: "com.elur.f4",
            signer,
            publicKey: signer.publicKey(),
            authToken: "secret-f4",
            enableTelemetry: true,
        });

        const cardRes = await gw.fetch(new Request("http://127.0.0.1:8471/.well-known/agent.json"));
        expect(cardRes.status).toBe(200);
        const card = await cardRes.json();
        const sup = verifyA2aAgentCardSupport(card);
        expect(sup.supported).toBe(true);
        expect(sup.extensions).toContain("a2ui/1.0");
        expect(sup.extensions).toContain("elur-sdui/2.0");

        const incomingTp = formatTraceparent("4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7", true);
        const aguiRes = await gw.fetch(new Request("http://127.0.0.1:8471/interop/ag-ui", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: "Bearer secret-f4",
                traceparent: incomingTp,
            },
            body: JSON.stringify({
                surfaceId: "copilot",
                events: [
                    { type: "RUN_STARTED" },
                    { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Pedido listo" },
                    { type: "RUN_FINISHED" },
                ],
            }),
        }));
        expect(aguiRes.status).toBe(200);
        const outTp = aguiRes.headers.get("traceparent");
        const parsedOut = parseTraceparent(outTp);
        expect(parsedOut?.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");

        const body = await aguiRes.json() as { ok: boolean; published: { rev: number; frameHash: string } };
        expect(body.ok).toBe(true);
        expect(body.published.rev).toBeGreaterThan(0);

        const metricsRes = await gw.fetch(new Request("http://127.0.0.1:8471/metrics"));
        expect(metricsRes.status).toBe(200);
        const metricsBody = await metricsRes.json() as {
            enabled: boolean;
            metrics: { publishCount: number };
            auditLog: { size: number; root: string };
        };
        expect(metricsBody.enabled).toBe(true);
        expect(metricsBody.metrics.publishCount).toBe(1);
        expect(metricsBody.auditLog.size).toBe(1);
        expect(gw.telemetry.exportSpans().length).toBeGreaterThanOrEqual(1);
    });

    it("createSduiTelemetry es opt-in (enabled: false no retiene spans) y propaga traceparent", () => {
        const disabled = createSduiTelemetry();
        expect(disabled.enabled).toBe(false);
        const sp0 = disabled.startSpan("noop");
        sp0.end("ok");
        expect(disabled.exportSpans()).toHaveLength(0);

        const parent = "00-11111111111111111111111111111111-2222222222222222-01";
        const child = createChildTraceparent(parent);
        expect(child.traceId).toBe("11111111111111111111111111111111");
        expect(child.parentSpanId).toBe("2222222222222222");
        expect(parseTraceparent(child.traceparent)?.traceId).toBe(child.traceId);

        const card = buildA2aAgentCard({ name: "demo", url: "https://agent.example.com/" });
        expect(card.ui.mcpEndpoint).toBe("https://agent.example.com/mcp");
    });
});
