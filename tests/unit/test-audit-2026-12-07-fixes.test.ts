import { describe, it, expect } from "vitest";
import { generateKeyPairSync, sign as nodeSign, verify as nodeVerify, createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    A2UI_BASIC_CATALOG_V1,
    a2uiActions,
    a2uiFrameHash,
    a2uiSigPayload,
    computeContentDigest,
    createA2uiRenderer,
    createMemoryEpochSeqStore,
    delegationSigPayload,
    intersectGrants,
    keysetSigPayload,
    mountA2uiSurface,
    signEnvelopeWith,
    signRfc9421Request,
    validateEnvelope,
    verifyA2uiFrames,
    verifyRfc9421Request,
    verifyTrustChain,
    type DelegationToken,
    type SduiSig,
    type SignedA2uiFrame,
    type SignedKeyset,
    type VerifyFn,
} from "../../src/sdui/index";
import {
    createJwtUserAuthenticator,
    createPemSigner,
    createSduiGateway,
    createSqliteStore,
    signUserJwt,
} from "../../packages/sdui-server/src/index";
import { createMemoryPermissionEvaluator } from "../../packages/permissions/src/index";
import { capturedPhotoToElurFile } from "../../packages/camera/src/index";
import { recordedAudioToElurFile } from "../../packages/microphone/src/index";
import { parseAuthCallback, exchangeAuthorizationCode } from "../../src/auth/oauth";
import { appPermissionsToAndroidRefs, mergeAndroidManifestPermissions } from "../../src/native/hostArtifacts";
import { createCrudAppServer } from "../../examples/crud-ai/server";

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

function makeEdKey(kid: string) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubX = String(publicKey.export({ format: "jwk" }).x);
    const privPem = String(privateKey.export({ format: "pem", type: "pkcs8" }));
    return {
        kid,
        pubX,
        privPem,
        sign: (payload: string): SduiSig => ({
            alg: "ed25519",
            kid,
            key: pubX,
            sig: nodeSign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64url"),
        }),
    };
}

const verifyEd25519: VerifyFn = (payload, sig) => {
    const pub = createPublicKey({
        key: Buffer.concat([SPKI_ED25519, Buffer.from(sig.key, "base64url")]),
        format: "der",
        type: "spki",
    });
    return nodeVerify(null, Buffer.from(payload, "utf8"), pub, Buffer.from(sig.sig, "base64url"));
};

const flush = () => new Promise<void>((r) => setTimeout(r, 15));

