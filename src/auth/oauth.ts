// src/auth/oauth.ts — OAuth 2.0 + PKCE (RFC 7636) universal DOM-free (ADR-0242).
// Corre en Web, Android (Chrome Custom Tabs + scheme://), Linux y Windows
// (navegador del SO + deep link callback) sin dependencias externas.

import { universalFetch } from "../native/http";
import {
    declareModule,
    NATIVE_ABI_VERSION,
    resolveModule,
    type ModuleEntry,
    type ModuleHandle,
    type NativeModuleDef,
} from "../native/module";
import {
    elurGetRandomValues,
    ElurURL,
    ElurURLSearchParams,
} from "../runtime/wintertc-globals";
import { base64UrlEncode, sha256Base64Url } from "../sdui/hash";

export const AUTH_SESSION_MODULE = "auth_session";

/** Módulo nativo para abrir una sesión OAuth en el navegador seguro del SO
 *  (Chrome Custom Tabs en Android, navegador del sistema en Linux/Windows) y
 *  capturar la redirección de vuelta a `callbackScheme://...`. */
export const authSessionModuleDef: NativeModuleDef = {
    name: AUTH_SESSION_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["oauth-browser-session"],
    platforms: ["android", "linux", "windows", "web"],
    commands: {
        open: {
            input: {
                url: "string",
                callbackScheme: "string",
                ephemeral: "boolean?",
            },
            output: {
                type: "string",
                callbackUrl: "string|null",
            },
        },
    },
};

declareModule(authSessionModuleDef);

export type PkcePair = {
    readonly codeVerifier: string;
    readonly codeChallenge: string;
    readonly method: "S256";
};

/** Genera un par PKCE RFC 7636 (`code_verifier` de 32 bytes CSPRNG + `S256`). */
export function generatePkcePair(): PkcePair {
    const bytes = new Uint8Array(32);
    elurGetRandomValues(bytes);
    const codeVerifier = base64UrlEncode(bytes);
    const codeChallenge = sha256Base64Url(codeVerifier);
    return { codeVerifier, codeChallenge, method: "S256" };
}

/** Genera un parámetro `state` anti-CSRF de 24 bytes CSPRNG en base64url. */
export function generateOAuthState(): string {
    const bytes = new Uint8Array(24);
    elurGetRandomValues(bytes);
    return base64UrlEncode(bytes);
}

export type BuildAuthorizationUrlOptions = {
    authorizationEndpoint: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    state: string;
    scope?: string | string[];
    extraParams?: Record<string, string>;
};

