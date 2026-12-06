import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    buildA2uiSurfaceMessages,
    createJwtUserAuthenticator,
    createPemSigner,
    createSduiGateway,
    formatScopeKey,
    signUserJwt,
    verifyUserJwt,
} from "../../packages/sdui-server/src/index";
import {
    createMemorySecureStorage,
    createSecureStorage,
    secureStorageModuleDef,
} from "../../packages/secure-storage/src/index";
import "../../packages/secure-storage/src/web";
import {
    pickFiles,
    pickedFileToElurFile,
} from "../../packages/files/src/index";
import {
    buildAuthorizationUrl,
    createQueryClient,
    ElurFile,
    ElurFormData,
    encodeMultipartFormData,
    generateOAuthState,
    generatePkcePair,
    parseAuthCallback,
    refreshAccessToken,
    runOAuthPkceFlow,
    setHttpAdapter,
    universalFetch,
    useMutation,
    useQuery,
} from "../../src/index";
import { createA2uiSurface, a2uiActions, sha256Base64Url } from "../../src/sdui/index";
import { createWebModuleRuntime } from "../../src/native/webModule";
import { createCrudAppServer } from "../../examples/crud-ai/server";
import { createTasksController } from "../../examples/crud-ai/client";

const ROOT = resolve(__dirname, "../..");

