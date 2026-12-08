// packages/sdui-server/src/auth.ts — autenticación de usuario final (Data Plane)
// para @elurjs/sdui-server (ADR-0242): verificación y firma JWT (HS256 / EdDSA)
// sin dependencias externas, compatible con Node 20+, Bun, Deno y Cloudflare Workers.

import type { SduiUserPrincipal, UserAuthenticator } from "./gateway";

const subtle = globalThis.crypto?.subtle as SubtleCrypto;
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64uEncode(bytes: Uint8Array): string {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64uDecode(s: string): Uint8Array {
    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export type JwtAuthOptions = {
    /** Secreto compartido HMAC-SHA256 (HS256) para verificar JWTs de usuario. */
    secret?: string | Uint8Array;
    /** Clave pública Ed25519 en base64url JWK `x` (EdDSA) opcional. */
    ed25519PublicKey?: string;
    /** Issuer esperado (`iss`). */
    issuer?: string;
    /** Audience esperado (`aud`). */
    audience?: string;
    /** Nombre de cookie de sesión opcional (p.ej. `"elur_session"`). */
    cookieName?: string;
    /** Aceptar `?access_token=` en query (por defecto solo en `/stream` SSE para `EventSource`; `true` lo habilita en todas las rutas, `false` lo deshabilita). */
    allowQueryToken?: boolean | "stream-only";
    /** Exigir claim numérico `exp` en el JWT (default: `true`; pon `false` solo para tokens sin caducidad en tests). */
    requireExp?: boolean;
    /** Tolerancia de reloj en segundos para `exp`/`nbf` (default: 30). */
    clockSkewSec?: number;
};

/** Firma un JWT HS256 compacto (útil para endpoints `/login` y tests). */
export async function signUserJwt(
    payload: Record<string, unknown>,
    secret: string | Uint8Array,
    opts?: { expiresInSec?: number; issuer?: string; audience?: string },
): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
        iat: now,
        ...(opts?.expiresInSec ? { exp: now + opts.expiresInSec } : {}),
        ...(opts?.issuer ? { iss: opts.issuer } : {}),
        ...(opts?.audience ? { aud: opts.audience } : {}),
        ...payload,
    };
    const headerB64 = b64uEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
    const payloadB64 = b64uEncode(enc.encode(JSON.stringify(claims)));
    const signingInput = `${headerB64}.${payloadB64}`;
    const rawKey = typeof secret === "string" ? enc.encode(secret) : secret;
    const key = await subtle.importKey(
        "raw",
        rawKey as BufferSource,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const sig = new Uint8Array(await subtle.sign("HMAC", key, enc.encode(signingInput)));
    return `${signingInput}.${b64uEncode(sig)}`;
}

/** Verifica un JWT compacto (HS256 o EdDSA) y devuelve el `SduiUserPrincipal` o `null`. */
export async function verifyUserJwt(
    token: string,
    opts: JwtAuthOptions,
): Promise<SduiUserPrincipal | null> {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [hB64, pB64, sB64] = parts;
    let header: { alg?: string };
    let claims: Record<string, unknown>;
    try {
        header = JSON.parse(dec.decode(b64uDecode(hB64))) as { alg?: string };
        claims = JSON.parse(dec.decode(b64uDecode(pB64))) as Record<string, unknown>;
    } catch {
        return null;
    }
    const signingInput = enc.encode(`${hB64}.${pB64}`);
    let sigBytes: Uint8Array;
    try {
        sigBytes = b64uDecode(sB64);
    } catch {
        return null;
    }

    let valid = false;
    if (header.alg === "HS256" && opts.secret !== undefined) {
        const rawKey = typeof opts.secret === "string" ? enc.encode(opts.secret) : opts.secret;
        const key = await subtle.importKey(
            "raw",
            rawKey as BufferSource,
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["verify"],
        );
        valid = await subtle.verify("HMAC", key, sigBytes as BufferSource, signingInput as BufferSource);
    } else if (header.alg === "EdDSA" && opts.ed25519PublicKey) {
        try {
            const key = await subtle.importKey(
                "jwk",
                { kty: "OKP", crv: "Ed25519", x: opts.ed25519PublicKey },
                { name: "Ed25519" },
                false,
                ["verify"],
            );
            valid = await subtle.verify("Ed25519", key, sigBytes as BufferSource, signingInput as BufferSource);
        } catch {
            valid = false;
        }
    }
    if (!valid) return null;

    const now = Math.floor(Date.now() / 1000);
    const skew = opts.clockSkewSec ?? 30;
    if (claims.exp !== undefined) {
        if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || now - skew >= claims.exp) {
            return null;
        }
    } else if (opts.requireExp !== false) {
        return null;
    }
    if (claims.nbf !== undefined) {
        if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || now + skew < claims.nbf) {
            return null;
        }
    }
    if (opts.issuer && claims.iss !== opts.issuer) return null;
    if (opts.audience) {
        const aud = claims.aud;
        const okAud = Array.isArray(aud) ? aud.includes(opts.audience) : aud === opts.audience;
        if (!okAud) return null;
    }

    const userId = typeof claims.sub === "string" && claims.sub.length > 0
        ? claims.sub
        : (typeof claims.userId === "string" && claims.userId.length > 0 ? claims.userId : null);
    if (!userId) return null;

    const tenantId = typeof claims.tenantId === "string"
        ? claims.tenantId
        : (typeof claims.tid === "string" ? claims.tid : (typeof claims.tenant === "string" ? claims.tenant : undefined));
    const roles = Array.isArray(claims.roles)
        ? claims.roles.filter((r): r is string => typeof r === "string")
        : undefined;

    return {
        userId,
        ...(tenantId ? { tenantId } : {}),
        ...(roles ? { roles } : {}),
        claims,
    };
}

function readCookie(header: string | null, name: string): string | null {
    if (!header) return null;
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        const k = part.slice(0, idx).trim();
        if (k === name) {
            let raw = part.slice(idx + 1).trim();
            if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
                raw = raw.slice(1, -1);
            }
            try {
                return decodeURIComponent(raw);
            } catch {
                return null;
            }
        }
    }
    return null;
}

/**
 * Crea un `UserAuthenticator` listo para `createSduiGateway({ authenticateUser })`.
 * Extrae el JWT en orden: `Authorization: Bearer`, cookie opcional, `?access_token=` (solo `/stream` por defecto).
 */
export function createJwtUserAuthenticator(opts: JwtAuthOptions): UserAuthenticator {
    const queryMode = opts.allowQueryToken ?? "stream-only";
    return async (req: Request): Promise<SduiUserPrincipal | null> => {
        let token: string | null = null;
        const auth = req.headers.get("authorization");
        if (auth && auth.startsWith("Bearer ")) {
            token = auth.slice(7).trim();
        }
        if (!token && opts.cookieName) {
            token = readCookie(req.headers.get("cookie"), opts.cookieName);
        }
        if (!token && queryMode !== false) {
            try {
                const url = new URL(req.url);
                if (queryMode === true || url.pathname === "/stream") {
                    token = url.searchParams.get("access_token");
                }
            } catch {
                // URL inválida
            }
        }
        if (!token) return null;
        return await verifyUserJwt(token, opts);
    };
}