/** Construye la URL de autorización OAuth 2.0 + PKCE (S256). */
export function buildAuthorizationUrl(opts: BuildAuthorizationUrlOptions): string {
    const u = new ElurURL(opts.authorizationEndpoint);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", opts.clientId);
    u.searchParams.set("redirect_uri", opts.redirectUri);
    u.searchParams.set("code_challenge", opts.codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    u.searchParams.set("state", opts.state);
    if (opts.scope) {
        const s = Array.isArray(opts.scope) ? opts.scope.join(" ") : opts.scope;
        if (s.trim()) u.searchParams.set("scope", s.trim());
    }
    if (opts.extraParams) {
        for (const [k, v] of Object.entries(opts.extraParams)) {
            u.searchParams.set(k, v);
        }
    }
    return u.toString();
}

export type AuthCallbackResult =
    | { ok: true; code: string; state: string }
    | { ok: false; error: string; errorDescription?: string };

/** Valida la URL de retorno (`scheme://callback?code=...&state=...`) contra `expectedState`
 *  y opcionalmente `expectedRedirectUri` (esquema + host + ruta). */
export function parseAuthCallback(
    callbackUrl: string,
    expectedState: string,
    expectedRedirectUri?: string,
): AuthCallbackResult {
    let parsed: ElurURL;
    try {
        parsed = new ElurURL(callbackUrl);
    } catch {
        return { ok: false, error: "invalid_callback_url" };
    }
    if (expectedRedirectUri) {
        try {
            const want = new ElurURL(expectedRedirectUri);
            if (parsed.protocol !== want.protocol ||
                parsed.host !== want.host ||
                parsed.pathname !== want.pathname) {
                return { ok: false, error: "redirect_uri_mismatch" };
            }
        } catch {
            return { ok: false, error: "invalid_redirect_uri" };
        }
    }
    const err = parsed.searchParams.get("error");
    if (err) {
        const desc = parsed.searchParams.get("error_description") ?? undefined;
        return { ok: false, error: err, ...(desc ? { errorDescription: desc } : {}) };
    }
    const state = parsed.searchParams.get("state") ?? "";
    if (!state || state !== expectedState) {
        return { ok: false, error: "state_mismatch" };
    }
    const code = parsed.searchParams.get("code") ?? "";
    if (!code) {
        return { ok: false, error: "missing_code" };
    }
    return { ok: true, code, state };
}

export type OAuthTokenSet = {
    accessToken: string;
    tokenType: string;
    expiresIn?: number;
    expiresAtMs?: number;
    refreshToken?: string;
    idToken?: string;
    scope?: string;
    raw: Record<string, unknown>;
};

function parseTokenResponse(raw: Record<string, unknown>): OAuthTokenSet {
    const accessToken = typeof raw.access_token === "string" ? raw.access_token : "";
    if (!accessToken) {
        const err = typeof raw.error === "string" ? raw.error : "missing_access_token";
        throw new Error(`[elur/auth] token endpoint error: ${err}`);
    }
    const expiresIn = typeof raw.expires_in === "number" ? raw.expires_in : undefined;
    return {
        accessToken,
        tokenType: typeof raw.token_type === "string" ? raw.token_type : "Bearer",
        ...(expiresIn !== undefined
            ? { expiresIn, expiresAtMs: Date.now() + expiresIn * 1000 }
            : {}),
        ...(typeof raw.refresh_token === "string" ? { refreshToken: raw.refresh_token } : {}),
        ...(typeof raw.id_token === "string" ? { idToken: raw.id_token } : {}),
        ...(typeof raw.scope === "string" ? { scope: raw.scope } : {}),
        raw,
    };
}

export type ExchangeCodeOptions = {
    tokenEndpoint: string;
    clientId: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    extraParams?: Record<string, string>;
    fetchImpl?: typeof universalFetch;
};

/** Intercambia `authorization_code` + `code_verifier` por tokens en el `tokenEndpoint`. */
export async function exchangeAuthorizationCode(
    opts: ExchangeCodeOptions,
): Promise<OAuthTokenSet> {
    const params = new ElurURLSearchParams({
        grant_type: "authorization_code",
        client_id: opts.clientId,
        code: opts.code,
        code_verifier: opts.codeVerifier,
        redirect_uri: opts.redirectUri,
        ...(opts.extraParams ?? {}),
    });
    const fn = opts.fetchImpl ?? universalFetch;
    const res = await fn(opts.tokenEndpoint, {
        method: "POST",
        headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
        },
        body: params.toString(),
    });
    let data: Record<string, unknown> = {};
    try {
        data = (await res.json()) as Record<string, unknown>;
    } catch {
        if (!res.ok) {
            throw new Error(`[elur/auth] token exchange failed (${res.status}): respuesta no-JSON`);
        }
        throw new Error("[elur/auth] token exchange: respuesta JSON inválida");
    }
    if (!res.ok) {
        const msg = typeof data.error_description === "string"
            ? data.error_description
            : (typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
        throw new Error(`[elur/auth] token exchange failed (${res.status}): ${msg}`);
    }
    return parseTokenResponse(data);
}

export type RefreshTokenOptions = {
    tokenEndpoint: string;
    clientId: string;
    refreshToken: string;
    scope?: string;
    fetchImpl?: typeof universalFetch;
};

/** Renueva un `access_token` usando `grant_type=refresh_token`. */
export async function refreshAccessToken(opts: RefreshTokenOptions): Promise<OAuthTokenSet> {
    const params = new ElurURLSearchParams({
        grant_type: "refresh_token",
        client_id: opts.clientId,
        refresh_token: opts.refreshToken,
        ...(opts.scope ? { scope: opts.scope } : {}),
    });
    const fn = opts.fetchImpl ?? universalFetch;
    const res = await fn(opts.tokenEndpoint, {
        method: "POST",
        headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
        },
        body: params.toString(),
    });
    let data: Record<string, unknown> = {};
    try {
        data = (await res.json()) as Record<string, unknown>;
    } catch {
        if (!res.ok) {
            throw new Error(`[elur/auth] refresh failed (${res.status}): respuesta no-JSON`);
        }
        throw new Error("[elur/auth] refresh: respuesta JSON inválida");
    }
    if (!res.ok) {
        const msg = typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
        throw new Error(`[elur/auth] refresh failed (${res.status}): ${msg}`);
    }
    return parseTokenResponse(data);
}

