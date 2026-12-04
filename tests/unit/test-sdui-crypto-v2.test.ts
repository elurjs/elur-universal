// @vitest-environment node
// ADR-0227 — Criptografía SDUI/A2UI v2: RFC 8785 (JCS), SHA-256 DOM-free,
// CBOR/COSE_Sign1, Domain Separation, Context Binding, Hash-Chained Frames
// y corpus normativo cross-language (`tests/corpus/crypto-v2.json`).

import { describe, it, expect } from "vitest";
import {
    createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign,
    verify as cryptoVerify,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
    A2UI_WIRE_VERSION, a2uiFrameHash, a2uiSigPayload, a2uiSnapshotHash,
    base64UrlDecode, base64UrlEncode, cborDecode, cborEncode,
    coseSign1ToBeSigned, createMemoryEpochSeqStore, decodeCoseSign1,
    encodeCoseSign1, fetchServed, jcsStringify, SDUI_VERSION,
    sha256Base64Url, sha256Hex, SIG_DOMAINS, sigPayload, utf8Decode,
    utf8Encode, validateEnvelope, verifyA2uiFrames, verifyEnvelopeSignature,
    verifySignedAction, verifySignedEpochReset, verifySignedKeyset,
    verifyTrustChain,
    type SduiEnvelope, type SduiSig, type SduiTransport,
    type SignedA2uiFrame,
} from "../../src/sdui/index";

const __dirname = dirname(fileURLToPath(import.meta.url));
const corpusPath = join(__dirname, "../corpus/crypto-v2.json");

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

function makePair(kid = "app") {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pubX = publicKey.export({ format: "jwk" }).x!;
    return {
        kid,
        pubX,
        priv: privateKey,
        sign(payload: string): SduiSig {
            return {
                alg: "ed25519",
                kid,
                key: pubX,
                sig: cryptoSign(null, Buffer.from(payload, "utf8"), privateKey)
                    .toString("base64url"),
            };
        },
        signBytes(bytes: Uint8Array): string {
            return cryptoSign(null, Buffer.from(bytes), privateKey)
                .toString("base64url");
        },
    };
}

describe("ADR-0227 — RFC 8785 JCS, SHA-256 y UTF-8/base64url DOM-free", () => {
    it("JCS normaliza -0, ordena por UTF-16 code units, omite undefined y escapa en minúscula", () => {
        expect(jcsStringify({ b: 1, a: undefined, z: -0 })).toBe('{"b":1,"z":0}');
        expect(jcsStringify([1, undefined, -0, true, null])).toBe("[1,null,0,true,null]");
        expect(jcsStringify({ c: "\u0000\u0008\u000c\u001f\"\\/" }))
            .toBe('{"c":"\\u0000\\b\\f\\u001f\\"\\\\/"}');
        // RFC 8785 §3.2.3: U+1F600 (surrogate 0xD83D) ordena ANTES que U+FB33
        expect(jcsStringify({ "\ufb33": 1, "\ud83d\ude00": 2, "\u20ac": 3 }))
            .toBe('{"€":3,"😀":2,"דּ":1}');
    });

    it("JCS rechaza NaN, Infinity, surrogates huérfanos y ciclos", () => {
        expect(() => jcsStringify(NaN)).toThrow(TypeError);
        expect(() => jcsStringify(Infinity)).toThrow(TypeError);
        expect(() => jcsStringify({ a: -Infinity })).toThrow(TypeError);
        expect(() => jcsStringify("\ud800")).toThrow(TypeError);
        expect(() => jcsStringify("\udc00")).toThrow(TypeError);
        const cyc: Record<string, unknown> = {};
        cyc.self = cyc;
        expect(() => jcsStringify(cyc)).toThrow(TypeError);
    });

    it("SHA-256 DOM-free coincide byte a byte con node:crypto (incluyendo UTF-8 astral y NUL)", () => {
        const samples = [
            "",
            "abc",
            "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
            "elur.sdui.envelope.v2\0{\"a\":1,\"emoji\":\"🚀\"}",
            "x".repeat(1000),
        ];
        for (const s of samples) {
            const nodeHex = createHash("sha256").update(s, "utf8").digest("hex");
            const nodeB64 = createHash("sha256").update(s, "utf8").digest("base64url");
            expect(sha256Hex(s)).toBe(nodeHex);
            expect(sha256Base64Url(s)).toBe(nodeB64);
        }
        const raw = utf8Encode("Hola 🌍 \0 mundo");
        expect(utf8Decode(raw)).toBe("Hola 🌍 \0 mundo");
        expect(Array.from(base64UrlDecode(base64UrlEncode(raw)))).toEqual(Array.from(raw));
    });
});

