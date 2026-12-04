// src/sdui/actionAuth.ts — seguridad del canal cliente → agente (ADR-0228 §S6):
// Proof-of-Possession (PoP) Ed25519 por acción, prueba WYSIWYS (`frameHash`)
// y frontera estructural anti Prompt Injection (`untrustedInputPaths`). DOM-free.

import { diagnostic, type Diagnostic } from "./diagnostics";
import { jcsStringify } from "./jcs";
import {
    checkSigShape, SIG_DOMAINS, type SduiSig, type VerifyFn,
} from "./sign";

export const ACTION_DEFAULT_MAX_SKEW_MS = 5 * 60 * 1000;

/** Acción firmada enviada de cliente → gateway/agente (ADR-0228 §S6). */
export type SignedClientAction = {
    version: 1;
    sessionId: string;
    surfaceId: string;
    /** WYSIWYS: hash SHA-256 base64url del último frame/envelope verificado
     *  que el usuario estaba viendo al disparar la acción. */
    frameHash: string;
    /** Entero estrictamente monótono por sesión (>= 1). */
    actionSeq: number;
    /** Nonce único por acción (defensa anti-replay dentro de ventana). */
    nonce: string;
    /** Timestamp epoch ms de emisión. */
    ts: number;
    kind: string;
    platform?: string;
    payload?: Record<string, unknown>;
    /** JSON Pointers (RFC 6901) dentro de `payload` originados en entradas
     *  libres del usuario (TextField, etc.) — frontera anti Prompt Injection. */
    untrustedInputPaths?: string[];
    clientSig?: SduiSig;
};

/** Payload canónico firmado de una `SignedClientAction` (sin `clientSig`). */
export function actionSigPayload(action: SignedClientAction): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(action as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "clientSig") rest[entries[i][0]] = entries[i][1];
    }
    return SIG_DOMAINS.actionV1 + jcsStringify(rest);
}

/** Verifica Proof-of-Possession, ventana temporal, anti-replay (`actionSeq` +
 *  `nonce`) y vínculo WYSIWYS (`frameHash`) de una acción de cliente. */
export async function verifySignedAction(
    action: SignedClientAction,
    verify: VerifyFn,
    opts: {
        expectedSessionId?: string;
        sessionPubKey?: string;
        knownFrameHashes?: Set<string> | string[];
        lastActionSeq?: number;
        seenNonces?: Set<string>;
        nowMs?: number;
        maxSkewMs?: number;
    },
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags: Diagnostic[] = [];
    if (!action || typeof action !== "object" || action.version !== 1 ||
        typeof action.sessionId !== "string" || action.sessionId.length === 0 ||
        typeof action.surfaceId !== "string" || action.surfaceId.length === 0 ||
        typeof action.frameHash !== "string" || action.frameHash.length === 0 ||
        typeof action.actionSeq !== "number" ||
        !Number.isSafeInteger(action.actionSeq) || action.actionSeq < 1 ||
        typeof action.nonce !== "string" || action.nonce.length < 8 ||
        typeof action.ts !== "number" || !isFinite(action.ts) ||
        typeof action.kind !== "string" || action.kind.length === 0) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.action.shape", "schema", "error",
                "SignedClientAction mal formada")],
        };
    }
    if (opts.expectedSessionId && action.sessionId !== opts.expectedSessionId) {
        diags.push(diagnostic("sdui.ctx.session", "intent-auth", "error",
            `action sessionId="${action.sessionId}" !== "${opts.expectedSessionId}"`));
    }
    const now = opts.nowMs ?? Date.now();
    const maxSkew = opts.maxSkewMs ?? ACTION_DEFAULT_MAX_SKEW_MS;
    if (Math.abs(now - action.ts) > maxSkew) {
        diags.push(diagnostic("sdui.action.expired", "intent-auth", "error",
            `action ts=${action.ts} fuera de ventana (±${maxSkew}ms)`));
    }
    if (opts.lastActionSeq !== undefined && action.actionSeq <= opts.lastActionSeq) {
        diags.push(diagnostic("sdui.action.replay", "intent-auth", "error",
            `actionSeq ${action.actionSeq} <= último ${opts.lastActionSeq}`));
    }
    if (opts.seenNonces && opts.seenNonces.has(action.nonce)) {
        diags.push(diagnostic("sdui.action.replay", "intent-auth", "error",
            `nonce "${action.nonce}" reutilizado`));
    }
    if (opts.knownFrameHashes) {
        const has = Array.isArray(opts.knownFrameHashes)
            ? opts.knownFrameHashes.includes(action.frameHash)
            : opts.knownFrameHashes.has(action.frameHash);
        if (!has) {
            diags.push(diagnostic("sdui.action.wysiwys", "intent-auth", "error",
                `frameHash "${action.frameHash}" no corresponde a un frame emitido`));
        }
    }
    if (!action.clientSig) {
        diags.push(diagnostic("sdui.action.sig.absent", "intent-auth", "error",
            "acción sin firma PoP (clientSig)"));
        return { ok: false, diagnostics: diags };
    }
    const shapeErrs = checkSigShape(
        { sdui: 2, doc: {}, sig: action.clientSig }, true);
    if (shapeErrs.length > 0) {
        diags.push(...shapeErrs);
        return { ok: false, diagnostics: diags };
    }
    if (opts.sessionPubKey && action.clientSig.key !== opts.sessionPubKey) {
        diags.push(diagnostic("sdui.sig.untrusted", "intent-auth", "error",
            "clientSig.key no coincide con la clave pública registrada de sesión"));
    }
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    let valid = false;
    try {
        valid = await verify(actionSigPayload(action), action.clientSig);
    } catch {
        valid = false;
    }
    if (!valid) {
        diags.push(diagnostic("sdui.action.sig.invalid", "intent-auth", "error",
            "firma PoP de acción inválida"));
    }
    return { ok: valid && diags.length === 0, diagnostics: diags };
}

