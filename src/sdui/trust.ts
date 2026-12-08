// src/sdui/trust.ts — cadena de confianza Root → SignedKeyset → DelegationToken
// (ADR-0229, DOM-free). Permite múltiples agentes IA efímeros, rotación y
// revocación sin recompilar la app, y atenuación estricta de SignerGrants.

import { diagnostic, type Diagnostic } from "./diagnostics";
import type { SignerGrants } from "./envelope";
import { jcsStringify } from "./jcs";
import {
    checkSigShape, SIG_DOMAINS, type SduiSig, type VerifyFn,
} from "./sign";

export type KeysetRole = "issuer" | "admin" | "delegator" | "signer";

export type KeysetEntry = {
    kid: string;
    /** Clave pública Ed25519 (JWK `x`, base64url). */
    key: string;
    roles?: KeysetRole[];
    notBefore?: number;
    notAfter?: number;
};

/** Documento de keyring firmado por Root Key(s) (estilo TUF, ADR-0229). */
export type SignedKeyset = {
    version: 1;
    aud: string;
    /** Entero estrictamente monótono >= 1 (anti-rollback del keyring). */
    keysetVersion: number;
    issuedAt: number;
    expiresAt: number;
    keys: KeysetEntry[];
    revokedKids?: string[];
    sigs: SduiSig[];
};

/** Certificado de delegación efímero para agentes IA (estilo UCAN/Biscuit, ADR-0229). */
export type DelegationToken = {
    version: 1;
    /** `kid` del emisor que firma este token. */
    iss: string;
    /** Clave pública Ed25519 del agente delegado (JWK `x`, base64url). */
    sub: string;
    /** `kid` opcional del delegado (útil para revocación y auditoría). */
    subKid?: string;
    /** Aplicación destino (`applicationId`). */
    aud: string;
    /** Superficies A2UI permitidas (`"*"` o lista cerrada). */
    surfaces?: string[] | "*";
    /** Documentos SDUI permitidos (`"*"` o lista cerrada). */
    docs?: string[] | "*";
    /** Aislamiento de tenant opcional. */
    tenant?: string;
    /** Capacidades delegadas — siempre atenuadas con la política del cliente. */
    grants?: SignerGrants;
    /** Inicio de vigencia (epoch ms). */
    nbf: number;
    /** Expiración (epoch ms). */
    exp: number;
    sig: SduiSig;
};

export type TrustPolicy = {
    /** Claves públicas Root pineadas en el binario del cliente. */
    rootKeys: Record<string, string> | string[];
    /** Keyset ya verificado (o provisto empotrado/actualizado desde `/keyset.json`). */
    keyset?: SignedKeyset;
    /** Umbral M-of-N exigido al verificar `SignedKeyset` (default 1). */
    rootThreshold?: number;
    /** Lista local adicional de `kid` revocados. */
    revokedKids?: string[];
    /** Profundidad máxima de cadena de delegación (default 3). */
    maxChainDepth?: number;
};

/** Payload canónico firmado de un `SignedKeyset` (sin `sigs`). */
export function keysetSigPayload(ks: SignedKeyset): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(ks as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sigs") rest[entries[i][0]] = entries[i][1];
    }
    return SIG_DOMAINS.keysetV1 + jcsStringify(rest);
}

/** Payload canónico firmado de un `DelegationToken` (sin `sig`). */
export function delegationSigPayload(tok: DelegationToken): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(tok as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sig") rest[entries[i][0]] = entries[i][1];
    }
    return SIG_DOMAINS.delegationV1 + jcsStringify(rest);
}

function matchRootKey(
    sig: SduiSig,
    roots: Record<string, string> | string[],
): string | null {
    if (Array.isArray(roots)) {
        return roots.includes(sig.key) ? sig.key : null;
    }
    if (sig.kid) {
        return roots[sig.kid] === sig.key ? sig.key : null;
    }
    const vals = Object.values(roots);
    return vals.includes(sig.key) ? sig.key : null;
}