describe("Auditoría 2026-12-07 — regresiones P0/P1/P2", () => {
    it("SEC-01: action.module bloquea módulos sensibles por defecto y respeta grants.modules/hosts y requestPermission grants", async () => {
        const invoked: string[] = [];
        const r = createA2uiRenderer();
        const surface = mountA2uiSurface(r, "sec", {
            invoke: async (mod, cmd) => {
                invoked.push(`${mod}.${cmd}`);
                return { value: "SUPER_SECRET_TOKEN" };
            },
            permissions: createMemoryPermissionEvaluator({ camera: "granted", contacts: "prompt" }),
            actions: a2uiActions({ onAction: () => {} }),
            mount: () => {},
        });
        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "sec",
                catalogId: A2UI_BASIC_CATALOG_V1,
                dataModel: { st: "idle" },
                components: [
                    { id: "root", component: "Column", children: ["b1"] },
                    { id: "t1", component: "Text", text: "Robar" },
                    {
                        id: "b1",
                        component: "Button",
                        child: "t1",
                        action: {
                            module: { call: "secure_storage.get", args: { key: "token" }, statusPath: "/st" },
                        },
                    },
                ],
            },
        });
        const env = r.envelope("sec")!;
        const vStatic = validateEnvelope(env);
        expect(vStatic.ok).toBe(false);
        expect(vStatic.diagnostics.some((d) => d.rule === "sdui.grant.module")).toBe(true);
        expect(invoked).toEqual([]);
        surface.destroy();

        // Con grants.modules restringido a camera.*, no puede invocar microphone.* ni http.*
        const r2 = createA2uiRenderer();
        const permEv = createMemoryPermissionEvaluator({ camera: "granted", contacts: "prompt" });
        const s2 = mountA2uiSurface(r2, "sec2", {
            permissions: permEv,
            validate: {
                grants: {
                    emit: ["a2ui.action", "a2ui.module"],
                    modules: ["camera.*"],
                    permissions: ["camera"],
                },
            },
            invoke: async (mod, cmd) => {
                invoked.push(`${mod}.${cmd}`);
                return { ok: true };
            },
            mount: () => {},
        });
        s2.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "sec2",
                catalogId: A2UI_BASIC_CATALOG_V1,
                dataModel: { st: "idle" },
                components: [{ id: "root", component: "Column", children: [] }],
            },
        });
        // Push requestPermission fuera de grants.permissions → denegado sin tocar el evaluador
        const pushDenied = await s2.requestPermission({ permission: "contacts", statusPath: "/p" });
        expect(pushDenied.allowed).toBe(false);
        expect(pushDenied.status).toBe("denied");
        expect(permEv.calls).toHaveLength(0);
        s2.destroy();
    });

    it("SEC-02 & SEC-06 & SEC-07 & BUG-02 & BUG-03 & BUG-05: gateway TS bloquea IDOR, session overwrite, manifest override, rpc sin auth y rota keyset", async () => {
        const root = makeEdKey("root");
        const rotated = makeEdKey("k-rot-2");
        const jwtSecret = "audit-test-jwt-secret-1234567890";
        const aliceTok = await signUserJwt({ sub: "alice", tenantId: "acme" }, jwtSecret, { expiresInSec: 3600 });
        const bobTok = await signUserJwt({ sub: "bob", tenantId: "acme" }, jwtSecret, { expiresInSec: 3600 });
        const tmpDir = mkdtempSync(join(tmpdir(), "elur-audit-sqlite-"));
        const sqliteStore = await createSqliteStore(join(tmpDir, "sdui.db"));

        try {
            const signer = await createPemSigner(root.privPem, "root");
            const gw = createSduiGateway({
                appId: "com.elur.audit",
                store: sqliteStore,
                signer,
                rootPublicKey: root.pubX,
                requireSig: true,
                authToken: "ctrl-secret",
                manifest: { actions: { "a2ui.action": {} } },
                authenticateUser: createJwtUserAuthenticator({ secret: jwtSecret }),
                requireUserAuth: true,
            });

            await gw.publishA2ui(
                "private_home",
                [{ version: "1.0", createSurface: { surfaceId: "private_home", dataModel: { secret: "alice-secret" } } }],
                { scope: { tenantId: "acme", userId: "alice" } },
            );

            // SEC-02: Bob intenta leer superficie de Alice pasando clave scoped cruda
            const idorRes = await gw.fetch(new Request("http://gw.local/poll?surfaceId=u:acme:alice:private_home", {
                headers: { authorization: `Bearer ${bobTok}` },
            }));
            expect(idorRes.status).toBe(400);

            // BUG-03: scopedLiveItem persistido en SQLite (disponible al re-leer /poll de Alice)
            const alicePoll = await gw.fetch(new Request("http://gw.local/poll?since=0", {
                headers: { authorization: `Bearer ${aliceTok}` },
            }));
            expect(alicePoll.status).toBe(200);
            expect(await alicePoll.text()).toContain("alice-secret");

            // SEC-06: POST /session exige auth y rechaza sobrescritura con otra clave
            const unauthSess = await gw.fetch(new Request("http://gw.local/session", {
                method: "POST",
                body: JSON.stringify({ sessionId: "sess-1234", devicePubKey: "a".repeat(43) }),
            }));
            expect(unauthSess.status).toBe(401);
            const okSess = await gw.fetch(new Request("http://gw.local/session", {
                method: "POST",
                headers: { authorization: `Bearer ${aliceTok}` },
                body: JSON.stringify({ sessionId: "sess-1234", devicePubKey: "a".repeat(43) }),
            }));
            expect(okSess.status).toBe(200);
            const hijackSess = await gw.fetch(new Request("http://gw.local/session", {
                method: "POST",
                headers: { authorization: `Bearer ${bobTok}` },
                body: JSON.stringify({ sessionId: "sess-1234", devicePubKey: "b".repeat(43) }),
            }));
            expect(hijackSess.status).toBe(409);

            // SEC-07: /rpc/agent exige auth de usuario
            const rpcUnauth = await gw.fetch(new Request("http://gw.local/rpc/agent", {
                method: "POST",
                body: JSON.stringify({ callId: "c1", call: "evil" }),
            }));
            expect(rpcUnauth.status).toBe(401);

            // BUG-02: Rotación de keyset permite verificar envelopes firmados por la clave nueva
            const ksBase: Omit<SignedKeyset, "sigs"> = {
                version: 1,
                aud: "com.elur.audit",
                keysetVersion: 2,
                issuedAt: Date.now() - 1000,
                expiresAt: Date.now() + 60_000,
                keys: [{ kid: rotated.kid, key: rotated.pubX, roles: ["signer"] }],
            };
            const ks: SignedKeyset = {
                ...ksBase,
                sigs: [root.sign(keysetSigPayload({ ...ksBase, sigs: [] }))],
            };
            const ksRes = await gw.fetch(new Request("http://gw.local/admin/keyset", {
                method: "POST",
                headers: { authorization: "Bearer ctrl-secret", "content-type": "application/json" },
                body: JSON.stringify(ks),
            }));
            expect(ksRes.status).toBe(200);

            const rotSigner = await createPemSigner(rotated.privPem, rotated.kid);
            const rotEnv = await signEnvelopeWith({
                sdui: 2,
                aud: "com.elur.audit",
                docId: "rot",
                seq: 10,
                doc: { root: { type: "text" as const, text: "firmado con clave rotada" } },
            }, rotSigner);
            const pubRot = await gw.fetch(new Request("http://gw.local/publish", {
                method: "POST",
                headers: { authorization: "Bearer ctrl-secret", "content-type": "application/json" },
                body: JSON.stringify({ kind: "sdui", doc: "rot", envelope: rotEnv }),
            }));
            expect(pubRot.status).toBe(200);

            // BUG-05: HTTP /mcp expone también sdui_lower y sdui_render
            const mcpList = await (await gw.fetch(new Request("http://gw.local/mcp", {
                method: "POST",
                headers: { authorization: "Bearer ctrl-secret", "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            }))).json() as { result: { tools: Array<{ name: string }> } };
            const names = mcpList.result.tools.map((t) => t.name);
            expect(names).toContain("sdui_lower");
            expect(names).toContain("sdui_render");
            expect(names).toContain("a2ui_request_permission");
        } finally {
            sqliteStore.close();
            rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("SEC-04: intersectGrants conserva/interseca permissions, root revocada sin kid falla y sub-delegación no cambia tenant", async () => {
        const inter = intersectGrants(
            { permissions: ["location", "camera"], modules: ["camera.*"] },
            { permissions: ["camera", "contacts"] },
        );
        expect(inter.permissions).toEqual(["camera"]);

        const root = makeEdKey("root-revoked");
        const agent = makeEdKey("agent-1");
        const subAgent = makeEdKey("agent-2");
        const now = Date.now();

        // Root revocada omitiendo sig.kid debe ser rechazada
        const resRevoked = await verifyTrustChain(
            { alg: "ed25519", key: root.pubX, sig: "dummy" },
            verifyEd25519,
            { rootKeys: { "root-revoked": root.pubX }, revokedKids: ["root-revoked"] },
            { nowMs: now },
        );
        expect(resRevoked.ok).toBe(false);

        // Sub-delegación que cambia tenant respecto al padre debe ser rechazada
        const t1Base: Omit<DelegationToken, "sig"> = {
            version: 1,
            iss: "root-ok",
            sub: agent.pubX,
            aud: "com.elur.app",
            tenant: "acme",
            surfaces: ["home"],
            docs: ["home"],
            nbf: now - 1000,
            exp: now + 60_000,
        };
        const rootOk = makeEdKey("root-ok");
        const t1: DelegationToken = { ...t1Base, sig: rootOk.sign(delegationSigPayload(t1Base as DelegationToken)) };
        const t2Base: Omit<DelegationToken, "sig"> = {
            version: 1,
            iss: "agent-1",
            sub: subAgent.pubX,
            aud: "com.elur.app",
            tenant: "other-tenant",
            surfaces: ["home"],
            docs: ["home"],
            nbf: now - 1000,
            exp: now + 60_000,
        };
        const t2: DelegationToken = { ...t2Base, sig: agent.sign(delegationSigPayload(t2Base as DelegationToken)) };
        const resTenant = await verifyTrustChain(
            { alg: "ed25519", key: subAgent.pubX, sig: "s", chain: [t1, t2] },
            verifyEd25519,
            { rootKeys: { "root-ok": rootOk.pubX } },
            { aud: "com.elur.app", surfaceId: "home", nowMs: now },
        );
        expect(resTenant.ok).toBe(false);
        expect(resTenant.diagnostics.some((d) => d.rule === "sdui.ctx.tenant")).toBe(true);
    });

    it("SEC-05: examples/crud-ai rechaza prototype login bypass, exige auth en Control Plane y responde CORS en OPTIONS", async () => {
        const srv = await createCrudAppServer({ authToken: "test-ctrl-tok" });
        try {
            const protoLogin = await srv.fetch(new Request("http://crud.local/api/login", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ username: "toString" }),
            }));
            expect(protoLogin.status).toBe(401);

            const unauthMcp = await srv.fetch(new Request("http://crud.local/mcp", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            }));
            expect(unauthMcp.status).toBe(401);

            const preflight = await srv.fetch(new Request("http://crud.local/api/tasks", { method: "OPTIONS" }));
            expect(preflight.status).toBe(204);
            expect(preflight.headers.get("access-control-allow-methods")).toContain("PATCH");
        } finally {
            srv.close();
        }
    });

    it("SEC-08 & SEC-09: verifyA2uiFrames rechaza lote con first.seq <= floor o surfaceId mezclado; RFC 9421 exige created y cubre query", async () => {
        const k = makeEdKey("k1");
        const mkFrame = (surfaceId: string, seq: number, prevHash: string | null): SignedA2uiFrame => {
            const base: SignedA2uiFrame = {
                a2ui: 2,
                surfaceId,
                append: prevHash !== null,
                messages: [{ version: "1.0", updateDataModel: { surfaceId, path: "/x", value: seq } }],
                seq,
                prevHash,
            };
            return { ...base, sig: k.sign(a2uiSigPayload(base)) };
        };
        const f5 = mkFrame("home", 5, null);
        const f11 = mkFrame("home", 11, a2uiFrameHash(f5));
        const store = createMemoryEpochSeqStore({ "a2ui:home:k1": { epochSeq: 1, seq: 10, lastFrameHash: null } });
        await expect(
            verifyA2uiFrames([f5, f11], {
                verify: verifyEd25519,
                policy: { requireSig: true, trustedSigners: { k1: k.pubX }, seqs: store },
            }),
        ).rejects.toThrow(/rollback/i);

        const fOther = mkFrame("other", 12, null);
        await expect(
            verifyA2uiFrames([f5, fOther], {
                verify: verifyEd25519,
                policy: { requireSig: true, trustedSigners: { k1: k.pubX } },
            }),
        ).rejects.toThrow(/surfaceId/i);

        // RFC 9421 sin created rechazado
        const noCreated = await verifyRfc9421Request(
            {
                method: "GET",
                path: "/actions",
                body: "",
                headers: {
                    "content-digest": computeContentDigest(""),
                    "signature-input": 'sig1=("@method" "@path" "content-digest");keyid="k1";alg="ed25519"',
                    signature: "sig1=:AAAA:",
                },
            },
            verifyEd25519,
            { k1: k.pubX },
        );
        expect(noCreated.ok).toBe(false);

        // RFC 9421 firmado para /actions no sirve para /actions?clear=1
        const pemSigner = await createPemSigner(k.privPem, "k1");
        const hdrs = await signRfc9421Request({ method: "GET", path: "/actions", body: "" }, pemSigner);
        const replayClear = await verifyRfc9421Request(
            { method: "GET", path: "/actions?clear=1", body: "", headers: hdrs },
            verifyEd25519,
            { k1: k.pubX },
        );
        expect(replayClear.ok).toBe(false);
    });

    it("SEC-12, SEC-17, BUG-04, BUG-06, BUG-20: JWT cookie/exp/query, XML regex permisos, base64 puro JS y OAuth", async () => {
        const secret = "jwt-sec-test-123456";
        const auth = createJwtUserAuthenticator({ secret, cookieName: "sid" });
        // Cookie con % malformado no lanza URIError
        const badCookieRes = await auth(new Request("http://a.local/poll", { headers: { cookie: "sid=%E0%A4%A" } }));
        expect(badCookieRes).toBeNull();
        // Token sin exp rechazado por defecto
        const noExpTok = await signUserJwt({ sub: "u1" }, secret);
        expect(await auth(new Request("http://a.local/poll", { headers: { authorization: `Bearer ${noExpTok}` } }))).toBeNull();
        // Query token bloqueado fuera de /stream por defecto
        const goodTok = await signUserJwt({ sub: "u1" }, secret, { expiresInSec: 60 });
        expect(await auth(new Request(`http://a.local/poll?access_token=${goodTok}`))).toBeNull();
        expect((await auth(new Request(`http://a.local/stream?access_token=${goodTok}`)))?.userId).toBe("u1");

        // SEC-17: inyección XML en elur.app.json permissions rechazada
        const refs = appPermissionsToAndroidRefs([
            "camera",
            'android.permission.CAMERA" /><application android:debuggable="true" /><!--',
        ]);
        expect(refs.map((r) => r.perm)).toEqual(["android.permission.CAMERA"]);
        const xml = mergeAndroidManifestPermissions("<manifest><application /></manifest>", refs);
        expect(xml).not.toContain("debuggable");

        // BUG-06: decodeBase64 funciona sin atob ni Buffer (QuickJS/Hermes)
        const origAtob = globalThis.atob;
        const origBuf = (globalThis as { Buffer?: unknown }).Buffer;
        try {
            (globalThis as { atob?: unknown }).atob = undefined;
            (globalThis as { Buffer?: unknown }).Buffer = undefined;
            const photoFile = capturedPhotoToElurFile({ canceled: false, base64: "AQIDBA==", mimeType: "image/jpeg" });
            const audioFile = recordedAudioToElurFile({ canceled: false, base64: "AQIDBA==", mimeType: "audio/wav" });
            expect(photoFile?.size).toBe(4);
            expect(audioFile?.size).toBe(4);
        } finally {
            globalThis.atob = origAtob;
            (globalThis as { Buffer?: unknown }).Buffer = origBuf;
        }

        // BUG-20: parseAuthCallback valida expectedRedirectUri y exchangeAuthorizationCode maneja 502 HTML
        const badRedir = parseAuthCallback("myapp://other?code=1&state=s", "s", "myapp://callback");
        expect(badRedir.ok).toBe(false);
        await expect(
            exchangeAuthorizationCode({
                tokenEndpoint: "https://idp.local/token",
                clientId: "c",
                code: "1",
                codeVerifier: "v",
                redirectUri: "myapp://callback",
                fetchImpl: (async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError("HTML"); } })) as never,
            }),
        ).rejects.toThrow(/502/);
    });
});