function unescapePointerToken(t: string): string {
    return t.replace(/~1/g, "/").replace(/~0/g, "~");
}

function readPointer(root: Record<string, unknown>, ptr: string): unknown {
    const clean = ptr.startsWith("/") ? ptr.slice(1) : ptr;
    if (!clean) return root;
    const parts = clean.split("/").map(unescapePointerToken);
    let cur: unknown = root;
    for (let i = 0; i < parts.length; i++) {
        if (cur === null || typeof cur !== "object") return undefined;
        const k = parts[i];
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
            return undefined;
        }
        cur = (cur as Record<string, unknown>)[k];
    }
    return cur;
}

function cloneAndRedact(
    root: Record<string, unknown>,
    paths: string[],
): Record<string, unknown> {
    const copy = JSON.parse(JSON.stringify(root)) as Record<string, unknown>;
    for (let p = 0; p < paths.length; p++) {
        const clean = paths[p].startsWith("/") ? paths[p].slice(1) : paths[p];
        if (!clean) continue;
        const parts = clean.split("/").map(unescapePointerToken);
        let cur: unknown = copy;
        for (let i = 0; i < parts.length - 1; i++) {
            if (cur === null || typeof cur !== "object") { cur = null; break; }
            const k = parts[i];
            if (k === "__proto__" || k === "constructor" || k === "prototype") {
                cur = null; break;
            }
            cur = (cur as Record<string, unknown>)[k];
        }
        if (cur !== null && typeof cur === "object") {
            const leaf = parts[parts.length - 1];
            if (leaf !== "__proto__" && leaf !== "constructor" && leaf !== "prototype") {
                delete (cur as Record<string, unknown>)[leaf];
            }
        }
    }
    return copy;
}

export type IsolatedActionForAgent = {
    verifiedContext: {
        sessionId: string;
        surfaceId: string;
        frameHash: string;
        actionSeq: number;
        ts: number;
        kind: string;
        platform?: string;
        /** Campos del payload fuera de `untrustedInputPaths`. */
        systemPayload: Record<string, unknown>;
    };
    /** Valores extraídos de `untrustedInputPaths` — entregar siempre en bloque
     *  de datos aislado, nunca interpolados como instrucciones de sistema LLM. */
    untrustedUserData: Record<string, unknown>;
};

/** Frontera estructural anti Prompt Injection (ADR-0228 §S6): separa el
 *  contexto verificado por PoP/WYSIWYS de los campos de entrada libre del
 *  usuario listados en `untrustedInputPaths`. */
export function isolateUntrustedActionData(
    action: SignedClientAction,
): IsolatedActionForAgent {
    const payload = action.payload ?? {};
    const paths = Array.isArray(action.untrustedInputPaths)
        ? action.untrustedInputPaths.filter((p) => typeof p === "string" && p.length > 0)
        : [];
    const untrustedUserData: Record<string, unknown> = {};
    for (let i = 0; i < paths.length; i++) {
        const p = paths[i];
        const val = readPointer(payload, p);
        if (val !== undefined) untrustedUserData[p] = val;
    }
    const systemPayload = paths.length > 0
        ? cloneAndRedact(payload, paths)
        : { ...payload };
    return {
        verifiedContext: {
            sessionId: action.sessionId,
            surfaceId: action.surfaceId,
            frameHash: action.frameHash,
            actionSeq: action.actionSeq,
            ts: action.ts,
            kind: action.kind,
            ...(action.platform ? { platform: action.platform } : {}),
            systemPayload,
        },
        untrustedUserData,
    };
}