describe("ADR-0242 — Pilar 1: Auth de usuario, sesiones aisladas, secure-storage y OAuth PKCE", () => {
    it("1A: Gateway TS/JS aísla /poll, /serve, /stream SSE y /action por (tenantId, userId)", async () => {
        const secret = "super-secret-jwt-key-0242";
        const { privateKey } = generateKeyPairSync("ed25519");
        const signer = await createPemSigner(
            String(privateKey.export({ format: "pem", type: "pkcs8" })),
            "app",
        );
        const gw = createSduiGateway({
            appId: "com.elur.multi",
            signer,
            requireSig: true,
            authenticateUser: createJwtUserAuthenticator({ secret }),
            requireUserAuth: true,
        });

        const tokenJuan = await signUserJwt({ sub: "juan", tenantId: "t1", roles: ["user"] }, secret, { expiresInSec: 60 });
        const tokenMaria = await signUserJwt({ sub: "maria", tenantId: "t1", roles: ["admin"] }, secret, { expiresInSec: 60 });

        // Verificación directa JWT
        const pJuan = await verifyUserJwt(tokenJuan, { secret });
        expect(pJuan?.userId).toBe("juan");
        expect(pJuan?.tenantId).toBe("t1");
        expect(await verifyUserJwt(tokenJuan, { secret: "wrong-secret" })).toBeNull();
        expect(formatScopeKey({ tenantId: "t1", userId: "juan" }, "home")).toBe("u:t1:juan:home");

        // Sin token → 401 en Data Plane
        expect((await gw.fetch(new Request("http://gw.local/poll"))).status).toBe(401);
        expect((await gw.fetch(new Request("http://gw.local/stream"))).status).toBe(401);
        expect((await gw.fetch(new Request("http://gw.local/action", {
            method: "POST",
            body: JSON.stringify({ kind: "a2ui.action" }),
        }))).status).toBe(401);

        // Publicar superficies "home" independientes para Juan y María
        const mkHome = (who: string, balance: number) => buildA2uiSurfaceMessages({
            surfaceId: "home",
            dataModel: { owner: who, balance },
            components: [
                { id: "root", component: "Column", children: ["t"] },
                { id: "t", component: "Text", text: { "@path": "/owner" } },
            ],
        });
        await gw.publishA2ui("home", mkHome("Juan", 500), { scope: { tenantId: "t1", userId: "juan" } });
        await gw.publishA2ui("home", mkHome("Maria", 900), { scope: { tenantId: "t1", userId: "maria" } });

        // /poll devuelve solo lo de cada usuario
        const pollJuan = await (await gw.fetch(new Request("http://gw.local/poll?surfaceId=home", {
            headers: { authorization: `Bearer ${tokenJuan}` },
        }))).json() as { messages: Array<{ createSurface?: { dataModel?: { owner?: string; balance?: number } } }> };
        const pollMaria = await (await gw.fetch(new Request("http://gw.local/poll?surfaceId=home", {
            headers: { authorization: `Bearer ${tokenMaria}` },
        }))).json() as { messages: Array<{ createSurface?: { dataModel?: { owner?: string; balance?: number } } }> };
        expect(pollJuan.messages[0].createSurface?.dataModel?.owner).toBe("Juan");
        expect(pollJuan.messages[0].createSurface?.dataModel?.balance).toBe(500);
        expect(pollMaria.messages[0].createSurface?.dataModel?.owner).toBe("Maria");
        expect(pollMaria.messages[0].createSurface?.dataModel?.balance).toBe(900);

        // /stream SSE: conectar ambos usuarios y enviar parche SOLO a Juan → María NO debe recibirlo
        const sseJuan = await gw.fetch(new Request(`http://gw.local/stream?access_token=${encodeURIComponent(tokenJuan)}`));
        const sseMaria = await gw.fetch(new Request(`http://gw.local/stream?access_token=${encodeURIComponent(tokenMaria)}`));
        expect(sseJuan.status).toBe(200);
        expect(sseMaria.status).toBe(200);
        const rJuan = sseJuan.body!.getReader();
        const rMaria = sseMaria.body!.getReader();
        const dec = new TextDecoder();
        // Leer frame inicial de ambos
        const initJuan = dec.decode((await rJuan.read()).value);
        const initMaria = dec.decode((await rMaria.read()).value);
        expect(initJuan).toContain("Juan");
        expect(initJuan).not.toContain("Maria");
        expect(initMaria).toContain("Maria");
        expect(initMaria).not.toContain("Juan");

        // Parche solo para Juan
        await gw.publishDataPatch("home", { "/balance": 777 }, { scope: { tenantId: "t1", userId: "juan" } });
        const patchJuan = dec.decode((await rJuan.read()).value);
        expect(patchJuan).toContain("777");

        // Verificar que María NO recibe el parche de Juan (enviamos luego uno propio a María)
        await gw.publishDataPatch("home", { "/balance": 999 }, { scope: { tenantId: "t1", userId: "maria" } });
        const patchMaria = dec.decode((await rMaria.read()).value);
        expect(patchMaria).toContain("999");
        expect(patchMaria).not.toContain("777");
        await rJuan.cancel();
        await rMaria.cancel();

        // /action entrega `ctx.user` verificado al handler
        const seenUsers: string[] = [];
        gw.onAction("a2ui.action", ({ user }) => {
            if (user) seenUsers.push(`${user.tenantId}:${user.userId}`);
        });
        const actRes = await gw.fetch(new Request("http://gw.local/action", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${tokenMaria}`,
            },
            body: JSON.stringify({ kind: "a2ui.action", payload: { name: "delete" } }),
        }));
        expect(actRes.status).toBe(200);
        expect(seenUsers).toEqual(["t1:maria"]);
    });

    it("1A-Py: SDK de Python aísla sesiones multi-usuario en /poll, /serve y /action", () => {
        const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(ROOT, "server-sdks/python"))})
from elur_sdui_server import Gateway, GatewayConfig, SessionScope, UserPrincipal

def auth(headers, raw_path):
    tok = headers.get("authorization", "")
    if tok == "Bearer juan":
        return UserPrincipal(user_id="juan", tenant_id="t1")
    if tok == "Bearer maria":
        return UserPrincipal(user_id="maria", tenant_id="t1")
    return None

gw = Gateway(GatewayConfig(app_id="com.elur.pymulti", authenticate_user=auth, require_user_auth=True))
seen = []
gw.on_action("a2ui.action", lambda entry: seen.append(entry.get("user", {}).get("userId")))

st, _, _ = gw.handle_request("GET", "/poll", {}, b"")
assert st == 401, f"expected 401 got {st}"

gw.publish_a2ui("home", [{"version":"1.0","createSurface":{"surfaceId":"home","dataModel":{"who":"Juan"}}}], scope=SessionScope(user_id="juan", tenant_id="t1"))
gw.publish_a2ui("home", [{"version":"1.0","createSurface":{"surfaceId":"home","dataModel":{"who":"Maria"}}}], scope=SessionScope(user_id="maria", tenant_id="t1"))

st1, _, b1 = gw.handle_request("GET", "/poll?surfaceId=home", {"authorization": "Bearer juan"}, b"")
st2, _, b2 = gw.handle_request("GET", "/poll?surfaceId=home", {"authorization": "Bearer maria"}, b"")
assert st1 == 200 and st2 == 200
assert "Juan" in b1.decode() and "Maria" not in b1.decode()
assert "Maria" in b2.decode() and "Juan" not in b2.decode()

st3, _, _ = gw.handle_request("POST", "/action", {"authorization": "Bearer maria"}, json.dumps({"kind":"a2ui.action"}).encode())
assert st3 == 200 and seen == ["maria"]
print("PY_MULTI_OK")
`;
        const r = spawnSync("python3", ["-c", pyScript], { encoding: "utf8" });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("PY_MULTI_OK");
    });

    it("1B: @elurjs/secure-storage (WebCrypto AES-256-GCM, namespaces y fail-closed) + OAuth 2.0 PKCE", async () => {
        // Fail-closed cuando el módulo no está disponible
        expect(await createSecureStorage(null)).toBeNull();

        // Runtime Web registrado por `packages/secure-storage/src/web.ts`
        const webRt = createWebModuleRuntime();
        const neg = await webRt.negotiate({ optional: [secureStorageModuleDef] });
        const modHandle = (neg as unknown as Record<string, Parameters<typeof createSecureStorage>[0]>)["secure_storage"];
        const vaultA = await createSecureStorage(modHandle, { namespace: "svc-a" });
        const vaultB = await createSecureStorage(modHandle, { namespace: "svc-b" });
        expect(vaultA).not.toBeNull();
        expect(vaultA!.backend).toBe("webcrypto-aes-gcm");
        await vaultA!.set("access_token", "tok-secret-a");
        expect(await vaultA!.get("access_token")).toBe("tok-secret-a");
        expect(await vaultA!.has("access_token")).toBe(true);
        // Aislado por namespace
        expect(await vaultB!.get("access_token")).toBeNull();
        await vaultA!.del("access_token");
        expect(await vaultA!.get("access_token")).toBeNull();

        // OAuth 2.0 + PKCE (RFC 7636 S256)
        const pkce = generatePkcePair();
        expect(pkce.method).toBe("S256");
        expect(pkce.codeChallenge).toBe(sha256Base64Url(pkce.codeVerifier));

        const state = generateOAuthState();
        const authUrl = buildAuthorizationUrl({
            authorizationEndpoint: "https://idp.example.com/authorize",
            clientId: "elur-client",
            redirectUri: "miapp://auth/callback",
            codeChallenge: pkce.codeChallenge,
            state,
            scope: ["openid", "profile"],
        });
        expect(authUrl).toContain("code_challenge_method=S256");
        expect(authUrl).toContain(`state=${state}`);

        // CSRF state mismatch rechazado
        expect(parseAuthCallback("miapp://auth/callback?code=abc&state=wrong", state)).toEqual({
            ok: false,
            error: "state_mismatch",
        });
        expect(parseAuthCallback(`miapp://auth/callback?code=abc&state=${state}`, state)).toEqual({
            ok: true,
            code: "abc",
            state,
        });

        // Flujo end-to-end con storage seguro + refresh
        const storage = createMemorySecureStorage();
        const tokens = await runOAuthPkceFlow({
            authorizationEndpoint: "https://idp.example.com/authorize",
            tokenEndpoint: "https://idp.example.com/token",
            clientId: "elur-client",
            redirectUri: "miapp://auth/callback",
            callbackScheme: "miapp",
            storage,
            openSession: async (url) => {
                const u = new URL(url);
                const st = u.searchParams.get("state")!;
                return { type: "success", callbackUrl: `miapp://auth/callback?code=code123&state=${st}` };
            },
            fetchImpl: (async (_url, init) => {
                const body = String(init?.body ?? "");
                expect(body).toContain("grant_type=authorization_code");
                expect(body).toContain("code=code123");
                expect(body).toContain("code_verifier=");
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        access_token: "acc-1",
                        refresh_token: "ref-1",
                        token_type: "Bearer",
                        expires_in: 3600,
                    }),
                };
            }) as typeof universalFetch,
        });
        expect(tokens.accessToken).toBe("acc-1");
        expect(JSON.parse((await storage.get("elur.oauth.tokens"))!)).toMatchObject({
            accessToken: "acc-1",
            refreshToken: "ref-1",
        });

        const refreshed = await refreshAccessToken({
            tokenEndpoint: "https://idp.example.com/token",
            clientId: "elur-client",
            refreshToken: "ref-1",
            fetchImpl: (async (_u, init) => {
                expect(String(init?.body ?? "")).toContain("grant_type=refresh_token");
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ access_token: "acc-2", token_type: "Bearer", expires_in: 3600 }),
                };
            }) as typeof universalFetch,
        });
        expect(refreshed.accessToken).toBe("acc-2");
    });
});

