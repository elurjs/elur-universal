// packages/sdui-server/src/gateway.ts — núcleo Web-Standard `fetch(Request) -> Response`
// del SDK oficial `@elurjs/sdui-server` (SDUI_GATEWAY_VERSION 1, ADR-0230/0232).
// Corre sin cambios en Node 20+, Bun, Deno, Cloudflare Workers y Vercel Edge.

import type { IncomingMessage, ServerResponse } from "node:http";
import {
    a11yRules, A2UI_COMPONENTS, A2UI_WIRE_VERSION, a2uiFrameHash, a2uiSnapshotHash,
    buildA2aAgentCard, compileSduiSchema, computeDesignScore, createA2uiRenderer,
    createAguiAdapter, createSduiTelemetry, createTransparencyLog, designRules,
    diffEnvelopes, envelopeHash, irToOracleInput, isolateUntrustedActionData,
    layoutRules, mountEnvelope, runExtendedOracleChecks, SDUI_VERSION, serveEnvelope,
    signA2uiFrameWith, signEnvelopeWith, simulateEnvelope, STANDARD_PERMISSIONS,
    validateEnvelope, verifyA2uiSignature, verifyEnvelopeSignature,
    verifyRfc9421Request, verifySignedAction, verifySignedEpochReset,
    verifySignedKeyset,
    type A2aAgentCard, type A2uiDesignAdapter, type AguiAdapter, type AguiEvent,
    type CatalogRegistry, type Diagnostic, type IsolatedActionForAgent,
    type OracleEvaluator, type SchemaFormat, type SduiEnvelope, type SduiManifest,
    type SduiProfile, type SduiSigner, type SduiTelemetry, type SignedA2uiFrame,
    type SignedClientAction, type SignedEpochReset, type SignedKeyset,
    type SimulatedEvent, type TransparencyLog, type VerifyFn,
} from "../../../src/sdui/index";
import { buildA2uiDataPatches, buildA2uiFrame } from "./builders";
import { createWebCryptoVerifier } from "./signers";
import {
    createMemoryStore, type LiveSnapshotItem, type SduiServerStore,
    type StoredActionEntry,
} from "./store";

export const SDUI_GATEWAY_VERSION = 1;

export type SduiUserPrincipal = {
    userId: string;
    tenantId?: string;
    roles?: string[];
    claims?: Record<string, unknown>;
};

export type SduiSessionScope = {
    userId?: string;
    tenantId?: string;
};

export type UserAuthenticator = (
    req: Request,
) => SduiUserPrincipal | null | Promise<SduiUserPrincipal | null>;

/** Construye la clave de almacenamiento aislada por `(tenantId, userId, id)` (ADR-0242). */
export function formatScopeKey(
    scope: SduiSessionScope | null | undefined,
    id: string,
): string {
    if (!scope || (!scope.userId && !scope.tenantId)) return id;
    const t = (scope.tenantId ?? "_").replace(/:/g, "_");
    const u = (scope.userId ?? "_").replace(/:/g, "_");
    return `u:${t}:${u}:${id}`;
}

function principalToScope(user: SduiUserPrincipal | null | undefined): SduiSessionScope | undefined {
    if (!user) return undefined;
    return {
        userId: user.userId,
        ...(user.tenantId ? { tenantId: user.tenantId } : {}),
    };
}

function scopeMatches(
    target: SduiSessionScope | undefined,
    subscriber: SduiSessionScope | undefined,
): boolean {
    if (!target || (!target.userId && !target.tenantId)) return true;
    if (!subscriber) return false;
    if (target.tenantId && subscriber.tenantId !== target.tenantId) return false;
    if (target.userId && subscriber.userId !== target.userId) return false;
    return true;
}

export type ActionHandlerContext = {
    action: StoredActionEntry;
    isolated?: IsolatedActionForAgent;
    /** Usuario final autenticado en el Data Plane (si `authenticateUser` está configurado). */
    user?: SduiUserPrincipal | null;
};

export type ActionHandler = (ctx: ActionHandlerContext) => void | Promise<void>;

export type SduiGatewayConfig = {
    /** Identificador de aplicación esperado (`aud`) para context binding. */
    appId?: string;
    /** Almacén persistente (default: `createMemoryStore()`). */
    store?: SduiServerStore;
    /** Clave pública Ed25519 esperada (base64url JWK `x`) para verificar firmas. */
    publicKey?: string;
    /** Clave pública Root para `SignedKeyset` y `SignedEpochReset` (default: `publicKey`). */
    rootPublicKey?: string;
    /** Verificador criptográfico inyectable (default: WebCrypto Ed25519). */
    verify?: VerifyFn;
    /** Exige firma Ed25519 en `/publish` y `/serve` (default: `true` si `publicKey`). */
    requireSig?: boolean;
    /** Firmante opcional SOLO para emisión programática (`publishEnvelope`/`publishDataPatch`).
     *  Nunca auto-firma peticiones HTTP sin firma en `/publish`. */
    signer?: SduiSigner;
    /** Token Bearer para Control Plane (`/publish`, `/actions`, `/admin/*`, `/mcp`). */
    authToken?: string;
    /** Claves públicas autorizadas para RFC 9421 HTTP Message Signatures en Control Plane. */
    publishPublishers?: Record<string, string>;
    /** Deshabilita todas las rutas Control Plane (nodos de borde públicos). */
    dataPlaneOnly?: boolean;
    /** Exige Proof-of-Possession + WYSIWYS en `POST /action`. */
    requireActionPop?: boolean;
    /** Orígenes CORS permitidos (`"*"` solo si se indica explícitamente). */
    corsOrigins?: string[] | "*";
    /** Límite máximo de cuerpo HTTP en bytes (default: 1 MiB). */
    maxBodyBytes?: number;
    /** Manifiesto de intents autorizado. */
    manifest?: SduiManifest;
    /** Oráculo WASM/nativo opcional para inspección. */
    oracle?: OracleEvaluator;
    /** Colector OpenTelemetry opt-in (ADR-0238 §E2). */
    telemetry?: SduiTelemetry;
    /** Habilita telemetría opt-in por defecto si no se provee instancia externa. */
    enableTelemetry?: boolean;
    /** Configuración opcional de la A2A Agent Card (`GET /.well-known/agent.json`). */
    agentCard?: { name?: string; description?: string; version?: string; catalogs?: string[] };
    /** ADR-0242 — autenticador de usuario final para el Data Plane (`/poll`, `/stream`, `/action`, `/serve`). */
    authenticateUser?: UserAuthenticator;
    /** ADR-0242 — si es `true`, rechaza peticiones Data Plane sin usuario autenticado con HTTP 401. */
    requireUserAuth?: boolean;
    /** Capa de presentación no-invasiva opcional (`@elurjs/universal-ui`) para `a2ui_inspect`. */
    designAdapter?: A2uiDesignAdapter;
    /** Registry opcional de catálogos custom firmados (ej. `universal-ui/v1`) anunciado por MCP. */
    catalogRegistry?: CatalogRegistry;
};

export type SduiGateway = {
    readonly epoch: string;
    readonly telemetry: SduiTelemetry;
    readonly auditLog: TransparencyLog;
    fetch(request: Request): Promise<Response>;
    onAction(kind: string, handler: ActionHandler): () => void;
    publishEnvelope(
        docId: string,
        env: SduiEnvelope,
        opts?: { scope?: SduiSessionScope },
    ): Promise<{ rev: number; frameHash: string }>;
    publishA2ui(
        surfaceId: string,
        messages: unknown[],
        opts?: { append?: boolean; snapshotData?: unknown; scope?: SduiSessionScope },
    ): Promise<{ rev: number; frameHash: string }>;
    publishDataPatch(
        surfaceId: string,
        patches: Record<string, unknown>,
        opts?: { scope?: SduiSessionScope },
    ): Promise<{ rev: number; frameHash: string }>;
};

const DOC_ID_RE = /^[A-Za-z0-9_-]+$/;
const ACTION_KIND_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DEFAULT_A2UI_MANIFEST: SduiManifest = {
    actions: { "a2ui.action": {}, "a2ui.function": {}, "a2ui.module": {} },
};

function constantTimeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function inferA2uiSurfaceId(messages: unknown[], explicit?: string): string | undefined {
    if (explicit) return explicit;
    for (const m of messages) {
        if (!m || typeof m !== "object") continue;
        const o = m as Record<string, { surfaceId?: string } | undefined>;
        const sid = o.createSurface?.surfaceId ??
            o.updateComponents?.surfaceId ??
            o.updateDataModel?.surfaceId ??
            o.deleteSurface?.surfaceId;
        if (typeof sid === "string" && sid.length > 0) return sid;
    }
    return undefined;
}

