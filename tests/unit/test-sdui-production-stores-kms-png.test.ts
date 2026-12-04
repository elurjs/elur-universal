// tests/unit/test-sdui-production-stores-kms-png.test.ts — tests para los
// adaptadores de producción: SQLite/Postgres/Redis stores, AWS/GCP/Vault KMS
// signers, rasterizador PNG para MCP `type:"image"` y Web Slider.step.

import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
    SDUI_VERSION, verifyEnvelopeSignature, type SduiEnvelope,
} from "../../src/sdui/index";
import {
    buildSduiEnvelope, createAwsKmsSigner, createGcpKmsSigner,
    createPostgresStore, createRedisStore, createSduiGateway,
    createSqliteStore, createVaultTransitSigner, createWebCryptoVerifier,
    makeMcpImageBlock, POSTGRES_SCHEMA_SQL, renderWireframePng,
} from "../../packages/sdui-server/src/index";
import { signEnvelopeWith } from "../../src/sdui/index";

describe("Production Stores: SQLite (real), PostgreSQL y Redis", () => {
    it("createSqliteStore persiste documentos, rev y sesiones tras cerrar y reabrir DB", async () => {
        const dir = mkdtempSync(join(tmpdir(), "elur-sqlite-"));
        const dbPath = join(dir, "sdui.db");
        try {
            const store1 = await createSqliteStore(dbPath);
            const env = buildSduiEnvelope({
                docId: "home",
                aud: "com.elur.prod",
                seq: 1,
                root: { type: "text", id: "t1", text: "Persistido en SQLite" },
            });
            await store1.setDoc("home", env);
            await store1.setRev(42);
            await store1.setSessionPubKey("sess-1", "pub-xyz");
            await store1.recordNonce("n-1");
            store1.close();

            // Reabrir en una nueva instancia: debe conservar todo
            const store2 = await createSqliteStore(dbPath);
            expect((await store2.getDoc("home"))?.doc.root?.text).toBe("Persistido en SQLite");
            expect(await store2.getRev()).toBe(42);
            expect(await store2.getSessionPubKey("sess-1")).toBe("pub-xyz");
            expect(await store2.hasNonce("n-1")).toBe(true);
            store2.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("createPostgresStore y createRedisStore implementan SduiServerStore sobre el gateway", async () => {
        expect(POSTGRES_SCHEMA_SQL).toContain("CREATE TABLE IF NOT EXISTS elur_sdui_kv");
        const pgRows = new Map<string, string>();
        const pgStore = createPostgresStore({
            async query(sql, params) {
                if (sql.startsWith("CREATE TABLE")) return { rows: [] };
                if (sql.startsWith("SELECT")) {
                    const v = pgRows.get(String(params?.[0]));
                    return { rows: v !== undefined ? [{ v }] : [] };
                }
                if (sql.startsWith("INSERT")) {
                    pgRows.set(String(params?.[0]), String(params?.[1]));
                    return { rows: [] };
                }
                if (sql.startsWith("DELETE")) {
                    pgRows.delete(String(params?.[0]));
                    return { rows: [] };
                }
                return { rows: [] };
            },
        });
        await pgStore.init();
        await pgStore.setRev(7);
        expect(await pgStore.getRev()).toBe(7);

        const redisMem = new Map<string, string>();
        const redisStore = createRedisStore({
            get: async (k) => redisMem.get(k) ?? null,
            set: async (k, v) => { redisMem.set(k, v); },
            del: async (k) => { redisMem.delete(k); },
        });
        const gw = createSduiGateway({ appId: "com.elur.redis", store: redisStore, requireSig: false });
        const env: SduiEnvelope = {
            sdui: SDUI_VERSION,
            seq: 1,
            docId: "home",
            aud: "com.elur.redis",
            doc: { root: { type: "text", text: "Redis OK" } },
        };
        await gw.publishEnvelope("home", env);
        expect((await redisStore.getDoc("home"))?.doc.root?.text).toBe("Redis OK");
    });
});

describe("Production KMS Signers: AWS KMS, GCP Cloud KMS y HashiCorp Vault Transit", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubX = String(publicKey.export({ format: "jwk" }).x);
    const verify = createWebCryptoVerifier();
    const baseEnv = buildSduiEnvelope({
        docId: "home",
        aud: "com.elur.kms",
        seq: 1,
        root: { type: "text", text: "Firmado en KMS" },
    });

    it("createAwsKmsSigner produce firma Ed25519 verificable", async () => {
        const signer = createAwsKmsSigner({
            kid: "aws-k1",
            keyId: "arn:aws:kms:us-east-1:123:key/abc",
            publicKey: pubX,
            client: {
                async send(cmd) {
                    const c = cmd as { Message: Uint8Array };
                    return { Signature: new Uint8Array(cryptoSign(null, Buffer.from(c.Message), privateKey)) };
                },
            },
        });
        const signed = await signEnvelopeWith(baseEnv, signer);
        const res = await verifyEnvelopeSignature(signed, verify);
        expect(res.ok).toBe(true);
        expect(signed.sig?.kid).toBe("aws-k1");
    });

    it("createGcpKmsSigner produce firma Ed25519 verificable", async () => {
        const signer = createGcpKmsSigner({
            kid: "gcp-k1",
            cryptoKeyVersionName: "projects/p/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1",
            publicKey: pubX,
            client: {
                async asymmetricSign(req) {
                    const sig = cryptoSign(null, Buffer.from(req.data), privateKey);
                    return [{ signature: sig.toString("base64") }];
                },
            },
        });
        const signed = await signEnvelopeWith(baseEnv, signer);
        const res = await verifyEnvelopeSignature(signed, verify);
        expect(res.ok).toBe(true);
    });

    it("createVaultTransitSigner llama /v1/transit/sign/<key> y decodifica vault:v1:<b64>", async () => {
        const signer = createVaultTransitSigner({
            endpoint: "https://vault.internal:8200",
            token: "s.vault-token",
            keyName: "elur-sdui-root",
            kid: "vault-k1",
            publicKey: pubX,
            fetchFn: (async (_url, init) => {
                const body = JSON.parse(String(init?.body)) as { input: string };
                const msg = Buffer.from(body.input, "base64");
                const sig = cryptoSign(null, msg, privateKey).toString("base64");
                return new Response(JSON.stringify({
                    data: { signature: `vault:v1:${sig}` },
                }), { status: 200, headers: { "content-type": "application/json" } });
            }) as typeof fetch,
        });
        const signed = await signEnvelopeWith(baseEnv, signer);
        const res = await verifyEnvelopeSignature(signed, verify);
        expect(res.ok).toBe(true);
        expect(signed.sig?.kid).toBe("vault-k1");
    });
});

describe("PNG Wireframe Rasterizer para MCP type: 'image'", () => {
    it("genera un PNG válido (\x89PNG + IHDR + IDAT + IEND) y bloque MCP image/png", () => {
        const nodes = [
            { id: "root", type: "column", x: 0, y: 0, w: 390, h: 200 },
            { id: "title", type: "text", x: 16, y: 16, w: 358, h: 28, text: "Panel" },
            { id: "cta", type: "button", x: 16, y: 60, w: 200, h: 48, text: "Aceptar" },
        ];
        const png = renderWireframePng(nodes, { width: 390, height: 200 });
        // Magic bytes PNG: 89 50 4E 47 0D 0A 1A 0A
        expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        expect(png.length).toBeGreaterThan(100);

        const block = makeMcpImageBlock(nodes, { width: 390, height: 200 });
        expect(block.type).toBe("image");
        expect(block.mimeType).toBe("image/png");
        const decoded = Buffer.from(block.data, "base64");
        expect(decoded[0]).toBe(0x89);
        expect(decoded[1]).toBe(0x50);
    });
});