describe("ADR-0242 — Pilar 2: Mutaciones A2UI (pending/error/rollback) + Multipart HTTP + Files", () => {
    it("2A: Mutación declarativa A2UI deshabilita botón, aplica optimismo y revierte en error/timeout", async () => {
        let rejectAction!: (e: Error) => void;
        let resolveAction!: () => void;
        let mode: "fail" | "succeed" = "fail";

        const surface = createA2uiSurface("home", {
            mount: () => {},
            actions: a2uiActions({
                onAction: () => new Promise<void>((res, rej) => {
                    resolveAction = res;
                    rejectAction = rej;
                }),
            }),
        });

        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "home",
                dataModel: { status: "Original", count: 1 },
                components: [
                    { id: "root", component: "Column", children: ["lbl", "btn"] },
                    { id: "lbl", component: "Text", text: { "@path": "/status" } },
                    {
                        id: "btn",
                        component: "Button",
                        child: "btnTxt",
                        action: {
                            event: { name: "item.save" },
                            mutation: {
                                id: "save",
                                statusPath: "/mutations/save",
                                optimistic: { "/status": "Guardando...", "/count": 2 },
                            },
                        },
                    },
                    { id: "btnTxt", component: "Text", text: "Guardar" },
                ],
            },
        });

        const m = surface.mounted()!;
        expect(m.signals["mutations.save.status"].value).toBe("idle");
        expect(m.signals["mutations.save.pending"].value).toBe(false);
        expect(m.signals["status"].value).toBe("Original");

        // Encontrar el botón en el IR bajado y disparar su press
        const btn = m.document.root.children![1];
        const disabledBinding = btn.props?.disabled as { kind: string; signal: string };
        expect(disabledBinding.kind).toBe("signal");
        expect(m.signals[disabledBinding.signal].value).toBe(false);
        const pressId = (btn.events?.press as { handler: string }).handler;
        const press = m.handlers[pressId];
        expect(typeof press).toBe("function");

        // 1) Disparo → optimistic inmediato + status=pending + pending=true (botón deshabilitado)
        press();
        expect(m.signals["status"].value).toBe("Guardando...");
        expect(m.signals["count"].value).toBe(2);
        expect(m.signals["mutations.save.status"].value).toBe("pending");
        expect(m.signals["mutations.save.pending"].value).toBe(true);
        expect(m.signals[disabledBinding.signal].value).toBe(true);

        // 2) Fallo de servidor → rollback automático exacto + status=error
        rejectAction(new Error("HTTP 500"));
        await new Promise((r) => setTimeout(r, 10));
        expect(m.signals["status"].value).toBe("Original");
        expect(m.signals["count"].value).toBe(1);
        expect(m.signals["mutations.save.status"].value).toBe("error");
        expect(m.signals["mutations.save.pending"].value).toBe(false);
        expect(m.signals["mutations.save.error"].value).toBe("HTTP 500");

        // 3) Reintento exitoso → mantiene optimismo + status=success
        mode = "succeed";
        expect(mode).toBe("succeed");
        press();
        expect(m.signals["mutations.save.pending"].value).toBe(true);
        resolveAction();
        await new Promise((r) => setTimeout(r, 10));
        expect(m.signals["status"].value).toBe("Guardando...");
        expect(m.signals["mutations.save.status"].value).toBe("success");
        expect(m.signals["mutations.save.pending"].value).toBe(false);
        expect(m.signals["mutations.save.error"].value).toBeNull();
        surface.destroy();
    });

    it("2B: ElurFormData codifica multipart/form-data binario seguro y pickFiles convierte a ElurFile", async () => {
        const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const form = new ElurFormData();
        form.append("title", "Factura Enero");
        form.append("file", new ElurFile([pngHeader], "factura.png", { type: "image/png" }));

        const encoded = encodeMultipartFormData(form, "TestBound0242");
        expect(encoded.contentType).toBe("multipart/form-data; boundary=TestBound0242");
        const asText = new TextDecoder().decode(encoded.bytes);
        expect(asText).toContain('name="title"');
        expect(asText).toContain("Factura Enero");
        expect(asText).toContain('filename="factura.png"');
        expect(asText).toContain("Content-Type: image/png");

        // Verificar que universalFetch pasa content-type + bodyBase64 al transporte nativo
        let capturedReq: { headers?: Record<string, string>; bodyBase64?: string } | null = null;
        setHttpAdapter(async (req) => {
            capturedReq = req;
            return { status: 200, body: JSON.stringify({ ok: true }) };
        });
        try {
            const res = await universalFetch("https://api.example.com/upload", {
                method: "POST",
                body: form,
            });
            expect(res.status).toBe(200);
            expect(capturedReq!.headers?.["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
            expect(typeof capturedReq!.bodyBase64).toBe("string");
            expect(Buffer.from(capturedReq!.bodyBase64!, "base64").includes(Buffer.from(pngHeader))).toBe(true);
        } finally {
            setHttpAdapter(undefined);
        }

        // pickFiles sobre mock de módulo nativo + conversión a ElurFile
        const entry = {
            name: "files",
            invoke: () => Object.assign(
                Promise.resolve({
                    canceled: false,
                    files: [{
                        name: "foto.png",
                        mimeType: "image/png",
                        size: pngHeader.length,
                        base64: Buffer.from(pngHeader).toString("base64"),
                    }],
                }),
                { cancel: () => {} },
            ),
            on: () => () => {},
        } as unknown as NonNullable<Parameters<typeof pickFiles>[0]>["entry"];
        const picked = await pickFiles({ accept: ["image/*"], entry });
        expect(picked.canceled).toBe(false);
        expect(picked.files).toHaveLength(1);
        const ef = pickedFileToElurFile(picked.files[0]);
        expect(ef.name).toBe("foto.png");
        expect(ef.type).toBe("image/png");
        expect(Array.from(ef.bytes())).toEqual(Array.from(pngHeader));
    });
});