/** Crea un gateway SDUI/A2UI conforme a `SDUI_GATEWAY_VERSION 1` (`GW-T1`/`GW-T2`/`GW-T3`). */
export function createSduiGateway(config: SduiGatewayConfig = {}): SduiGateway {
    const store: SduiServerStore = config.store ?? createMemoryStore();
    const verify: VerifyFn = config.verify ?? createWebCryptoVerifier();
    const expectedPub = config.publicKey ?? config.signer?.publicKey();
    const rootPub = config.rootPublicKey ?? expectedPub;
    const requireSig = config.requireSig ?? Boolean(expectedPub);
    const maxBodyBytes = Math.max(4096, config.maxBodyBytes ?? 1024 * 1024);
    const maxActionBytes = 64 * 1024;
    const epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const encoder = new TextEncoder();

    type SseSubscriber = {
        controller: ReadableStreamDefaultController<Uint8Array>;
        scope?: SduiSessionScope;
    };
    const sseControllers = new Set<SseSubscriber>();
    const fallbackScopedLive = new Map<string, LiveSnapshotItem>();
    const getScopedLive = async (scopeKey: string): Promise<LiveSnapshotItem | null> => {
        if (store.getScopedLiveItem) return store.getScopedLiveItem(scopeKey);
        return fallbackScopedLive.get(scopeKey) ?? null;
    };
    const setScopedLive = async (scopeKey: string, item: LiveSnapshotItem): Promise<void> => {
        if (store.setScopedLiveItem) {
            await store.setScopedLiveItem(scopeKey, item);
            return;
        }
        fallbackScopedLive.delete(scopeKey);
        fallbackScopedLive.set(scopeKey, item);
        if (fallbackScopedLive.size > 2000) {
            const oldest = fallbackScopedLive.keys().next().value;
            if (oldest !== undefined) fallbackScopedLive.delete(oldest);
        }
    };
    const actionHandlers = new Map<string, Set<ActionHandler>>();
    const rpcPending: Record<string, unknown>[] = [];
    const mcpSubscriptions = new Set<string>();
    const aguiAdapters = new Map<string, AguiAdapter>();
    const telemetry = config.telemetry ?? createSduiTelemetry({ enabled: config.enableTelemetry === true });
    const auditLog = createTransparencyLog();

    const resolveUser = async (
        req: Request,
    ): Promise<{ ok: true; user: SduiUserPrincipal | null } | { ok: false; res: Response }> => {
        if (!config.authenticateUser) {
            if (config.requireUserAuth) {
                return {
                    ok: false,
                    res: jsonRes(req, 401, { ok: false, error: "autenticación de usuario requerida" }),
                };
            }
            return { ok: true, user: null };
        }
        const user = await config.authenticateUser(req);
        if (!user && config.requireUserAuth) {
            return {
                ok: false,
                res: jsonRes(req, 401, { ok: false, error: "usuario no autenticado" }),
            };
        }
        return { ok: true, user };
    };

    const broadcast = (
        payload: Record<string, unknown>,
        id?: number,
        targetScope?: SduiSessionScope,
    ): void => {
        const prefix = id !== undefined ? `id: ${id}\n` : "";
        const chunk = encoder.encode(`${prefix}data: ${JSON.stringify(payload)}\n\n`);
        for (const sub of sseControllers) {
            if (!scopeMatches(targetScope, sub.scope)) continue;
            try {
                sub.controller.enqueue(chunk);
            } catch {
                sseControllers.delete(sub);
            }
        }
    };

    const corsHeadersFor = (req: Request): Record<string, string> => {
        const origin = req.headers.get("origin");
        const base: Record<string, string> = {
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers":
                "content-type, if-none-match, authorization, signature, signature-input, content-digest, last-event-id",
        };
        if (config.corsOrigins === "*") {
            return { ...base, "access-control-allow-origin": "*" };
        }
        if (Array.isArray(config.corsOrigins)) {
            if (origin && config.corsOrigins.includes(origin)) {
                return { ...base, "access-control-allow-origin": origin, vary: "Origin" };
            }
            return base;
        }
        return base;
    };

    const jsonRes = (req: Request, status: number, body: unknown): Response =>
        new Response(JSON.stringify(body), {
            status,
            headers: {
                ...corsHeadersFor(req),
                "content-type": "application/json; charset=utf-8",
            },
        });

    const hasAuth = Boolean(config.authToken) ||
        (config.publishPublishers !== undefined &&
            Object.keys(config.publishPublishers).length > 0);

    const checkControlPlaneAuth = async (
        req: Request,
        rawBody: string,
        pathname: string,
    ): Promise<{ ok: boolean; error?: string }> => {
        if (!hasAuth) return { ok: true };
        const authHdr = req.headers.get("authorization") ?? "";
        if (config.authToken && authHdr.startsWith("Bearer ")) {
            if (constantTimeEqual(authHdr.slice(7).trim(), config.authToken)) {
                return { ok: true };
            }
        }
        if (config.publishPublishers &&
            req.headers.get("signature-input") &&
            req.headers.get("signature")) {
            const headersObj: Record<string, string> = {};
            req.headers.forEach((v, k) => { headersObj[k] = v; });
            const r = await verifyRfc9421Request(
                {
                    method: req.method,
                    path: pathname,
                    authority: req.headers.get("host") ?? undefined,
                    body: rawBody,
                    headers: headersObj,
                },
                verify,
                config.publishPublishers,
            );
            if (r.ok) return { ok: true };
            return { ok: false, error: r.error ?? "RFC 9421 inválido" };
        }
        return { ok: false, error: "autenticación Control Plane requerida (Bearer o RFC 9421)" };
    };

    const readBodyText = async (
        req: Request,
        limit: number,
    ): Promise<{ ok: true; text: string } | { ok: false; status: number; body: unknown }> => {
        const tooLarge = () => ({
            ok: false as const,
            status: 413,
            body: {
                ok: false,
                diagnostics: [{
                    rule: "sdui.gateway.body_too_large",
                    class: "schema",
                    severity: "error",
                    message: `body supera el límite de ${limit} bytes`,
                }],
            },
        });
        const clHeader = req.headers.get("content-length");
        if (clHeader !== null) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > limit) return tooLarge();
        }
        if (req.body && typeof req.body.getReader === "function") {
            const reader = req.body.getReader();
            const chunks: Uint8Array[] = [];
            let total = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value) {
                        total += value.byteLength;
                        if (total > limit) {
                            await reader.cancel();
                            return tooLarge();
                        }
                        chunks.push(value);
                    }
                }
            } catch {
                return tooLarge();
            }
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) {
                merged.set(c, off);
                off += c.byteLength;
            }
            return { ok: true, text: new TextDecoder().decode(merged) };
        }
        const text = await req.text();
        if (encoder.encode(text).length > limit) return tooLarge();
        return { ok: true, text };
    };

    const verifyExpected = async (payload: string, sig: Parameters<VerifyFn>[1]) => {
        const ks = await store.getKeyset();
        if (ks && Array.isArray(ks.keys) && ks.keys.length > 0) {
            const now = Date.now();
            const revoked = new Set(ks.revokedKids ?? []);
            const inKeyset = ks.keys.some((entry) =>
                !revoked.has(entry.kid) &&
                (!sig.kid || entry.kid === sig.kid) &&
                entry.key === sig.key &&
                (entry.notBefore === undefined || now >= entry.notBefore) &&
                (entry.notAfter === undefined || now <= entry.notAfter));
            if (inKeyset) return await verify(payload, sig);
            if (!expectedPub || sig.key !== expectedPub || (sig.kid && revoked.has(sig.kid))) {
                return false;
            }
        } else if (expectedPub && sig.key !== expectedPub) {
            return false;
        }
        return await verify(payload, sig);
    };

    const acceptSduiPublish = async (
        docName: string,
        env: SduiEnvelope,
        reqManifest?: SduiManifest,
        scope?: SduiSessionScope,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
        if (config.appId && env.aud !== config.appId) {
            return {
                status: 400,
                body: {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.ctx.aud", class: "intent-auth", severity: "error",
                        message: `aud="${String(env.aud)}" !== esperado "${config.appId}"`,
                    }],
                },
            };
        }
        if (env.docId !== undefined && env.docId !== docName) {
            return {
                status: 400,
                body: {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.ctx.doc", class: "intent-auth", severity: "error",
                        message: `docId="${env.docId}" !== doc="${docName}"`,
                    }],
                },
            };
        }
        const seqFloor = await store.getSeqFloor();
        if (typeof env.seq === "number") {
            if (env.seq < seqFloor) {
                return {
                    status: 409,
                    body: {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.env.rollback",
                            class: "intent-auth",
                            severity: "error",
                            message: `seq ${env.seq} < seqFloor ${seqFloor}`,
                        }],
                    },
                };
            }
        }
        const val = validateEnvelope(env, {
            manifest: config.manifest ?? reqManifest,
            requireSig,
        });
        if (!val.ok) {
            return { status: 400, body: { ok: false, diagnostics: val.diagnostics } };
        }
        if (requireSig) {
            const v = await verifyEnvelopeSignature(env, verifyExpected);
            if (!v.ok) {
                return { status: 400, body: { ok: false, diagnostics: v.diagnostics } };
            }
        }
        if (typeof env.seq === "number") {
            await store.setSeqFloor(env.seq + 1);
        }
        const fHash = envelopeHash(env);
        await store.addKnownFrameHash(fHash);
        const storageDocKey = formatScopeKey(scope, docName);
        await store.setDoc(storageDocKey, env);
        const rev = (await store.getRev()) + 1;
        await store.setRev(rev);
        const item = {
            rev,
            kind: "sdui" as const,
            doc: docName,
            envelope: env,
            frameHash: fHash,
            updatedAt: Date.now(),
        };
        if (scope && (scope.userId || scope.tenantId)) {
            await setScopedLive(formatScopeKey(scope, "*"), item);
        } else {
            await store.setLiveItem(item);
        }
        broadcast({ ...item, epoch, changed: true }, rev, scope);
        return {
            status: 200,
            body: {
                ok: true,
                rev,
                kind: "sdui",
                doc: docName,
                seq: env.seq ?? null,
                frameHash: fHash,
                signed: Boolean(env.sig),
                diagnostics: val.diagnostics,
            },
        };
    };

    const acceptA2uiPublish = async (
        frame: SignedA2uiFrame,
        reqManifest?: SduiManifest,
        scope?: SduiSessionScope,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
        if (!Array.isArray(frame.messages) || frame.messages.length === 0) {
            return {
                status: 400,
                body: {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.a2ui.messages", class: "schema", severity: "error",
                        message: "messages[] requerido para kind=a2ui",
                    }],
                },
            };
        }
        const surfaceId = inferA2uiSurfaceId(frame.messages, frame.surfaceId) ?? "agente";
        const storageSid = formatScopeKey(scope, surfaceId);
        const append = frame.append === true;
        const prevHist = append ? await store.getA2uiHistory(storageSid) : [];

        const scratch = createA2uiRenderer();
        for (const bm of prevHist) scratch.apply(bm);
        const applyDiags = frame.messages.flatMap((m) => scratch.apply(m));
        const diags = [...applyDiags, ...scratch.envelopeDiagnostics(surfaceId)];
        const env = scratch.envelope(surfaceId);
        if (env) {
            const v = validateEnvelope(env, {
                manifest: config.manifest ?? reqManifest ?? DEFAULT_A2UI_MANIFEST,
            });
            diags.push(...v.diagnostics);
        }
        if (diags.some((d) => d.severity === "error")) {
            return { status: 400, body: { ok: false, diagnostics: diags } };
        }
        if (config.appId && frame.aud !== config.appId) {
            return {
                status: 400,
                body: {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.ctx.aud", class: "intent-auth", severity: "error",
                        message: `aud="${String(frame.aud)}" !== esperado "${config.appId}"`,
                    }],
                },
            };
        }
        const seqFloor = await store.getSeqFloor();
        if (typeof frame.seq === "number" && frame.seq < seqFloor) {
            return {
                status: 409,
                body: {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.env.rollback", class: "intent-auth", severity: "error",
                        message: `seq ${frame.seq} < seqFloor ${seqFloor}`,
                    }],
                },
            };
        }
        const ver = frame.a2ui ?? A2UI_WIRE_VERSION;
        if (ver >= 2 && append && frame.prevHash !== undefined) {
            const wantPrev = await store.getA2uiLastHash(storageSid);
            if (wantPrev !== null && frame.prevHash !== wantPrev) {
                return {
                    status: 409,
                    body: {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.a2ui.chain_broken",
                            class: "intent-auth",
                            severity: "error",
                            message: `prevHash="${String(frame.prevHash)}" !== "${wantPrev}"`,
                        }],
                    },
                };
            }
        }
        if (requireSig) {
            const v = await verifyA2uiSignature(frame, verifyExpected);
            if (!v.ok) {
                return { status: 400, body: { ok: false, diagnostics: v.diagnostics } };
            }
        }
        if (typeof frame.seq === "number") {
            await store.setSeqFloor(frame.seq + 1);
        }
        const snapshotMessages = [...prevHist, ...frame.messages];
        await store.setA2uiHistory(storageSid, snapshotMessages);
        const fHash = a2uiFrameHash(frame);
        await store.setA2uiLastHash(storageSid, fHash);
        await store.addKnownFrameHash(fHash);
        const rev = (await store.getRev()) + 1;
        await store.setRev(rev);
        const prevFrames = append ? await store.getA2uiFrames(storageSid) : [];
        await store.setA2uiFrames(storageSid, [...prevFrames, { rev, frame }]);
        const item = {
            rev,
            kind: "a2ui" as const,
            a2ui: ver,
            surfaceId,
            append,
            messages: frame.messages,
            snapshotMessages,
            seq: frame.seq ?? null,
            frameHash: fHash,
            frame,
            updatedAt: Date.now(),
        };
        if (scope && (scope.userId || scope.tenantId)) {
            await setScopedLive(formatScopeKey(scope, "*"), item);
        } else {
            await store.setLiveItem(item);
        }
        broadcast({ ...item, epoch, frames: [frame], changed: true }, rev, scope);
        return {
            status: 200,
            body: {
                ok: true,
                rev,
                seq: frame.seq ?? null,
                frameHash: fHash,
                signed: Boolean(frame.sig),
                kind: "a2ui",
                surfaceId,
                diagnostics: diags,
            },
        };
    };

    const handleFetch = async (req: Request): Promise<Response> => {
        if (req.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeadersFor(req) });
        }
        const url = new URL(req.url);
        const pathname = url.pathname;

        if (req.method === "GET" && (pathname === "/" || pathname === "/health")) {
            return jsonRes(req, 200, {
                ok: true,
                gatewayVersion: SDUI_GATEWAY_VERSION,
                rev: await store.getRev(),
                seqFloor: await store.getSeqFloor(),
                epoch,
                aud: config.appId ?? null,
                dataPlaneOnly: Boolean(config.dataPlaneOnly),
            });
        }

        if (req.method === "GET" && pathname === "/keyset.json") {
            const ks = await store.getKeyset();
            if (!ks) return jsonRes(req, 404, { ok: false, error: "keyset no configurado" });
            return jsonRes(req, 200, ks);
        }

        if (req.method === "POST" && pathname === "/session") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const rb = await readBodyText(req, 16 * 1024);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            let body: { sessionId?: unknown; devicePubKey?: unknown };
            try { body = rb.text ? JSON.parse(rb.text) : {}; } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            if (typeof body.sessionId !== "string" || body.sessionId.length < 4 ||
                typeof body.devicePubKey !== "string" || body.devicePubKey.length < 32) {
                return jsonRes(req, 400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.session.shape", class: "schema", severity: "error",
                        message: "POST /session exige {sessionId, devicePubKey}",
                    }],
                });
            }
            const existing = await store.getSessionPubKey(body.sessionId);
            if (existing !== null && existing !== body.devicePubKey) {
                return jsonRes(req, 409, {
                    ok: false,
                    error: "sessionId ya registrado con otra devicePubKey",
                });
            }
            await store.setSessionPubKey(body.sessionId, body.devicePubKey);
            return jsonRes(req, 200, { ok: true, sessionId: body.sessionId });
        }

        if (req.method === "GET" && pathname === "/poll") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const userScope = principalToScope(u.user);
            const rev = await store.getRev();
            const qSid = url.searchParams.get("surfaceId");
            if (qSid) {
                if (!DOC_ID_RE.test(qSid)) {
                    return jsonRes(req, 400, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.gateway.surfaceId", class: "schema", severity: "error",
                            message: "surfaceId inválido",
                        }],
                    });
                }
                const scopedKey = userScope ? formatScopeKey(userScope, qSid) : null;
                let hist = scopedKey ? await store.getA2uiHistory(scopedKey) : [];
                let resolvedKey = scopedKey ?? qSid;
                if (hist.length === 0) {
                    hist = await store.getA2uiHistory(qSid);
                    resolvedKey = qSid;
                }
                if (hist.length > 0) {
                    const flist = await store.getA2uiFrames(resolvedKey);
                    return jsonRes(req, 200, {
                        rev,
                        epoch,
                        changed: true,
                        kind: "a2ui",
                        surfaceId: qSid,
                        append: false,
                        messages: hist,
                        snapshotMessages: hist,
                        frames: flist.map((x) => x.frame),
                    });
                }
            }
            const rawSince = Number(url.searchParams.get("since") ?? "0");
            const since = Number.isFinite(rawSince) && rawSince >= 0 ? rawSince : 0;
            const clientEpoch = url.searchParams.get("epoch") ?? "";
            const regressed = rawSince > rev ||
                (clientEpoch.length > 0 && clientEpoch !== epoch);
            const scopedLive = userScope ? await getScopedLive(formatScopeKey(userScope, "*")) : null;
            const liveItem = scopedLive ?? await store.getLiveItem();
            const liveStorageSid = liveItem?.kind === "a2ui"
                ? (scopedLive && userScope ? formatScopeKey(userScope, liveItem.surfaceId) : liveItem.surfaceId)
                : "";
            if ((rev > since || regressed) && liveItem) {
                if (liveItem.kind === "a2ui") {
                    const flist = await store.getA2uiFrames(liveStorageSid);
                    const full = since === 0 || regressed ||
                        (flist.length > 0 && since < flist[0].rev);
                    const picked = full
                        ? flist.map((x) => x.frame)
                        : flist.filter((x) => x.rev > since).map((x) => x.frame);
                    const framesOut = picked.length > 0 ? picked : [liveItem.frame];
                    const mergedMsgs = full
                        ? liveItem.snapshotMessages
                        : framesOut.flatMap((f) => f.messages);
                    const isAppend = !full && framesOut.length > 0 &&
                        framesOut.every((f) => f.append === true);
                    return jsonRes(req, 200, {
                        ...liveItem,
                        rev,
                        epoch,
                        reset: regressed,
                        changed: true,
                        append: isAppend,
                        messages: mergedMsgs,
                        frames: framesOut,
                    });
                }
                return jsonRes(req, 200, {
                    ...liveItem,
                    rev,
                    epoch,
                    reset: regressed,
                    changed: true,
                });
            }
            return jsonRes(req, 200, {
                rev,
                epoch,
                ...(regressed ? { reset: true } : {}),
                changed: false,
            });
        }

        if (req.method === "GET" && pathname === "/stream") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const userScope = principalToScope(u.user);
            const rev = await store.getRev();
            const scopedLive = userScope ? await getScopedLive(formatScopeKey(userScope, "*")) : null;
            const liveItem = scopedLive ?? await store.getLiveItem();
            const liveStorageSid = liveItem?.kind === "a2ui"
                ? (scopedLive && userScope ? formatScopeKey(userScope, liveItem.surfaceId) : liveItem.surfaceId)
                : "";
            const initialFrames = liveItem?.kind === "a2ui"
                ? (await store.getA2uiFrames(liveStorageSid)).map((x) => x.frame)
                : [];
            const initial = liveItem
                ? {
                    ...liveItem,
                    rev,
                    epoch,
                    changed: true,
                    ...(liveItem.kind === "a2ui"
                        ? {
                            append: false,
                            messages: liveItem.snapshotMessages,
                            frames: initialFrames.length > 0 ? initialFrames : [liveItem.frame],
                        }
                        : {}),
                }
                : { rev, epoch, changed: false };
            let subRef: SseSubscriber | null = null;
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    subRef = { controller, ...(userScope ? { scope: userScope } : {}) };
                    sseControllers.add(subRef);
                    controller.enqueue(encoder.encode(`id: ${rev}\ndata: ${JSON.stringify(initial)}\n\n`));
                },
                cancel() {
                    if (subRef) sseControllers.delete(subRef);
                },
            });
            return new Response(stream, {
                status: 200,
                headers: {
                    ...corsHeadersFor(req),
                    "content-type": "text/event-stream; charset=utf-8",
                    "cache-control": "no-cache, no-transform",
                },
            });
        }

        if (req.method === "POST" && pathname === "/action") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const rb = await readBodyText(req, maxActionBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            let act: Record<string, unknown>;
            try { act = rb.text ? JSON.parse(rb.text) : {}; } catch {
                return jsonRes(req, 400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema", severity: "error",
                        message: "body no es JSON",
                    }],
                });
            }
            const validKind = act && typeof act === "object" && !Array.isArray(act) &&
                typeof act.kind === "string" && ACTION_KIND_RE.test(act.kind);
            const validPlatform = act?.platform === undefined ||
                (typeof act.platform === "string" && act.platform.length <= 32);
            const validPayload = act?.payload === undefined ||
                (act.payload !== null && typeof act.payload === "object" &&
                    !Array.isArray(act.payload));
            if (!validKind || !validPlatform || !validPayload) {
                return jsonRes(req, 400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.action", class: "schema", severity: "error",
                        message: "action exige {kind:string, platform?:string, payload?:object}",
                    }],
                });
            }
            let popVerified = false;
            let isolated: IsolatedActionForAgent | undefined;
            if (config.requireActionPop || act.clientSig !== undefined) {
                const sid = typeof act.sessionId === "string" ? act.sessionId : "";
                const regPub = sid ? await store.getSessionPubKey(sid) : null;
                if (config.requireActionPop && !regPub) {
                    return jsonRes(req, 401, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.action.session_unknown",
                            class: "intent-auth",
                            severity: "error",
                            message: "sesión no registrada en POST /session",
                        }],
                    });
                }
                const lastSeq = sid ? await store.getSessionActionSeq(sid) : null;
                const knownCount = await store.knownFrameHashCount();
                const frameHash = typeof act.frameHash === "string" ? act.frameHash : "";
                const knownSet = knownCount > 0 && await store.hasKnownFrameHash(frameHash)
                    ? new Set([frameHash])
                    : (knownCount > 0 ? new Set<string>() : undefined);
                const nonce = typeof act.nonce === "string" ? act.nonce : "";
                const seenNonces = nonce && await store.hasNonce(nonce)
                    ? new Set([nonce]) : new Set<string>();
                const v = await verifySignedAction(
                    act as unknown as SignedClientAction,
                    verify,
                    {
                        ...(regPub ? { sessionPubKey: regPub } : {}),
                        ...(knownSet ? { knownFrameHashes: knownSet } : {}),
                        ...(lastSeq !== null ? { lastActionSeq: lastSeq } : {}),
                        seenNonces,
                    },
                );
                if (!v.ok) {
                    return jsonRes(req, 401, { ok: false, diagnostics: v.diagnostics });
                }
                popVerified = true;
                if (sid && typeof act.actionSeq === "number") {
                    await store.setSessionActionSeq(sid, act.actionSeq);
                }
                if (nonce) await store.recordNonce(nonce);
                isolated = isolateUntrustedActionData(act as unknown as SignedClientAction);
            } else if (Array.isArray(act.untrustedInputPaths) && act.untrustedInputPaths.length > 0) {
                isolated = isolateUntrustedActionData({
                    version: 1,
                    sessionId: typeof act.sessionId === "string" ? act.sessionId : "anon",
                    surfaceId: typeof act.surfaceId === "string" ? act.surfaceId : "default",
                    frameHash: typeof act.frameHash === "string" ? act.frameHash : "",
                    actionSeq: typeof act.actionSeq === "number" ? act.actionSeq : 1,
                    nonce: typeof act.nonce === "string" ? act.nonce : "00000000",
                    ts: Date.now(),
                    kind: act.kind as string,
                    platform: act.platform as string | undefined,
                    payload: act.payload as Record<string, unknown> | undefined,
                    untrustedInputPaths: act.untrustedInputPaths as string[],
                });
            }
            const entry: StoredActionEntry = {
                ts: Date.now(),
                kind: act.kind as string,
                popVerified,
                ...(act.platform !== undefined ? { platform: act.platform as string } : {}),
                ...(act.payload !== undefined ? { payload: act.payload as Record<string, unknown> } : {}),
                ...(isolated ? { isolated } : {}),
                ...(u.user ? { user: u.user } : {}),
            };
            const count = await store.pushAction(entry);
            const handlers = [
                ...(actionHandlers.get(entry.kind) ?? []),
                ...(actionHandlers.get("*") ?? []),
            ];
            for (const fn of handlers) {
                await fn({ action: entry, isolated, user: u.user });
            }
            return jsonRes(req, 200, { ok: true, popVerified, count });
        }

        if (req.method === "POST" && pathname === "/serve") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const userScope = principalToScope(u.user);
            const rb = await readBodyText(req, maxBodyBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            let req0: {
                doc?: string;
                envelope?: SduiEnvelope;
                etag?: string;
                profile?: SduiProfile;
            };
            try { req0 = rb.text ? JSON.parse(rb.text) : {}; } catch {
                return jsonRes(req, 400, {
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema", severity: "error",
                        message: "body no es JSON",
                    }],
                });
            }
            let env = req0.envelope ?? null;
            if (!env && typeof req0.doc === "string" && DOC_ID_RE.test(req0.doc)) {
                if (userScope) {
                    env = await store.getDoc(formatScopeKey(userScope, req0.doc));
                }
                if (!env) {
                    env = await store.getDoc(req0.doc);
                }
            }
            if (!env) {
                return jsonRes(req, 400, {
                    diagnostics: [{
                        rule: "sdui.gateway.doc", class: "schema", severity: "error",
                        message: `doc "${String(req0.doc)}" no encontrado`,
                    }],
                });
            }
            if (typeof env.etag === "string" && req0.etag === env.etag) {
                return new Response(null, { status: 304, headers: corsHeadersFor(req) });
            }
            if (!req0.profile?.platform) {
                return jsonRes(req, 400, {
                    diagnostics: [{
                        rule: "sdui.gateway.profile", class: "schema", severity: "error",
                        message: "profile.platform requerido",
                    }],
                });
            }
            if (requireSig) {
                const v = await verifyEnvelopeSignature(env, verifyExpected);
                if (!v.ok) return jsonRes(req, 400, { diagnostics: v.diagnostics });
            }
            try {
                const r = serveEnvelope(env, req0.profile, {
                    manifest: config.manifest,
                    requireSig,
                });
                return jsonRes(req, 200, {
                    ...(r.mode === "live"
                        ? { mode: "live", envelope: r.envelope }
                        : { mode: "static", document: r.document }),
                    diagnostics: r.diagnostics,
                });
            } catch (e) {
                const err = e as Error & { diagnostics?: unknown[] };
                return jsonRes(req, 409, {
                    diagnostics: err.diagnostics ?? [],
                    error: err.message,
                });
            }
        }

        // ─── Control Plane Routes ───
        if (pathname === "/publish" || pathname === "/actions" ||
            pathname === "/admin/keyset" || pathname === "/admin/epoch-reset" ||
            pathname === "/mcp") {
            if (config.dataPlaneOnly) {
                return jsonRes(req, 403, { ok: false, error: "Control Plane deshabilitado" });
            }
        }

        if (req.method === "GET" && pathname === "/actions") {
            const auth = await checkControlPlaneAuth(req, "", pathname + url.search);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            const clear = url.searchParams.get("clear") === "1";
            return jsonRes(req, 200, { actions: await store.listActions(clear) });
        }

        if (req.method === "POST" && pathname === "/admin/keyset") {
            const rb = await readBodyText(req, 256 * 1024);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            if (!rootPub) {
                return jsonRes(req, 400, { ok: false, error: "rootPublicKey no configurada" });
            }
            let ks: SignedKeyset;
            try { ks = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            const cur = await store.getKeyset();
            const v = await verifySignedKeyset(ks, verify, {
                rootKeys: [rootPub],
                ...(config.appId ? { expectedAud: config.appId } : {}),
                ...(cur ? { lastKeysetVersion: cur.keysetVersion } : {}),
            });
            if (!v.ok) return jsonRes(req, 400, { ok: false, diagnostics: v.diagnostics });
            await store.setKeyset(ks);
            return jsonRes(req, 200, { ok: true, keysetVersion: ks.keysetVersion });
        }

        if (req.method === "POST" && pathname === "/admin/epoch-reset") {
            const rb = await readBodyText(req, 64 * 1024);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            if (!rootPub) {
                return jsonRes(req, 400, { ok: false, error: "rootPublicKey no configurada" });
            }
            let resetObj: SignedEpochReset;
            try { resetObj = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            const prev = await store.getLastEpochReset();
            const v = await verifySignedEpochReset(resetObj, verify, {
                rootKeys: [rootPub],
                ...(config.appId ? { expectedAud: config.appId } : {}),
                currentEpochSeq: prev?.epochSeq ?? 0,
            });
            if (!v.ok) return jsonRes(req, 400, { ok: false, diagnostics: v.diagnostics });
            await store.setLastEpochReset(resetObj);
            await store.setSeqFloor(resetObj.newSeqFloor);
            const rev = (await store.getRev()) + 1;
            await store.setRev(rev);
            broadcast({
                kind: "epoch-reset",
                epochReset: resetObj,
                rev,
                epoch,
                changed: true,
            }, rev);
            return jsonRes(req, 200, {
                ok: true,
                rev,
                epochSeq: resetObj.epochSeq,
                seqFloor: resetObj.newSeqFloor,
            });
        }

        if (req.method === "POST" && pathname === "/publish") {
            const rb = await readBodyText(req, maxBodyBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) {
                return jsonRes(req, 401, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.auth", class: "intent-auth", severity: "error",
                        message: auth.error,
                    }],
                });
            }
            let pub: Record<string, unknown>;
            try { pub = rb.text ? JSON.parse(rb.text) : {}; } catch {
                return jsonRes(req, 400, {
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema", severity: "error",
                        message: "body no es JSON",
                    }],
                });
            }
            const rawScope = pub.scope && typeof pub.scope === "object"
                ? (pub.scope as SduiSessionScope)
                : (typeof pub.targetUserId === "string" || typeof pub.targetTenantId === "string"
                    ? {
                        ...(typeof pub.targetUserId === "string" ? { userId: pub.targetUserId } : {}),
                        ...(typeof pub.targetTenantId === "string" ? { tenantId: pub.targetTenantId } : {}),
                    }
                    : undefined);
            const kind = pub.kind ?? (Array.isArray(pub.messages) ? "a2ui" : "sdui");
            if (kind === "a2ui") {
                const rawSid = typeof pub.surfaceId === "string" ? pub.surfaceId : "agente";
                if (!DOC_ID_RE.test(rawSid)) {
                    return jsonRes(req, 400, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.gateway.surfaceId", class: "schema", severity: "error",
                            message: "surfaceId inválido",
                        }],
                    });
                }
                const frame: SignedA2uiFrame = {
                    a2ui: typeof pub.a2ui === "number" ? pub.a2ui : A2UI_WIRE_VERSION,
                    surfaceId: rawSid,
                    append: pub.append === true,
                    messages: Array.isArray(pub.messages) ? pub.messages : [],
                    ...(typeof pub.aud === "string" ? { aud: pub.aud } : {}),
                    ...(typeof pub.tenant === "string" ? { tenant: pub.tenant } : {}),
                    ...(typeof pub.sessionId === "string" ? { sessionId: pub.sessionId } : {}),
                    ...(typeof pub.seq === "number" ? { seq: pub.seq } : {}),
                    ...(typeof pub.notBefore === "number" ? { notBefore: pub.notBefore } : {}),
                    ...(typeof pub.notAfter === "number" ? { notAfter: pub.notAfter } : {}),
                    ...(pub.prevHash !== undefined ? { prevHash: pub.prevHash as string | null } : {}),
                    ...(typeof pub.snapshotHash === "string" ? { snapshotHash: pub.snapshotHash } : {}),
                    ...(pub.sig ? { sig: pub.sig as SignedA2uiFrame["sig"] } : {}),
                };
                const res = await acceptA2uiPublish(frame, pub.manifest as SduiManifest | undefined, rawScope);
                return jsonRes(req, res.status, res.body);
            }
            const docName = typeof pub.doc === "string" && DOC_ID_RE.test(pub.doc)
                ? pub.doc : "home";
            const env = pub.envelope as SduiEnvelope | undefined;
            if (!env || typeof env !== "object") {
                return jsonRes(req, 400, {
                    diagnostics: [{
                        rule: "sdui.gateway.envelope", class: "schema", severity: "error",
                        message: "envelope requerido para kind=sdui",
                    }],
                });
            }
            const res = await acceptSduiPublish(docName, env, pub.manifest as SduiManifest | undefined, rawScope);
            return jsonRes(req, res.status, res.body);
        }

        // ─── Bidirectional RPC A2UI v1.0 (ADR-0234 §A3) ───
        if (req.method === "POST" && pathname === "/rpc/agent") {
            const u = await resolveUser(req);
            if (!u.ok) return u.res;
            const userScope = principalToScope(u.user);
            const rb = await readBodyText(req, maxActionBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            let call: Record<string, unknown>;
            try { call = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            if (typeof call.callId !== "string" || !call.callId) {
                return jsonRes(req, 400, { ok: false, error: "callId requerido" });
            }
            if (config.requireActionPop) {
                const sid = typeof call.sessionId === "string" ? call.sessionId : "";
                const regPub = sid ? await store.getSessionPubKey(sid) : null;
                if (!regPub || !call.clientSig) {
                    return jsonRes(req, 401, { ok: false, error: "autenticación PoP requerida en /rpc/agent" });
                }
            }
            const entry = { ts: Date.now(), ...call, ...(u.user ? { user: u.user } : {}) };
            rpcPending.push(entry);
            if (rpcPending.length > 100) rpcPending.shift();
            if (mcpSubscriptions.has("elur://actions/recent")) {
                broadcast({
                    jsonrpc: "2.0",
                    method: "notifications/resources/updated",
                    params: { uri: "elur://actions/recent" },
                }, undefined, userScope);
            }
            return jsonRes(req, 200, { ok: true, callId: call.callId });
        }

        if (req.method === "POST" && pathname === "/rpc/response") {
            if (config.dataPlaneOnly) {
                return jsonRes(req, 403, { ok: false, error: "Control Plane deshabilitado" });
            }
            const rb = await readBodyText(req, maxActionBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            let msg: Record<string, unknown>;
            try { msg = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            const rev = (await store.getRev()) + 1;
            await store.setRev(rev);
            broadcast({ kind: "a2ui.rpc", rev, epoch, changed: true, message: msg }, rev);
            return jsonRes(req, 200, { ok: true, rev });
        }

        if (req.method === "POST" && pathname === "/mcp") {
            const rb = await readBodyText(req, maxBodyBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
            try { msg = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, {
                    jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" },
                });
            }
            if (msg.method === "initialize") {
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        protocolVersion: "2025-03-26",
                        serverInfo: { name: "@elurjs/sdui-server", version: String(SDUI_VERSION) },
                        capabilities: {
                            tools: {},
                            resources: { subscribe: true },
                            prompts: {},
                        },
                    },
                });
            }
            if (msg.method === "ping") {
                return jsonRes(req, 200, { jsonrpc: "2.0", id: msg.id ?? null, result: {} });
            }
            if (msg.method === "resources/list") {
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        resources: [
                            { uri: "elur://catalog", name: "Catálogo Elur SDUI/A2UI", mimeType: "application/json" },
                            { uri: "elur://surfaces", name: "Superficies activas", mimeType: "application/json" },
                            { uri: "elur://actions/recent", name: "Acciones y RPC recientes del cliente", mimeType: "application/json" },
                        ],
                    },
                });
            }
            if (msg.method === "resources/subscribe") {
                const uri = String(msg.params?.uri ?? "");
                if (uri) mcpSubscriptions.add(uri);
                return jsonRes(req, 200, { jsonrpc: "2.0", id: msg.id ?? null, result: { subscribed: uri } });
            }
            if (msg.method === "resources/read") {
                const uri = String(msg.params?.uri ?? "");
                let contentObj: unknown = null;
                if (uri === "elur://catalog") {
                    contentObj = {
                        sdui: SDUI_VERSION,
                        a2uiWire: A2UI_WIRE_VERSION,
                        a2uiComponents: [...A2UI_COMPONENTS],
                        standardPermissions: [...STANDARD_PERMISSIONS],
                        lifecycleHooks: ["onMount", "onFocus"],
                        features: ["action.mutation", "action.requiresPermission", "action.permission", "requestPermission"],
                    };
                } else if (uri === "elur://surfaces") {
                    contentObj = { rev: await store.getRev(), liveItem: await store.getLiveItem() };
                } else if (uri === "elur://actions/recent") {
                    contentObj = { actions: await store.listActions(false), rpcCalls: rpcPending };
                }
                if (contentObj === null) {
                    return jsonRes(req, 200, {
                        jsonrpc: "2.0", id: msg.id ?? null,
                        error: { code: -32002, message: `recurso desconocido: ${uri}` },
                    });
                }
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(contentObj) }],
                    },
                });
            }
            if (msg.method === "prompts/list") {
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        prompts: [
                            { name: "design_screen", description: "Diseña una superficie A2UI v1.0 responsive y accesible" },
                            { name: "build_form", description: "Construye un formulario A2UI v1.0 con @checks y bindings" },
                            { name: "patch_data", description: "Emite un parche O(1) updateDataModel sin remount" },
                        ],
                    },
                });
            }
            if (msg.method === "prompts/get") {
                const pname = String(msg.params?.name ?? "");
                const text = pname === "build_form"
                    ? "Usa A2UI v1.0 con @path en TextField/CheckBox/Slider y valida con @checks ({valid,code,severity,message})."
                    : pname === "patch_data"
                        ? "Emite exclusivamente updateDataModel con append:true y prevHash encadenado para actualizaciones O(1)."
                        : "Genera una lista plana A2UI v1.0 usando sdui_schema (camelCase en style, targets táctiles >=44px, valida con sdui_simulate).";
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        messages: [{ role: "user", content: { type: "text", text } }],
                    },
                });
            }
            if (msg.method === "tools/list") {
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: {
                        tools: [
                            { name: "sdui_catalog", description: "Catálogo normativo SDUI/A2UI v2 + catálogos custom firmados (Elur Forma / responsive), permisos estándar, hooks de ciclo de vida y mutaciones", inputSchema: { type: "object", properties: {} } },
                            { name: "sdui_schema", description: "Compila gramática/Structured Output (json-schema|openai|anthropic|gemini|gbnf)", inputSchema: { type: "object", properties: { format: { type: "string" }, profile: { type: "string" }, version: { type: "string" }, components: { type: "array", items: { type: "string" } } } } },
                            { name: "sdui_validate", description: "Valida un SduiEnvelope v2 y devuelve diagnósticos", inputSchema: { type: "object", required: ["envelope"], properties: { envelope: { type: "object" } } } },
                            { name: "sdui_lower", description: "Baja un SduiEnvelope al IRDocument vigente", inputSchema: { type: "object", required: ["envelope"], properties: { envelope: { type: "object" } } } },
                            { name: "sdui_render", description: "Baja el envelope y calcula rects con el oráculo Taffy", inputSchema: { type: "object", required: ["envelope"], properties: { envelope: { type: "object" }, viewport: { type: "object", properties: { w: { type: "number" }, h: { type: "number" } } } } } },
                            { name: "sdui_inspect", description: "Inspecciona layout Taffy + contraste WCAG AA + diagnósticos de un SduiEnvelope en viewports", inputSchema: { type: "object", required: ["envelope"], properties: { envelope: { type: "object" }, viewport: { type: "object", properties: { w: { type: "number" }, h: { type: "number" } } } } } },
                            { name: "a2ui_inspect", description: "Inspecciona mensajes A2UI v1.0 (layout Taffy + WCAG AA + diagnósticos) antes de publicar", inputSchema: { type: "object", required: ["messages"], properties: { surfaceId: { type: "string" }, messages: { type: "array" }, viewport: { type: "object", properties: { w: { type: "number" }, h: { type: "number" } } } } } },
                            { name: "sdui_actions", description: "Lista acciones enviadas por clientes conectados", inputSchema: { type: "object", properties: { clear: { type: "boolean" } } } },
                            { name: "sdui_simulate", description: "Dry-run interactivo de eventos sintéticos sobre un envelope", inputSchema: { type: "object", required: ["envelope", "events"], properties: { envelope: { type: "object" }, events: { type: "array" } } } },
                            { name: "sdui_diff", description: "Compara un envelope propuesto contra el publicado", inputSchema: { type: "object", required: ["envelope"], properties: { doc: { type: "string" }, previous: { type: "object" }, envelope: { type: "object" } } } },
                            { name: "a2ui_call_renderer", description: "Envía callRendererFunction A2UI v1.0 al cliente", inputSchema: { type: "object", required: ["callId", "call"], properties: { surfaceId: { type: "string" }, callId: { type: "string" }, call: { type: "string" }, args: { type: "object" } } } },
                            { name: "a2ui_request_permission", description: "Empuja un frame firmado requestPermission al cliente en tiempo real", inputSchema: { type: "object", required: ["permission"], properties: { surfaceId: { type: "string" }, permission: { type: "string" }, mode: { type: "string", enum: ["request", "check"] }, statusPath: { type: "string" }, deniedMessage: { type: "string" }, onResultEvent: { type: "string" } } } },
                            { name: "sdui_publish", description: "Valida, firma con Ed25519 y publica un SduiEnvelope en vivo", inputSchema: { type: "object", required: ["envelope"], properties: { doc: { type: "string" }, envelope: { type: "object" } } } },
                            { name: "a2ui_publish", description: "Valida, firma con Ed25519 + hash-chain y publica mensajes A2UI v1.0 (superficie completa o parche O(1) con append:true)", inputSchema: { type: "object", required: ["messages"], properties: { surfaceId: { type: "string" }, append: { type: "boolean" }, messages: { type: "array" } } } },
                        ],
                    },
                });
            }
            if (msg.method === "tools/call") {
                const name = String(msg.params?.name ?? "");
                const a = (msg.params?.arguments ?? {}) as Record<string, unknown>;
                const replyTool = (data: unknown) => jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    result: { content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }] },
                });
                try {
                const inspectEnvelopeGeometry = (
                    env: SduiEnvelope,
                    vpArg?: unknown,
                ): {
                    ok: boolean;
                    engine: string;
                    viewports: Record<string, unknown>;
                    checks?: Record<string, unknown>;
                    diagnostics: Diagnostic[];
                } => {
                    const val = validateEnvelope(env);
                    if (!val.ok) {
                        return { ok: false, engine: config.oracle?.engine ?? "static", viewports: {}, diagnostics: val.diagnostics };
                    }
                    const vpObj = vpArg && typeof vpArg === "object"
                        ? (vpArg as { w?: unknown; h?: unknown })
                        : null;
                    const vps: Array<{ name: string; w: number; h: number }> =
                        vpObj && typeof vpObj.w === "number" && typeof vpObj.h === "number"
                            ? [{ name: `${vpObj.w}x${vpObj.h}`, w: vpObj.w, h: vpObj.h }]
                            : [
                                { name: "phone-390x844", w: 390, h: 844 },
                                { name: "tablet-768x1024", w: 768, h: 1024 },
                                { name: "desktop-1280x800", w: 1280, h: 800 },
                            ];
                    const mounted = mountEnvelope(env, {}, { mode: "static" });
                    const allDiags: Diagnostic[] = [...val.diagnostics, ...mounted.diagnostics];
                    const viewports: Record<string, unknown> = {};
                    const includeContentSize = config.oracle?.engine === "taffy";
                    for (const vp of vps) {
                        const input = irToOracleInput(mounted.document.root, mounted.signals, { w: vp.w, h: vp.h }, {
                            includeContentSize,
                        });
                        const vpDiags: Diagnostic[] = [...input.diags];
                        let rects: Record<string, { x: number; y: number; w: number; h: number; cw?: number; ch?: number }> = {};
                        if (config.oracle) {
                            rects = config.oracle.evalRects(input.lines.join("\n"));
                            vpDiags.push(...layoutRules(input.nodes, rects, { w: vp.w, h: vp.h }));
                            vpDiags.push(...a11yRules(input.nodes, rects, { viewportWidth: vp.w }));
                            vpDiags.push(...designRules(input.nodes, rects, { w: vp.w, h: vp.h }));
                        }
                        allDiags.push(...vpDiags);
                        const errs = vpDiags.filter((d) => d.severity === "error");
                        const warns = vpDiags.filter((d) => d.severity === "warn");
                        viewports[vp.name] = {
                            ok: errs.length === 0,
                            errors: errs.length,
                            warnings: warns.length,
                            nodeCount: input.nodes.length,
                            oracleEvaluated: Boolean(config.oracle),
                            diagnostics: vpDiags,
                        };
                    }
                    const primaryVp = vps[0] ?? { w: 390, h: 844 };
                    const extChecks = config.oracle
                        ? runExtendedOracleChecks(
                            mounted.document.root,
                            mounted.signals,
                            (prog) => config.oracle!.evalRects(prog),
                            { w: primaryVp.w, h: primaryVp.h },
                        )
                        : null;
                    const checks = extChecks
                        ? {
                            safeArea: { ok: extChecks.safeArea.ok, warnings: extChecks.safeArea.warnings },
                            fontScale135: { ok: extChecks.fontScale135.ok, warnings: extChecks.fontScale135.warnings },
                            rtlParity: { ok: extChecks.rtlParity.ok, warnings: extChecks.rtlParity.warnings },
                            design: {
                                score: computeDesignScore(allDiags),
                                infos: extChecks.design.infos,
                                warnings: extChecks.design.warnings,
                            },
                        }
                        : undefined;
                    return {
                        ok: allDiags.every((d) => d.severity !== "error"),
                        engine: config.oracle?.engine ?? "static",
                        viewports,
                        ...(checks ? { checks } : {}),
                        diagnostics: allDiags,
                    };
                };
                if (name === "sdui_catalog") {
                    const customCatalogManifests = config.catalogRegistry
                        ? config.catalogRegistry.listManifests()
                        : [];
                    const hasUniversalUi = customCatalogManifests.some((m) =>
                        m.catalogId.includes("universal-ui"),
                    );
                    return replyTool({
                        sduiVersion: SDUI_VERSION,
                        a2uiWireVersion: A2UI_WIRE_VERSION,
                        appId: config.appId ?? null,
                        signed: Boolean(config.signer),
                        oracleEngine: config.oracle?.engine ?? null,
                        a2uiComponents: [...A2UI_COMPONENTS],
                        customCatalogs: config.catalogRegistry ? config.catalogRegistry.supportedCatalogIds() : [],
                        customCatalogManifests,
                        designAdapterEnabled: Boolean(config.designAdapter),
                        designEngine: (hasUniversalUi || config.designAdapter)
                            ? {
                                name: "Elur Forma",
                                package: "@elurjs/universal-ui",
                                breakpoints: { compact: 600, medium: 840, expanded: 1040 },
                                responsiveComponents: [
                                    "ElurPage",
                                    "ElurGrid",
                                    "ElurSplit",
                                    "ElurStatGrid",
                                    "ElurNavigationShell",
                                    "ElurFormGrid",
                                ],
                            }
                            : null,
                        standardPermissions: [...STANDARD_PERMISSIONS],
                        lifecycleHooks: ["onMount", "onFocus"],
                        a2uiActionExtensions: ["event", "functionCall", "mutation", "requiresPermission", "permission", "module"],
                        a2uiMessageTypes: ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "requestPermission"],
                    });
                }
                if (name === "sdui_validate") {
                    return replyTool(validateEnvelope(a.envelope as SduiEnvelope));
                }
                if (name === "sdui_lower") {
                    const env = a.envelope as SduiEnvelope;
                    const val = validateEnvelope(env);
                    if (!val.ok) return replyTool({ ok: false, diagnostics: val.diagnostics });
                    const mounted = mountEnvelope(env, {}, { mode: "static" });
                    return replyTool({ ok: true, document: mounted.document, diagnostics: mounted.diagnostics });
                }
                if (name === "sdui_render") {
                    const env = a.envelope as SduiEnvelope;
                    const val = validateEnvelope(env);
                    if (!val.ok) return replyTool({ ok: false, diagnostics: val.diagnostics });
                    const vpObj = a.viewport && typeof a.viewport === "object"
                        ? (a.viewport as { w?: unknown; h?: unknown }) : null;
                    const w = typeof vpObj?.w === "number" ? vpObj.w : 390;
                    const h = typeof vpObj?.h === "number" ? vpObj.h : 844;
                    const mounted = mountEnvelope(env, {}, { mode: "static" });
                    const input = irToOracleInput(mounted.document.root, mounted.signals, { w, h });
                    const rects = config.oracle ? config.oracle.evalRects(input.lines.join("\n")) : {};
                    return replyTool({
                        ok: true,
                        engine: config.oracle?.engine ?? "static",
                        viewport: { w, h },
                        rects,
                        diagnostics: [...val.diagnostics, ...mounted.diagnostics, ...input.diags],
                    });
                }
                if (name === "sdui_inspect") {
                    return replyTool(inspectEnvelopeGeometry(a.envelope as SduiEnvelope, a.viewport));
                }
                if (name === "a2ui_inspect") {
                    const msgs = Array.isArray(a.messages) ? a.messages : [];
                    const sid = typeof a.surfaceId === "string" && a.surfaceId
                        ? a.surfaceId
                        : (msgs.map((m) => {
                            const o = m as Record<string, { surfaceId?: string } | undefined>;
                            return o?.createSurface?.surfaceId ?? o?.updateComponents?.surfaceId ?? o?.updateDataModel?.surfaceId;
                        }).find((s): s is string => typeof s === "string" && s.length > 0) ?? "home");
                    const r = createA2uiRenderer({
                        designAdapter: config.designAdapter,
                        catalogRegistry: config.catalogRegistry,
                    });
                    const applyDiags: Diagnostic[] = [];
                    for (const m of msgs) applyDiags.push(...r.apply(m));
                    const env = r.envelope(sid);
                    const envDiags = r.envelopeDiagnostics(sid);
                    if (!env) {
                        return replyTool({
                            ok: false,
                            surfaceId: sid,
                            diagnostics: [...applyDiags, ...envDiags],
                        });
                    }
                    const report = inspectEnvelopeGeometry(env, a.viewport);
                    const combined = [...applyDiags, ...envDiags, ...report.diagnostics];
                    return replyTool({
                        ok: combined.every((d) => d.severity !== "error"),
                        surfaceId: sid,
                        engine: report.engine,
                        viewports: report.viewports,
                        ...(report.checks ? { checks: report.checks } : {}),
                        diagnostics: combined,
                    });
                }
                if (name === "sdui_actions") {
                    return replyTool({ actions: await store.listActions(a.clear === true), rpcCalls: rpcPending });
                }
                if (name === "sdui_schema") {
                    const fmt = (typeof a.format === "string" ? a.format : "json-schema") as SchemaFormat;
                    return replyTool(compileSduiSchema({
                        format: fmt,
                        profile: a.profile === "full" ? "full" : "compact",
                        version: a.version === "0.9" ? "0.9" : "1.0",
                        components: Array.isArray(a.components) ? (a.components as string[]) : undefined,
                        customCatalogs: config.catalogRegistry
                            ? config.catalogRegistry.listManifests()
                            : undefined,
                    }));
                }
                if (name === "sdui_simulate") {
                    return replyTool(simulateEnvelope(
                        a.envelope as SduiEnvelope,
                        (Array.isArray(a.events) ? a.events : []) as SimulatedEvent[],
                    ));
                }
                if (name === "sdui_diff") {
                    const doc = typeof a.doc === "string" && DOC_ID_RE.test(a.doc) ? a.doc : "home";
                    const prev = (a.previous as SduiEnvelope | undefined) ?? await store.getDoc(doc);
                    return replyTool(diffEnvelopes(prev, a.envelope as SduiEnvelope));
                }
                if (name === "a2ui_call_renderer") {
                    const rev = (await store.getRev()) + 1;
                    await store.setRev(rev);
                    const rpcMsg = {
                        version: "1.0",
                        callRendererFunction: {
                            surfaceId: a.surfaceId,
                            callId: String(a.callId),
                            functionCall: { call: String(a.call), args: a.args ?? {} },
                        },
                    };
                    broadcast({ kind: "a2ui.rpc", rev, epoch, changed: true, message: rpcMsg }, rev);
                    return replyTool({ ok: true, rev, sent: rpcMsg });
                }
                if (name === "sdui_publish") {
                    if (config.dataPlaneOnly) {
                        return replyTool({ ok: false, published: false, error: "Control Plane deshabilitado" });
                    }
                    const docId = typeof a.doc === "string" && a.doc ? a.doc : "home";
                    if (!DOC_ID_RE.test(docId)) {
                        return replyTool({ ok: false, published: false, error: "doc inválido" });
                    }
                    const env = a.envelope as SduiEnvelope;
                    const val = validateEnvelope(env);
                    if (!val.ok) {
                        return replyTool({ ok: false, published: false, diagnostics: val.diagnostics });
                    }
                    try {
                        const res = await publishEnvelope(docId, env);
                        return replyTool({
                            ok: true,
                            published: true,
                            doc: docId,
                            rev: res.rev,
                            frameHash: res.frameHash,
                            diagnostics: val.diagnostics,
                        });
                    } catch (err) {
                        return replyTool({
                            ok: false,
                            published: false,
                            error: err instanceof Error ? err.message : String(err),
                        });
                    }
                }
                if (name === "a2ui_publish") {
                    if (config.dataPlaneOnly) {
                        return replyTool({ ok: false, published: false, error: "Control Plane deshabilitado" });
                    }
                    const msgs = Array.isArray(a.messages) ? a.messages : [];
                    if (msgs.length === 0) {
                        return replyTool({ ok: false, published: false, error: "messages debe ser un array no vacío" });
                    }
                    const append = a.append === true;
                    const sid = typeof a.surfaceId === "string" && a.surfaceId
                        ? a.surfaceId
                        : (msgs.map((m) => {
                            const o = m as Record<string, { surfaceId?: string } | undefined>;
                            return o?.createSurface?.surfaceId ?? o?.updateComponents?.surfaceId ?? o?.updateDataModel?.surfaceId ?? o?.requestPermission?.surfaceId;
                        }).find((s): s is string => typeof s === "string" && s.length > 0) ?? "home");
                    if (!append) {
                        const r = createA2uiRenderer();
                        const diags: Diagnostic[] = [];
                        for (const m of msgs) diags.push(...r.apply(m));
                        const env = r.envelope(sid);
                        diags.push(...r.envelopeDiagnostics(sid));
                        if (!env || diags.some((d) => d.severity === "error")) {
                            return replyTool({ ok: false, published: false, surfaceId: sid, diagnostics: diags });
                        }
                    }
                    try {
                        const res = await publishA2ui(sid, msgs, { append });
                        return replyTool({
                            ok: true,
                            published: true,
                            surfaceId: sid,
                            append,
                            rev: res.rev,
                            frameHash: res.frameHash,
                        });
                    } catch (err) {
                        return replyTool({
                            ok: false,
                            published: false,
                            error: err instanceof Error ? err.message : String(err),
                        });
                    }
                }
                if (name === "a2ui_request_permission") {
                    if (config.dataPlaneOnly) {
                        return replyTool({ ok: false, published: false, error: "Control Plane deshabilitado" });
                    }
                    const sid = typeof a.surfaceId === "string" && a.surfaceId ? a.surfaceId : "home";
                    const perm = typeof a.permission === "string" ? a.permission.trim() : "";
                    if (!perm) {
                        return replyTool({ ok: false, published: false, error: "permission es requerido" });
                    }
                    const msgObj = {
                        version: "1.0",
                        requestPermission: {
                            surfaceId: sid,
                            permission: perm,
                            mode: a.mode === "check" ? "check" : "request",
                            ...(typeof a.statusPath === "string" ? { statusPath: a.statusPath } : {}),
                            ...(typeof a.deniedMessage === "string" ? { deniedMessage: a.deniedMessage } : {}),
                            ...(typeof a.onResultEvent === "string" ? { onResultEvent: a.onResultEvent } : {}),
                        },
                    };
                    const res = await publishA2ui(sid, [msgObj], { append: true });
                    return replyTool({ ok: true, published: true, surfaceId: sid, rev: res.rev, frameHash: res.frameHash, sent: msgObj });
                }
                return jsonRes(req, 200, {
                    jsonrpc: "2.0",
                    id: msg.id ?? null,
                    error: { code: -32601, message: `tool no soportada: ${name}` },
                });
                } catch (err) {
                    return jsonRes(req, 200, {
                        jsonrpc: "2.0",
                        id: msg.id ?? null,
                        error: {
                            code: -32602,
                            message: err instanceof Error ? err.message : String(err),
                        },
                    });
                }
            }
            return jsonRes(req, 200, {
                jsonrpc: "2.0",
                id: msg.id ?? null,
                error: { code: -32601, message: `method desconocido: ${String(msg.method)}` },
            });
        }

        if (req.method === "GET" && pathname === "/.well-known/agent.json") {
            const origin = `${url.protocol}//${url.host}`;
            const card: A2aAgentCard = buildA2aAgentCard({
                name: config.agentCard?.name ?? (config.appId || "elur-sdui-agent"),
                url: origin,
                description: config.agentCard?.description,
                version: config.agentCard?.version,
                catalogs: config.agentCard?.catalogs,
            });
            return jsonRes(req, 200, card);
        }

        if (req.method === "GET" && pathname === "/metrics") {
            return jsonRes(req, 200, {
                ok: true,
                enabled: telemetry.enabled,
                metrics: telemetry.metrics(),
                auditLog: { size: auditLog.size(), root: auditLog.root() },
            });
        }

        if (req.method === "POST" && pathname === "/interop/ag-ui") {
            if (config.dataPlaneOnly) {
                return jsonRes(req, 403, { ok: false, error: "Control Plane deshabilitado" });
            }
            const rb = await readBodyText(req, maxBodyBytes);
            if (!rb.ok) return jsonRes(req, rb.status, rb.body);
            const auth = await checkControlPlaneAuth(req, rb.text, pathname);
            if (!auth.ok) return jsonRes(req, 401, { ok: false, error: auth.error });
            let body: { surfaceId?: string; title?: string; event?: AguiEvent; events?: AguiEvent[] };
            try { body = JSON.parse(rb.text); } catch {
                return jsonRes(req, 400, { ok: false, error: "body no es JSON" });
            }
            const sid = typeof body.surfaceId === "string" && body.surfaceId ? body.surfaceId : "agui";
            let adapter = aguiAdapters.get(sid);
            if (!adapter) {
                adapter = createAguiAdapter({ surfaceId: sid, title: body.title });
                aguiAdapters.set(sid, adapter);
            }
            const list = Array.isArray(body.events)
                ? body.events
                : (body.event ? [body.event] : []);
            const a2uiMsgs: unknown[] = [];
            for (const ev of list) {
                const translated = adapter.handleEvent(ev);
                for (const m of translated) a2uiMsgs.push(m);
            }
            const span = telemetry.startSpan("sdui.interop.agui", req.headers.get("traceparent"), {
                surfaceId: sid,
                events: list.length,
            });
            let published: { rev: number; frameHash: string } | null = null;
            if (a2uiMsgs.length > 0) {
                const isInitial = a2uiMsgs.some((m) => (m as Record<string, unknown>).createSurface !== undefined);
                published = await publishA2ui(sid, a2uiMsgs, { append: !isInitial });
                telemetry.recordPublish(isInitial ? "a2ui-remount" : "a2ui-patch");
                auditLog.append({
                    ts: Date.now(),
                    kind: "a2ui",
                    kid: config.signer?.kid() ?? "unsigned",
                    payloadHash: published.frameHash,
                    surfaceId: sid,
                    traceId: span.traceId,
                });
            }
            span.end("ok");
            const res = jsonRes(req, 200, {
                ok: true,
                surfaceId: sid,
                messagesCount: a2uiMsgs.length,
                published,
                traceparent: span.traceparent,
            });
            res.headers.set("traceparent", span.traceparent);
            return res;
        }

        return jsonRes(req, 404, {
            ok: false,
            error: "Rutas: GET / | GET /.well-known/agent.json | GET /metrics | POST /serve | POST /publish | POST /interop/ag-ui | GET /poll | GET /stream | POST /session | POST /action | GET /actions | GET /keyset.json | POST /mcp",
        });
    };

    const publishEnvelope = async (
        docId: string,
        env: SduiEnvelope,
        opts?: { scope?: SduiSessionScope },
    ): Promise<{ rev: number; frameHash: string }> => {
        const nextSeq = typeof env.seq === "number" ? env.seq : await store.getSeqFloor();
        let ready: SduiEnvelope = {
            ...env,
            sdui: env.sdui ?? SDUI_VERSION,
            docId: env.docId ?? docId,
            ...(config.appId && !env.aud ? { aud: config.appId } : {}),
            ...(opts?.scope?.tenantId && !env.tenant ? { tenant: opts.scope.tenantId } : {}),
            seq: nextSeq,
            etag: env.etag ?? `${docId}@${nextSeq}`,
        };
        if (config.signer && !ready.sig) {
            ready = await signEnvelopeWith(ready, config.signer);
        }
        const res = await acceptSduiPublish(docId, ready, undefined, opts?.scope);
        if (res.status !== 200) {
            throw new Error(`publishEnvelope rechazado (${res.status}): ${JSON.stringify(res.body)}`);
        }
        return { rev: res.body.rev as number, frameHash: res.body.frameHash as string };
    };

    const publishA2ui = async (
        surfaceId: string,
        messages: unknown[],
        opts?: { append?: boolean; snapshotData?: unknown; scope?: SduiSessionScope },
    ): Promise<{ rev: number; frameHash: string }> => {
        const append = opts?.append === true;
        const storageSid = formatScopeKey(opts?.scope, surfaceId);
        const seq = await store.getSeqFloor();
        const prevHash = append ? await store.getA2uiLastHash(storageSid) : null;
        let frame = buildA2uiFrame({
            surfaceId,
            aud: config.appId,
            ...(opts?.scope?.tenantId ? { tenant: opts.scope.tenantId } : {}),
            ...(opts?.scope?.userId ? { sessionId: opts.scope.userId } : {}),
            append,
            messages,
            seq,
            prevHash,
            ...(opts?.snapshotData !== undefined
                ? { snapshotHash: a2uiSnapshotHash(opts.snapshotData) } : {}),
        });
        if (config.signer) {
            frame = await signA2uiFrameWith(frame, config.signer);
        }
        const res = await acceptA2uiPublish(frame, undefined, opts?.scope);
        if (res.status !== 200) {
            throw new Error(`publishA2ui rechazado (${res.status}): ${JSON.stringify(res.body)}`);
        }
        return { rev: res.body.rev as number, frameHash: res.body.frameHash as string };
    };

    return {
        epoch,
        telemetry,
        auditLog,
        fetch: handleFetch,
        onAction(kind: string, handler: ActionHandler) {
            let set = actionHandlers.get(kind);
            if (!set) {
                set = new Set();
                actionHandlers.set(kind, set);
            }
            set.add(handler);
            return () => { set!.delete(handler); };
        },
        publishEnvelope,
        publishA2ui,
        publishDataPatch: (surfaceId, patches, opts) =>
            publishA2ui(surfaceId, buildA2uiDataPatches(surfaceId, patches), {
                append: true,
                ...(opts?.scope ? { scope: opts.scope } : {}),
            }),
    };
}