describe("ADR-0227 — CBOR determinista (RFC 8949) y COSE_Sign1 (RFC 9052)", () => {
    it("round-trip CBOR determinista independiente del orden de claves", () => {
        const a = cborEncode({ z: 1, a: [true, false, null, -42, 3.5, "café"] });
        const b = cborEncode({ a: [true, false, null, -42, 3.5, "café"], z: 1 });
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
        expect(cborDecode(a)).toEqual({
            a: [true, false, null, -42, 3.5, "café"],
            z: 1,
        });
    });

    it("COSE_Sign1 Tag 18 firma y verifica Ed25519 con external_aad de dominio", () => {
        const kp = makePair("cose-1");
        const payload = cborEncode({ sdui: 2, aud: "com.elur.app", docId: "home" });
        const { toBeSigned } = coseSign1ToBeSigned(
            payload, SIG_DOMAINS.sduiEnvelopeV2, kp.kid);
        const sig: SduiSig = {
            alg: "ed25519",
            kid: kp.kid,
            key: kp.pubX,
            sig: kp.signBytes(toBeSigned),
        };
        const wire = encodeCoseSign1(payload, sig);
        const dec = decodeCoseSign1(wire);
        expect(dec.kid).toBe("cose-1");
        expect(dec.key).toBe(kp.pubX);
        expect(cborDecode(dec.payload)).toEqual({
            sdui: 2, aud: "com.elur.app", docId: "home",
        });
        const verifyBuf = coseSign1ToBeSigned(
            dec.payload, SIG_DOMAINS.sduiEnvelopeV2, dec.kid).toBeSigned;
        const ok = cryptoVerify(
            null,
            Buffer.from(verifyBuf),
            createPublicKey({
                key: { kty: "OKP", crv: "Ed25519", x: dec.sig.key },
                format: "jwk",
            }),
            Buffer.from(dec.signature),
        );
        expect(ok).toBe(true);
    });
});