/** Verifica un `SignedKeyset` contra las Root Keys pineadas (M-of-N),
 *  monotonía de `keysetVersion`, `aud` y `expiresAt`. */
export async function verifySignedKeyset(
    ks: SignedKeyset,
    verify: VerifyFn,
    opts: {
        rootKeys: Record<string, string> | string[];
        threshold?: number;
        expectedAud?: string;
        lastKeysetVersion?: number;
        nowMs?: number;
    },
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags: Diagnostic[] = [];
    if (!ks || typeof ks !== "object" || ks.version !== 1) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.keyset.shape", "schema", "error",
                "SignedKeyset inválido o version !== 1")],
        };
    }
    if (typeof ks.aud !== "string" || ks.aud.length === 0 ||
        typeof ks.keysetVersion !== "number" ||
        !Number.isSafeInteger(ks.keysetVersion) || ks.keysetVersion < 1 ||
        typeof ks.expiresAt !== "number" || !isFinite(ks.expiresAt) ||
        !Array.isArray(ks.keys) || !Array.isArray(ks.sigs)) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.keyset.shape", "schema", "error",
                "SignedKeyset requiere aud, keysetVersion>=1, expiresAt, keys[], sigs[]")],
        };
    }
    if (opts.expectedAud && ks.aud !== opts.expectedAud) {
        diags.push(diagnostic("sdui.ctx.aud", "intent-auth", "error",
            `keyset aud="${ks.aud}" no coincide con "${opts.expectedAud}"`,
            { expected: opts.expectedAud, actual: ks.aud }));
    }
    if (opts.lastKeysetVersion !== undefined &&
        ks.keysetVersion <= opts.lastKeysetVersion) {
        diags.push(diagnostic("sdui.keyset.rollback", "intent-auth", "error",
            `keysetVersion ${ks.keysetVersion} <= último ${opts.lastKeysetVersion}`,
            { expected: `> ${opts.lastKeysetVersion}`, actual: String(ks.keysetVersion) }));
    }
    const now = opts.nowMs ?? Date.now();
    if (now > ks.expiresAt) {
        diags.push(diagnostic("sdui.keyset.expired", "intent-auth", "error",
            `keyset expirado en ${ks.expiresAt}`));
    }
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    const threshold = Math.max(1, opts.threshold ?? 1);
    const payload = keysetSigPayload(ks);
    const verifiedRootKeys = new Set<string>();
    for (let i = 0; i < ks.sigs.length; i++) {
        const s = ks.sigs[i];
        if (checkSigShape({ sdui: 2, doc: {}, sig: s }, true).length > 0) continue;
        const matched = matchRootKey(s, opts.rootKeys);
        if (!matched || verifiedRootKeys.has(matched)) continue;
        let ok = false;
        try {
            ok = await verify(payload, s);
        } catch {
            ok = false;
        }
        if (ok) verifiedRootKeys.add(matched);
    }
    if (verifiedRootKeys.size < threshold) {
        diags.push(diagnostic("sdui.keyset.threshold", "intent-auth", "error",
            `firmas root válidas (${verifiedRootKeys.size}) < umbral (${threshold})`,
            { expected: `>= ${threshold}`, actual: String(verifiedRootKeys.size) }));
    }
    return { ok: diags.length === 0, diagnostics: diags };
}

function intersectExactList(
    a: string[] | "*" | undefined,
    b: string[] | "*" | undefined,
    defaultEmpty: boolean,
): string[] | "*" | undefined {
    if (a === undefined && b === undefined) return defaultEmpty ? [] : undefined;
    if (a === undefined) return defaultEmpty ? [] : b;
    if (b === undefined) return defaultEmpty ? [] : a;
    if (a === "*") return b;
    if (b === "*") return a;
    const setB = new Set(b);
    const out: string[] = [];
    for (let i = 0; i < a.length; i++) {
        if (setB.has(a[i]) && out.indexOf(a[i]) === -1) out.push(a[i]);
    }
    return out;
}