/** Adaptador ligero para `node:http` (`createServer(toNodeHandler(gw))`). */
export function toNodeHandler(gw: SduiGateway, opts?: { maxBodyBytes?: number }) {
    const maxBytes = Math.max(4096, opts?.maxBodyBytes ?? 2 * 1024 * 1024);
    return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const host = req.headers.host ?? "127.0.0.1";
        const url = `http://${host}${req.url ?? "/"}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(", "));
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let overflow = false;
        if (req.method !== "GET" && req.method !== "HEAD") {
            for await (const c of req) {
                const buf = typeof c === "string" ? Buffer.from(c) : c;
                totalBytes += buf.byteLength;
                if (totalBytes > maxBytes) {
                    overflow = true;
                    req.resume();
                    break;
                }
                chunks.push(buf);
            }
        }
        if (overflow) {
            res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: `body supera ${maxBytes} bytes` }));
            return;
        }
        const webReq = new Request(url, {
            method: req.method ?? "GET",
            headers,
            ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
        });
        let webRes: Response;
        try {
            webRes = await gw.fetch(webReq);
        } catch (err) {
            if (!res.headersSent) {
                res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({
                    ok: false,
                    error: err instanceof Error ? err.message : "internal error",
                }));
            }
            return;
        }
        const outHeaders: Record<string, string> = {};
        webRes.headers.forEach((v, k) => { outHeaders[k] = v; });
        res.writeHead(webRes.status, outHeaders);
        if (!webRes.body) {
            res.end();
            return;
        }
        const reader = webRes.body.getReader();
        const onClose = () => { void reader.cancel(); };
        req.on("close", onClose);
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                res.write(value);
            }
        } catch {
            // Cliente desconectado.
        } finally {
            req.off("close", onClose);
            res.end();
        }
    };
}