describe("ADR-0227 — Domain Separation, Context Binding y Hash-Chained Frames", () => {
    const kp = makePair("srv-2026");

    const serving = (envelope: unknown): SduiTransport => async () => ({
        status: 200,
        body: JSON.stringify({ mode: "live", envelope }),
    });

    it("v2 aplica domain separation y verifica context binding (aud, docId, tenant, sessionId, notBefore)", async () => {
        const now = 1796000010000;
        const base: SduiEnvelope = {
            sdui: SDUI_VERSION,
            aud: "com.elur.bank",
            docId: "home",
            tenant: "t1",
            sessionId: "s1",
            seq: 1,
            notBefore: now - 1000,
            notAfter: now + 60000,
            doc: { root: { type: "text", text: "Saldo" } },
        };
        const env: SduiEnvelope = { ...base, sig: kp.sign(sigPayload(base)) };
        expect(sigPayload(env).startsWith(SIG_DOMAINS.sduiEnvelopeV2)).toBe(true);
        expect((await verifyEnvelopeSignature(env, verifyEd25519, { "srv-2026": kp.pubX })).ok)
            .toBe(true);

        const res = await fetchServed({
            url: "https://gw",
            doc: "home",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: serving(env),
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                trustedSigners: { "srv-2026": kp.pubX },
                minSduiVersion: 2,
                expectedAud: "com.elur.bank",
                expectedDocId: "home",
                expectedTenant: "t1",
                expectedSessionId: "s1",
                nowMs: now,
            },
        });
        expect(res.mode).toBe("live");
        if (res.mode === "live") expect(res.envelopeHash).toHaveLength(43);

        // Cross-document confusion: servir docId="home" cuando se pidió "banner" → sdui.ctx.doc
        await expect(fetchServed({
            url: "https://gw",
            doc: "banner",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: serving(env),
            verify: verifyEd25519,
            policy: { requireSig: true, trustedSigners: { "srv-2026": kp.pubX }, nowMs: now },
        })).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ rule: "sdui.ctx.doc" })],
        });

        // Cross-app replay: expectedAud distinto → sdui.ctx.aud
        await expect(fetchServed({
            url: "https://gw",
            doc: "home",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: serving(env),
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                trustedSigners: { "srv-2026": kp.pubX },
                expectedAud: "com.otra.app",
                nowMs: now,
            },
        })).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ rule: "sdui.ctx.aud" })],
        });

        // notBefore futuro → sdui.env.not_yet_valid
        const vFuture = validateEnvelope(env, { nowMs: now - 5000 });
        expect(vFuture.ok).toBe(false);
        expect(vFuture.diagnostics.some((d) => d.rule === "sdui.env.not_yet_valid")).toBe(true);

        // Downgrade a v1 bloqueado por minSduiVersion: 2
        const v1Base: SduiEnvelope = { sdui: 1, seq: 1, doc: { root: { type: "column" } } };
        const v1Signed: SduiEnvelope = { ...v1Base, sig: kp.sign(sigPayload(v1Base)) };
        await expect(fetchServed({
            url: "https://gw",
            doc: "home",
            profile: { platform: "web", ir: 10, sdui: 2 },
            transport: serving(v1Signed),
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                trustedSigners: { "srv-2026": kp.pubX },
                minSduiVersion: 2,
            },
        })).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ rule: "sdui.version.downgrade" })],
        });
    });

    it("A2UI v2 Hash-Chained Frames: detecta omisión de parche intermedio (drop/splice) con sdui.a2ui.chain_broken", async () => {
        const store = createMemoryEpochSeqStore();
        const mkFrame = (
            seq: number,
            append: boolean,
            prevHash: string | null,
            val: string,
        ): SignedA2uiFrame => {
            const base: SignedA2uiFrame = {
                a2ui: A2UI_WIRE_VERSION,
                surfaceId: "checkout",
                aud: "com.elur.shop",
                append,
                seq,
                prevHash,
                snapshotHash: a2uiSnapshotHash({ total: val }),
                messages: [{
                    version: "1.0",
                    updateDataModel: { surfaceId: "checkout", path: "/total", value: val },
                }],
            };
            return { ...base, sig: kp.sign(a2uiSigPayload(base)) };
        };

        const f1 = mkFrame(1, false, null, "$10");
        const h1 = a2uiFrameHash(f1);
        const f2 = mkFrame(2, true, h1, "$15");
        const h2 = a2uiFrameHash(f2);
        const f3 = mkFrame(3, true, h2, "$20");

        const policy = {
            requireSig: true,
            trustedSigners: { "srv-2026": kp.pubX },
            seqs: store,
            expectedAud: "com.elur.shop",
            minA2uiWireVersion: 2 as const,
            requireHashChain: true,
        };

        // Aplicar f1 + f2 en cadena válida
        const r1 = await verifyA2uiFrames([f1, f2], { verify: verifyEd25519, policy });
        expect(r1.lastFrameHash).toBe(h2);
        expect(r1.lastSeq).toBe(2);

        // Aplicar f3 continuando desde el lastFrameHash persistido en EpochSeqStore
        const r2 = await verifyA2uiFrames([f3], { verify: verifyEd25519, policy });
        expect(r2.lastSeq).toBe(3);

        // Ataque de omisión: entregar [f1, f3] saltándose f2 → sdui.a2ui.chain_broken
        const freshStore = createMemoryEpochSeqStore();
        await expect(verifyA2uiFrames([f1, f3], {
            verify: verifyEd25519,
            policy: { ...policy, seqs: freshStore },
        })).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ rule: "sdui.a2ui.chain_broken" })],
        });
    });
});