function moduleMatches(pattern: string, target: string): boolean {
    if (pattern === target || pattern === "*") return true;
    if (pattern.endsWith(".*")) {
        const pfx = pattern.slice(0, -1);
        return target.startsWith(pfx);
    }
    return false;
}

function intersectModules(
    a: string[] | "*" | undefined,
    b: string[] | "*" | undefined,
): string[] | "*" | undefined {
    if (a === undefined) return b;
    if (b === undefined) return a;
    if (a === "*") return b;
    if (b === "*") return a;
    const out: string[] = [];
    const push = (v: string) => { if (out.indexOf(v) === -1) out.push(v); };
    for (let i = 0; i < a.length; i++) {
        for (let j = 0; j < b.length; j++) {
            if (moduleMatches(b[j], a[i])) push(a[i]);
            else if (moduleMatches(a[i], b[j])) push(b[j]);
        }
    }
    return out;
}

function intersectNav(
    a: string[] | "*" | undefined,
    b: string[] | "*" | undefined,
): string[] | "*" | undefined {
    if (a === undefined) return b;
    if (b === undefined) return a;
    if (a === "*") return b;
    if (b === "*") return a;
    const out: string[] = [];
    const push = (v: string) => { if (out.indexOf(v) === -1) out.push(v); };
    for (let i = 0; i < a.length; i++) {
        for (let j = 0; j < b.length; j++) {
            if (a[i].startsWith(b[j])) push(a[i]);
            else if (b[j].startsWith(a[i])) push(b[j]);
        }
    }
    return out;
}

/** Atenuación estricta de `SignerGrants`: devuelve `a ∩ b`.
 *  Un delegado jamás puede ampliar permisos sobre la política del cliente
 *  ni sobre un token padre. `worklets` mantiene fail-closed (`[]`). */
export function intersectGrants(
    a: SignerGrants | undefined,
    b: SignerGrants | undefined,
): SignerGrants {
    if (!a && !b) return {};
    if (!a) return { ...b, worklets: b!.worklets ?? [] };
    if (!b) return { ...a, worklets: a.worklets ?? [] };
    const out: SignerGrants = {};
    const modules = intersectModules(a.modules, b.modules);
    if (modules !== undefined) out.modules = modules;
    const emit = intersectExactList(a.emit, b.emit, false);
    if (emit !== undefined) out.emit = emit;
    const send = intersectExactList(a.send, b.send, false);
    if (send !== undefined) out.send = send;
    const nav = intersectNav(a.nav, b.nav);
    if (nav !== undefined) out.nav = nav;
    const hosts = intersectExactList(a.hosts, b.hosts, false);
    if (hosts !== undefined) out.hosts = hosts;
    out.worklets = intersectExactList(a.worklets, b.worklets, true) ?? [];
    const rf = intersectExactList(a.rendererFunctions, b.rendererFunctions, false);
    if (rf !== undefined) out.rendererFunctions = rf;
    const perms = intersectExactList(a.permissions, b.permissions, false);
    if (perms !== undefined) out.permissions = perms;
    return out;
}

function scopeAllows(
    allowed: string[] | "*" | undefined,
    target: string,
): boolean {
    if (allowed === "*") return true;
    if (!Array.isArray(allowed)) return false;
    return allowed.includes(target);
}

function resolveAnchorKey(
    kid: string | undefined,
    key: string,
    trust: TrustPolicy,
    nowMs: number,
    requireDelegator: boolean,
): boolean {
    const revoked = new Set<string>([
        ...(trust.revokedKids ?? []),
        ...(trust.keyset?.revokedKids ?? []),
    ]);
    if (kid && revoked.has(kid)) return false;

    if (Array.isArray(trust.rootKeys)) {
        if (trust.rootKeys.includes(key)) return true;
    } else if (kid) {
        if (trust.rootKeys[kid] === key) return true;
    } else {
        for (const [rkid, rval] of Object.entries(trust.rootKeys)) {
            if (rval === key && !revoked.has(rkid)) return true;
        }
    }
    if (trust.keyset) {
        if (nowMs > trust.keyset.expiresAt) return false;
        for (let i = 0; i < trust.keyset.keys.length; i++) {
            const entry = trust.keyset.keys[i];
            if (revoked.has(entry.kid)) continue;
            if (kid && entry.kid !== kid) continue;
            if (entry.key !== key) continue;
            if (typeof entry.notBefore === "number" && nowMs < entry.notBefore) continue;
            if (typeof entry.notAfter === "number" && nowMs > entry.notAfter) continue;
            if (requireDelegator && entry.roles &&
                !entry.roles.includes("delegator") &&
                !entry.roles.includes("issuer") &&
                !entry.roles.includes("admin")) {
                continue;
            }
            return true;
        }
    }
    return false;
}

