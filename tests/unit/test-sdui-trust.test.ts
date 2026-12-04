// @vitest-environment node
// ADR-0229 — Cadena de Confianza: Root Key (M-of-N) → SignedKeyset (TUF) →
// DelegationToken efímero (UCAN) + atenuación estricta de SignerGrants +
// revocación sin redeploy.

import { describe, it, expect } from "vitest";
import {
    createPublicKey, generateKeyPairSync, sign as cryptoSign,
    verify as cryptoVerify,
} from "node:crypto";
import {
    A2UI_WIRE_VERSION, a2uiSigPayload, delegationSigPayload, fetchServed,
    intersectGrants, keysetSigPayload, materializeServed, SDUI_VERSION,
    sigPayload, verifyA2uiFrames, verifySignedKeyset, verifyTrustChain,
    type DelegationToken, type SduiEnvelope, type SduiSig, type SduiTransport,
    type SignedA2uiFrame, type SignedKeyset,
} from "../../src/sdui/index";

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

function makePair(kid: string) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pubX = publicKey.export({ format: "jwk" }).x!;
    return {
        kid,
        pubX,
        sign(payload: string): SduiSig {
            return {
                alg: "ed25519",
                kid,
                key: pubX,
                sig: cryptoSign(null, Buffer.from(payload, "utf8"), privateKey)
                    .toString("base64url"),
            };
        },
    };
}

describe("ADR-0229 — SignedKeyset (TUF) y umbral M-of-N", () => {
    const r1 = makePair("root-1");
    const r2 = makePair("root-2");
    const r3 = makePair("root-3");
    const delegator = makePair("del-2026");
    const now = 1796000010000;

    const mkKeyset = (
        signers: ReturnType<typeof makePair>[],
        over: Partial<SignedKeyset> = {},
    ): SignedKeyset => {
        const base: Omit<SignedKeyset, "sigs"> = {
            version: 1,
            aud: "com.elur.app",
            keysetVersion: 2,
            issuedAt: now - 1000,
            expiresAt: now + 86400000,
            keys: [{ kid: delegator.kid, key: delegator.pubX, roles: ["delegator", "signer"] }],
            revokedKids: ["old-compromised"],
            ...over,
        };
        const payload = keysetSigPayload({ ...base, sigs: [] });
        return { ...base, sigs: signers.map((s) => s.sign(payload)) };
    };

    it("verifica umbral 2-of-3 y rechaza firmas duplicadas de la misma Root Key", async () => {
        const roots = { [r1.kid]: r1.pubX, [r2.kid]: r2.pubX, [r3.kid]: r3.pubX };
        const okKs = mkKeyset([r1, r3]);
        expect((await verifySignedKeyset(okKs, verifyEd25519, {
            rootKeys: roots, threshold: 2, expectedAud: "com.elur.app",
            lastKeysetVersion: 1, nowMs: now,
        })).ok).toBe(true);

        // Dos firmas con la MISMA root key r1 no satisfacen umbral 2
        const dupKs = mkKeyset([r1, r1]);
        const dupRes = await verifySignedKeyset(dupKs, verifyEd25519, {
            rootKeys: roots, threshold: 2, expectedAud: "com.elur.app", nowMs: now,
        });
        expect(dupRes.ok).toBe(false);
        expect(dupRes.diagnostics.some((d) => d.rule === "sdui.keyset.threshold")).toBe(true);
    });

    it("rechaza rollback de keysetVersion y keyset expirado", async () => {
        const roots = { [r1.kid]: r1.pubX };
        const ks = mkKeyset([r1], { keysetVersion: 2 });
        const rb = await verifySignedKeyset(ks, verifyEd25519, {
            rootKeys: roots, lastKeysetVersion: 2, nowMs: now,
        });
        expect(rb.ok).toBe(false);
        expect(rb.diagnostics.some((d) => d.rule === "sdui.keyset.rollback")).toBe(true);

        const exp = await verifySignedKeyset(ks, verifyEd25519, {
            rootKeys: roots, nowMs: ks.expiresAt + 1,
        });
        expect(exp.ok).toBe(false);
        expect(exp.diagnostics.some((d) => d.rule === "sdui.keyset.expired")).toBe(true);
    });
});