describe("ADR-0227/0228/0229 — Corpus cross-language tests/corpus/crypto-v2.json", () => {
    it("todos los vectores normativos del corpus verifican extremo a extremo", async () => {
        const corpus = JSON.parse(readFileSync(corpusPath, "utf8"));
        for (const v of corpus.jcs) {
            expect(jcsStringify(v.input)).toBe(v.expected);
        }
        for (const v of corpus.sha256) {
            expect(sha256Hex(v.input)).toBe(v.hex);
            expect(sha256Base64Url(v.input)).toBe(v.b64url);
        }
        expect(sigPayload(corpus.sduiEnvelopeV2.envelope))
            .toBe(corpus.sduiEnvelopeV2.canonicalPayload);
        const envV = await verifyEnvelopeSignature(
            corpus.sduiEnvelopeV2.envelope,
            verifyEd25519,
            { [corpus.keys.root.kid]: corpus.keys.root.pubX },
        );
        expect(envV.ok).toBe(true);

        const a2uiRes = await verifyA2uiFrames(corpus.a2uiHashChainV2.frames, {
            verify: verifyEd25519,
            policy: {
                requireSig: true,
                trustedSigners: { [corpus.keys.root.kid]: corpus.keys.root.pubX },
                expectedAud: "com.elur.demo",
                requireHashChain: true,
                nowMs: 1796000010000,
            },
        });
        expect(a2uiRes.lastFrameHash).toBe(corpus.a2uiHashChainV2.frameHashes[1]);

        const ksV = await verifySignedKeyset(corpus.signedKeyset, verifyEd25519, {
            rootKeys: { [corpus.keys.root.kid]: corpus.keys.root.pubX },
            expectedAud: "com.elur.demo",
            nowMs: 1796000010000,
        });
        expect(ksV.ok).toBe(true);

        const trustV = await verifyTrustChain(
            {
                alg: "ed25519",
                kid: corpus.keys.agent.kid,
                key: corpus.keys.agent.pubX,
                sig: "unused-in-chain-check",
                chain: [corpus.delegationToken],
            },
            verifyEd25519,
            {
                rootKeys: { [corpus.keys.root.kid]: corpus.keys.root.pubX },
                keyset: corpus.signedKeyset,
            },
            { aud: "com.elur.demo", surfaceId: "copilot", nowMs: 1796000010000 },
        );
        expect(trustV.ok).toBe(true);

        const epV = await verifySignedEpochReset(corpus.signedEpochReset, verifyEd25519, {
            rootKeys: { [corpus.keys.root.kid]: corpus.keys.root.pubX },
            expectedAud: "com.elur.demo",
            nowMs: 1796000010000,
        });
        expect(epV.ok).toBe(true);

        const actV = await verifySignedAction(corpus.signedClientAction, verifyEd25519, {
            expectedSessionId: "sess-1",
            sessionPubKey: corpus.keys.device.pubX,
            knownFrameHashes: [corpus.a2uiHashChainV2.frameHashes[1]],
            nowMs: 1796000010000,
        });
        expect(actV.ok).toBe(true);

        const coseBytes = Buffer.from(corpus.coseSign1.cborHex, "hex");
        const dec = decodeCoseSign1(new Uint8Array(coseBytes));
        expect(dec.kid).toBe(corpus.keys.root.kid);
        expect(dec.key).toBe(corpus.keys.root.pubX);
    });
});