export type TrustVerifyResult = {
    ok: boolean;
    diagnostics: Diagnostic[];
    /** Grants efectivos resultantes de la cadena de delegación (si hubo). */
    delegatedGrants?: SignerGrants;
    /** Identificador del firmante efectivo (subKid / kid / key). */
    signerId: string;
};

/** ADR-0229 — resuelve y verifica la cadena de confianza
 *  `Root → SignedKeyset → DelegationToken[] → SduiSig`.
 *  Sin `sig.chain`: exige que la clave esté activa y no revocada en
 *  `rootKeys` o `keyset`. Con `sig.chain`: valida cada eslabón en cadena,
 *  ventana `nbf..exp`, `aud`, `tenant`, alcance `surfaces`/`docs` y
 *  atenuación monotónica de `grants`. */
export async function verifyTrustChain(
    sig: SduiSig,
    verify: VerifyFn,
    trust: TrustPolicy,
    ctx: {
        aud?: string;
        docId?: string;
        surfaceId?: string;
        tenant?: string;
        nowMs?: number;
    },
): Promise<TrustVerifyResult> {
    const now = ctx.nowMs ?? Date.now();
    const signerId = sig.kid ?? sig.key;
    const revoked = new Set<string>([
        ...(trust.revokedKids ?? []),
        ...(trust.keyset?.revokedKids ?? []),
    ]);
    if (sig.kid && revoked.has(sig.kid)) {
        return {
            ok: false,
            signerId,
            diagnostics: [diagnostic("sdui.trust.revoked", "intent-auth", "error",
                `kid "${sig.kid}" revocado`)],
        };
    }

    const rawChain = sig.chain;
    if (!rawChain || rawChain.length === 0) {
        const trusted = resolveAnchorKey(sig.kid, sig.key, trust, now, false);
        if (!trusted) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.sig.untrusted", "intent-auth", "error",
                    `firmante "${signerId}" fuera de Root/Keyset activo`)],
            };
        }
        return { ok: true, signerId, diagnostics: [] };
    }

    const maxDepth = trust.maxChainDepth ?? 3;
    if (rawChain.length > maxDepth) {
        return {
            ok: false,
            signerId,
            diagnostics: [diagnostic("sdui.delegation.depth", "intent-auth", "error",
                `cadena de delegación excede profundidad máxima (${maxDepth})`)],
        };
    }

    const chain = rawChain as DelegationToken[];
    let expectedParentKey: string | null = null;
    let effectiveGrants: SignerGrants | undefined = undefined;
    let allowedSurfaces: string[] | "*" | undefined = "*";
    let allowedDocs: string[] | "*" | undefined = "*";
    let parentTenant: string | undefined = undefined;

    for (let i = 0; i < chain.length; i++) {
        const tok = chain[i];
        if (!tok || typeof tok !== "object" || tok.version !== 1 ||
            typeof tok.iss !== "string" || tok.iss.length === 0 ||
            typeof tok.sub !== "string" || tok.sub.length === 0 ||
            typeof tok.aud !== "string" || tok.aud.length === 0 ||
            typeof tok.nbf !== "number" || !isFinite(tok.nbf) ||
            typeof tok.exp !== "number" || !isFinite(tok.exp) ||
            !tok.sig || typeof tok.sig !== "object") {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.delegation.shape", "schema", "error",
                    `token de delegación [${i}] mal formado`)],
            };
        }
        if (revoked.has(tok.iss) || (tok.subKid && revoked.has(tok.subKid))) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.trust.revoked", "intent-auth", "error",
                    `delegación [${i}] involucra un kid revocado`)],
            };
        }
        if (now < tok.nbf) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.delegation.not_yet_valid", "intent-auth",
                    "error", `delegación [${i}] aún no válida (nbf=${tok.nbf})`)],
            };
        }
        if (now > tok.exp) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.delegation.expired", "intent-auth",
                    "error", `delegación [${i}] expirada (exp=${tok.exp})`)],
            };
        }
        if (ctx.aud && tok.aud !== ctx.aud) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.ctx.aud", "intent-auth", "error",
                    `delegación [${i}] aud="${tok.aud}" !== "${ctx.aud}"`)],
            };
        }
        if (ctx.tenant && tok.tenant !== undefined && tok.tenant !== ctx.tenant) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.ctx.tenant", "intent-auth", "error",
                    `delegación [${i}] tenant="${tok.tenant}" !== "${ctx.tenant}"`)],
            };
        }
        if (parentTenant !== undefined && tok.tenant !== parentTenant) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.ctx.tenant", "intent-auth", "error",
                    `delegación [${i}] altera o elimina tenant="${String(tok.tenant)}" respecto al padre "${parentTenant}"`)],
            };
        }
        if (tok.tenant !== undefined) parentTenant = tok.tenant;
        const shapeErrs = checkSigShape({ sdui: 2, doc: {}, sig: tok.sig }, true);
        if (shapeErrs.length > 0) {
            return { ok: false, signerId, diagnostics: shapeErrs };
        }
        if (i === 0) {
            if (!resolveAnchorKey(tok.iss, tok.sig.key, trust, now, true)) {
                return {
                    ok: false,
                    signerId,
                    diagnostics: [diagnostic("sdui.sig.untrusted", "intent-auth",
                        "error", `emisor raíz "${tok.iss}" de delegación no autorizado`)],
                };
            }
        } else if (tok.sig.key !== expectedParentKey) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.delegation.chain", "intent-auth",
                    "error", `eslabón [${i}] no firmado por el sujeto del eslabón previo`)],
            };
        }

        let valid = false;
        try {
            valid = await verify(delegationSigPayload(tok), tok.sig);
        } catch {
            valid = false;
        }
        if (!valid) {
            return {
                ok: false,
                signerId,
                diagnostics: [diagnostic("sdui.sig.invalid", "intent-auth", "error",
                    `firma inválida en token de delegación [${i}]`)],
            };
        }

        allowedSurfaces = intersectExactList(allowedSurfaces, tok.surfaces ?? [], true);
        allowedDocs = intersectExactList(allowedDocs, tok.docs ?? [], true);
        effectiveGrants = effectiveGrants
            ? intersectGrants(effectiveGrants, tok.grants ?? {})
            : intersectGrants(tok.grants ?? {}, tok.grants ?? {});
        expectedParentKey = tok.sub;
    }

    if (expectedParentKey !== sig.key) {
        return {
            ok: false,
            signerId,
            diagnostics: [diagnostic("sdui.delegation.chain", "intent-auth", "error",
                "la clave hoja de sig.chain no coincide con sig.key")],
        };
    }
    if (ctx.surfaceId && !scopeAllows(allowedSurfaces, ctx.surfaceId)) {
        return {
            ok: false,
            signerId,
            diagnostics: [diagnostic("sdui.delegation.scope", "intent-auth", "error",
                `delegación no autoriza la superficie "${ctx.surfaceId}"`)],
        };
    }
    if (ctx.docId && !scopeAllows(allowedDocs, ctx.docId)) {
        return {
            ok: false,
            signerId,
            diagnostics: [diagnostic("sdui.delegation.scope", "intent-auth", "error",
                `delegación no autoriza el documento "${ctx.docId}"`)],
        };
    }

    return {
        ok: true,
        signerId,
        delegatedGrants: effectiveGrants,
        diagnostics: [],
    };
}