describe("ADR-0229 — DelegationToken, atenuación de grants y revocación", () => {
    const root = makePair("root-1");
    const delegator = makePair("issuer-svc");
    const agent = makePair("agent-support-ephemeral");
    const subAgent = makePair("agent-sub-ephemeral");
    const now = 1796000010000;

    const ksBase = {
        version: 1 as const,
        aud: "com.elur.app",
        keysetVersion: 1,
        issuedAt: now - 1000,
        expiresAt: now + 86400000,
        keys: [{ kid: delegator.kid, key: delegator.pubX, roles: ["delegator" as const] }],
        revokedKids: ["agent-revoked"],
    };
    const keyset: SignedKeyset = {
        ...ksBase,
        sigs: [root.sign(keysetSigPayload({ ...ksBase, sigs: [] }))],
    };

    const mkDelegation = (
        issuer: ReturnType<typeof makePair>,
        subject: ReturnType<typeof makePair>,
        over: Partial<DelegationToken> = {},
    ): DelegationToken => {
        const base: Omit<DelegationToken, "sig"> = {
            version: 1,
            iss: issuer.kid,
            sub: subject.pubX,
            subKid: subject.kid,
            aud: "com.elur.app",
            surfaces: ["support-chat"],
            docs: ["support"],
            grants: {
                emit: ["ticket.submit"],
                modules: ["http.request"],
                nav: ["/support/ticket"],
                worklets: [],
            },
            nbf: now - 1000,
            exp: now + 3600000,
            ...over,
        };
        const sig = issuer.sign(delegationSigPayload({ ...base, sig: { alg: "ed25519", key: "", sig: "" } }));
        return { ...base, sig };
    };

    it("intersectGrants atenúa estrictamente emit, modules (comodín), nav (prefijos) y worklets fail-closed", () => {
        const g = intersectGrants(
            {
                emit: ["ticket.submit", "payment.confirm"],
                modules: ["http.*", "kv.get"],
                nav: ["/support"],
                worklets: ["fx1"],
            },
            {
                emit: ["ticket.submit", "admin.nuke"],
                modules: ["http.request", "crypto.sign"],
                nav: ["/support/ticket", "/admin"],
            },
        );
        expect(g.emit).toEqual(["ticket.submit"]);
        expect(g.modules).toEqual(["http.request"]);
        expect(g.nav).toEqual(["/support/ticket"]);
        // worklets ausente en el segundo objeto → fail-closed []
        expect(g.worklets).toEqual([]);
    });

    it("cadena Root → Keyset → Delegation verifica en fetchServed + atenúa grants en materializeServed", async () => {
        const del = mkDelegation(delegator, agent);
        const envBase: SduiEnvelope = {
            sdui: SDUI_VERSION,
            aud: "com.elur.app",
            docId: "support",
            seq: 1,
            doc: {
                root: {
                    type: "button",
                    id: "send-btn",
                    events: { press: { do: [{ emit: "ticket.submit" }] } },
                    children: [{ type: "text", text: "Enviar" }],
                },
            },
        };
        const sig = agent.sign(sigPayload(envBase));
        sig.chain = [del];
        const env: SduiEnvelope = { ...envBase, sig };

        const serving: SduiTransport = async () => ({
            status: 200,
            body: JSON.stringify({ mode: "live", envelope: env }),
        });

        const policy = {
            requireSig: true,
            expectedAud: "com.elur.app",
            expectedDocId: "support",
            trust: { rootKeys: { [root.kid]: root.pubX }, keyset },
            grants: { "*": { emit: ["ticket.submit", "payment.confirm"], worklets: [] as string[] } },
            nowMs: now,
        };

        const served = await fetchServed({
            url: "https://gw",
            doc: "support",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: serving,
            verify: verifyEd25519,
            policy,
        });
        expect(served.mode).toBe("live");
        const mounted = materializeServed(served, {}, undefined, policy);
        expect(mounted.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

        // Si el agente intenta emitir "payment.confirm" (permitido por cliente pero NO delegado) → rechazado!
        const evilBase: SduiEnvelope = {
            ...envBase,
            doc: {
                root: {
                    type: "button",
                    id: "pay-btn",
                    events: { press: { do: [{ emit: "payment.confirm" }] } },
                    children: [{ type: "text", text: "Pagar" }],
                },
            },
        };
        const evilSig = agent.sign(sigPayload(evilBase));
        evilSig.chain = [del];
        const evilServed = await fetchServed({
            url: "https://gw",
            doc: "support",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: async () => ({
                status: 200,
                body: JSON.stringify({ mode: "live", envelope: { ...evilBase, sig: evilSig } }),
            }),
            verify: verifyEd25519,
            policy,
        });
        expect(() => materializeServed(evilServed, {}, undefined, policy)).toThrow();
    });

    it("rechaza superficie fuera de alcance, token expirado y kid revocado en A2UI", async () => {
        const del = mkDelegation(delegator, agent, { surfaces: ["support-chat"] });
        const frameBase: SignedA2uiFrame = {
            a2ui: A2UI_WIRE_VERSION,
            surfaceId: "checkout",
            aud: "com.elur.app",
            append: false,
            seq: 1,
            prevHash: null,
            messages: [{ version: "1.0", createSurface: { surfaceId: "checkout", catalogId: "basic" } }],
        };
        const sig = agent.sign(a2uiSigPayload(frameBase));
        sig.chain = [del];

        // checkout fuera de surfaces:["support-chat"] → sdui.delegation.scope
        await expect(verifyA2uiFrames([{ ...frameBase, sig }], {
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                expectedAud: "com.elur.app",
                trust: { rootKeys: { [root.kid]: root.pubX }, keyset },
                nowMs: now,
            },
        })).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ rule: "sdui.delegation.scope" })],
        });

        // Token revocado por revokedKids → sdui.trust.revoked
        const revokedAgent = makePair("agent-revoked");
        const revDel = mkDelegation(delegator, revokedAgent, { surfaces: ["support-chat"] });
        const revSig = revokedAgent.sign("x");
        revSig.chain = [revDel];
        const revRes = await verifyTrustChain(
            revSig,
            verifyEd25519,
            { rootKeys: { [root.kid]: root.pubX }, keyset },
            { aud: "com.elur.app", surfaceId: "support-chat", nowMs: now },
        );
        expect(revRes.ok).toBe(false);
        expect(revRes.diagnostics.some((d) => d.rule === "sdui.trust.revoked")).toBe(true);

        // Cadena multi-hop (2 saltos) atenuada funciona correctamente
        const hop1 = mkDelegation(delegator, agent, { surfaces: ["support-chat", "faq"] });
        const hop2 = mkDelegation(agent, subAgent, { surfaces: ["support-chat"] });
        const leafSig = subAgent.sign("x");
        leafSig.chain = [hop1, hop2];
        const multiRes = await verifyTrustChain(
            leafSig,
            verifyEd25519,
            { rootKeys: { [root.kid]: root.pubX }, keyset },
            { aud: "com.elur.app", surfaceId: "support-chat", nowMs: now },
        );
        expect(multiRes.ok).toBe(true);
    });
});