export type AuthSessionResult =
    | { type: "success"; callbackUrl: string }
    | { type: "cancel" }
    | { type: "unavailable" };

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/**
 * Abre una sesión interactiva de navegador del sistema (Chrome Custom Tabs en
 * Android, browser del SO en Linux/Windows) y espera la redirección a `callbackScheme`.
 */
export async function openAuthSession(
    url: string,
    callbackScheme: string,
    opts?: { ephemeral?: boolean; entry?: ModuleEntry | ModuleHandle | null },
): Promise<AuthSessionResult> {
    const entry = opts?.entry !== undefined ? opts.entry : resolveModule(AUTH_SESSION_MODULE);
    if (entry && isHandle(entry)) {
        const r = (await entry.invoke("open", {
            url,
            callbackScheme,
            ephemeral: opts?.ephemeral ?? false,
        })) as { type?: unknown; callbackUrl?: unknown } | null;
        if (r?.type === "success" && typeof r.callbackUrl === "string") {
            return { type: "success", callbackUrl: r.callbackUrl };
        }
        return { type: "cancel" };
    }
    return { type: "unavailable" };
}

export type TokenStorageLike = {
    set(key: string, value: string): Promise<void>;
    get(key: string): Promise<string | null>;
    del(key: string): Promise<void>;
};

export type RunOAuthPkceOptions = {
    authorizationEndpoint: string;
    tokenEndpoint: string;
    clientId: string;
    redirectUri: string;
    callbackScheme: string;
    scope?: string | string[];
    extraParams?: Record<string, string>;
    storage?: TokenStorageLike | null;
    storageKey?: string;
    openSession?: (url: string, callbackScheme: string) => Promise<AuthSessionResult>;
    fetchImpl?: typeof universalFetch;
};

/** Ejecuta el flujo completo OAuth 2.0 + PKCE (S256) y persiste tokens si se pasa `storage`. */
export async function runOAuthPkceFlow(opts: RunOAuthPkceOptions): Promise<OAuthTokenSet> {
    const pkce = generatePkcePair();
    const state = generateOAuthState();
    const authUrl = buildAuthorizationUrl({
        authorizationEndpoint: opts.authorizationEndpoint,
        clientId: opts.clientId,
        redirectUri: opts.redirectUri,
        codeChallenge: pkce.codeChallenge,
        state,
        scope: opts.scope,
        extraParams: opts.extraParams,
    });
    const sessionRes = opts.openSession
        ? await opts.openSession(authUrl, opts.callbackScheme)
        : await openAuthSession(authUrl, opts.callbackScheme);
    if (sessionRes.type !== "success") {
        throw new Error(`[elur/auth] sesión OAuth ${sessionRes.type}`);
    }
    const cb = parseAuthCallback(sessionRes.callbackUrl, state, opts.redirectUri);
    if (!cb.ok) {
        throw new Error(
            `[elur/auth] callback OAuth rechazado: ${cb.error}` +
            (cb.errorDescription ? ` (${cb.errorDescription})` : ""),
        );
    }
    const tokens = await exchangeAuthorizationCode({
        tokenEndpoint: opts.tokenEndpoint,
        clientId: opts.clientId,
        code: cb.code,
        codeVerifier: pkce.codeVerifier,
        redirectUri: opts.redirectUri,
        fetchImpl: opts.fetchImpl,
    });
    if (opts.storage) {
        const persisted = {
            accessToken: tokens.accessToken,
            tokenType: tokens.tokenType,
            ...(tokens.expiresIn !== undefined ? { expiresIn: tokens.expiresIn } : {}),
            ...(tokens.expiresAtMs !== undefined ? { expiresAtMs: tokens.expiresAtMs } : {}),
            ...(tokens.refreshToken !== undefined ? { refreshToken: tokens.refreshToken } : {}),
            ...(tokens.idToken !== undefined ? { idToken: tokens.idToken } : {}),
            ...(tokens.scope !== undefined ? { scope: tokens.scope } : {}),
        };
        await opts.storage.set(opts.storageKey ?? "elur.oauth.tokens", JSON.stringify(persisted));
    }
    return tokens;
}