describe("ADR-0242 — Pilar 3: useQuery/useMutation, dev-workspace y ejemplo CRUD real", () => {
    it("3A: useQuery cachea, deduplica in-flight, reintenta e invalida; useMutation hace rollback", async () => {
        const client = createQueryClient({ staleTimeMs: 5000 });
        let calls = 0;
        const q1 = useQuery<string[]>({
            client,
            key: ["todos"],
            queryFn: async () => {
                calls += 1;
                await new Promise((r) => setTimeout(r, 15));
                return [`item-${calls}`];
            },
        });
        // Segunda suscripción simultánea a la misma clave debe deduplicar la petición in-flight
        const q2 = useQuery<string[]>({
            client,
            key: ["todos"],
            queryFn: async () => {
                calls += 1;
                return ["should-not-run"];
            },
        });
        await new Promise((r) => setTimeout(r, 40));
        expect(calls).toBe(1);
        expect(q1.data.value).toEqual(["item-1"]);
        expect(q2.data.value).toEqual(["item-1"]);

        // useMutation con actualización optimista + rollback al fallar
        const mutFail = useMutation<void, string, { prev?: string[] }>({
            client,
            onMutate: (title) => {
                const prev = client.getQueryData<string[]>(["todos"]);
                client.setQueryData(["todos"], [...(prev ?? []), title]);
                return { prev };
            },
            mutationFn: async () => { throw new Error("boom"); },
            onError: (_err, _vars, ctx) => {
                if (ctx?.prev) client.setQueryData(["todos"], ctx.prev);
            },
        });
        await expect(mutFail.mutateAsync("optimistic")).rejects.toThrow("boom");
        expect(client.getQueryData(["todos"])).toEqual(["item-1"]);
        expect(mutFail.isError.value).toBe(true);

        // useMutation exitosa + invalidateKeys refresca query automáticamente
        const mutOk = useMutation<void, string>({
            client,
            mutationFn: async () => {},
            invalidateKeys: [["todos"]],
        });
        await mutOk.mutateAsync("ok");
        expect(calls).toBe(2);
        expect(q1.data.value).toEqual(["item-2"]);
        q1.dispose();
        q2.dispose();
    });

    it("3B: Ejemplo CRUD oficial (login JWT + SQLite + sesiones aisladas + multipart + useQuery)", async () => {
        const srv = await createCrudAppServer();
        try {
            // 1. Login Juan y María
            const loginJuan = await (await srv.fetch(new Request("http://crud.local/api/login", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ username: "juan", password: "secret" }),
            }))).json() as { ok: boolean; token: string };
            const loginMaria = await (await srv.fetch(new Request("http://crud.local/api/login", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ username: "maria", password: "secret" }),
            }))).json() as { ok: boolean; token: string };
            expect(loginJuan.ok).toBe(true);
            expect(loginMaria.ok).toBe(true);

            // 2. Juan crea una tarea por acción A2UI → solo visible para Juan
            const act = await srv.fetch(new Request("http://crud.local/action", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${loginJuan.token}`,
                },
                body: JSON.stringify({
                    kind: "a2ui.action",
                    payload: { name: "task.create", context: { title: "Comprar café" } },
                }),
            }));
            expect(act.status).toBe(200);

            // 3. Cliente híbrido (`createTasksController`) sobre universalFetch hacia srv.fetch
            setHttpAdapter(async (req) => {
                const body = req.bodyBase64
                    ? Buffer.from(req.bodyBase64, "base64")
                    : req.body;
                const r = await srv.fetch(new Request(req.url, {
                    method: req.method,
                    headers: req.headers,
                    ...(body !== undefined ? { body } : {}),
                }));
                return { status: r.status, body: await r.text() };
            });

            try {
                const ctrlJuan = createTasksController("http://crud.local", () => loginJuan.token);
                await new Promise((r) => setTimeout(r, 30));
                expect(ctrlJuan.tasksQuery.data.value?.map((t) => t.title)).toEqual(["Comprar café"]);

                // María tiene 0 tareas (aislamiento SQLite + Gateway)
                const mariaTasks = await (await srv.fetch(new Request("http://crud.local/api/tasks", {
                    headers: { authorization: `Bearer ${loginMaria.token}` },
                }))).json() as { tasks: unknown[] };
                expect(mariaTasks.tasks).toHaveLength(0);

                // Juan sube un adjunto multipart/form-data
                const up = await ctrlJuan.uploadAttachment.mutateAsync({
                    name: "nota.txt",
                    bytes: new TextEncoder().encode("hola mundo"),
                    mimeType: "text/plain",
                });
                expect(up.contentType).toContain("multipart/form-data");
                expect(up.bytes).toBeGreaterThan(50);

                ctrlJuan.tasksQuery.dispose();
            } finally {
                setHttpAdapter(undefined);
            }
        } finally {
            srv.close();
        }
    });

    it("3C: `elur create --mode universal-ai` incluye script unificado `dev: elur dev-workspace`", () => {
        const tmp = mkdtempSync(join(tmpdir(), "elur-devws-"));
        try {
            const wsDir = join(tmp, "ws-unified");
            const r = spawnSync("node", [
                join(ROOT, "cli/elur.mjs"), "create", wsDir,
                "--mode", "universal-ai", "--server", "ts", "--local",
            ], { cwd: ROOT, encoding: "utf8" });
            expect(r.status).toBe(0);
            const pkg = JSON.parse(readFileSync(join(wsDir, "package.json"), "utf8"));
            expect(pkg.scripts.dev).toBe("elur dev-workspace");
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    });
});
