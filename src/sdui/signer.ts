// src/sdui/signer.ts — interfaz Signer pluggable (KMS/HSM/Vault/File) y
// verificación RFC 9421 HTTP Message Signatures (ADR-0228 §S2). DOM-free.

import type { SduiEnvelope } from "./envelope";
import { sha256Base64Url } from "./hash";
import {
    a2uiSigPayload, sigPayload,
    type SduiSig, type SignedA2uiFrame, type VerifyFn,
} from "./sign";

/** Interfaz pluggable de firma (ADR-0228 §S2): desacopla emisión de UI de
 *  cualquier PEM en disco. Implementable sobre AWS KMS, GCP KMS, Azure Key
 *  Vault, HashiCorp Vault Transit, HSM/PKCS#11 o llave efímera en memoria. */
export type SduiSigner = {
    readonly alg: "ed25519";
    kid(): string;
    publicKey(): string;
    sign(payload: string): Promise<SduiSig>;
};

/** Firma un `SduiEnvelope` usando un `SduiSigner` pluggable sin mutar el original. */
export async function signEnvelopeWith(
    env: SduiEnvelope,
    signer: SduiSigner,
    chain?: unknown[],
): Promise<SduiEnvelope> {
    const base: Record<string, unknown> = {};
    const entries = Object.entries(env as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sig") base[entries[i][0]] = entries[i][1];
    }
    const clean = base as unknown as SduiEnvelope;
    const sig = await signer.sign(sigPayload(clean));
    if (chain && chain.length > 0) sig.chain = chain;
    return { ...clean, sig };
}

/** Firma un `SignedA2uiFrame` usando un `SduiSigner` pluggable sin mutar el original. */
export async function signA2uiFrameWith(
    frame: SignedA2uiFrame,
    signer: SduiSigner,
    chain?: unknown[],
): Promise<SignedA2uiFrame> {
    const base: Record<string, unknown> = {};
    const entries = Object.entries(frame as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sig") base[entries[i][0]] = entries[i][1];
    }
    const clean = base as unknown as SignedA2uiFrame;
    const sig = await signer.sign(a2uiSigPayload(clean));
    if (chain && chain.length > 0) sig.chain = chain;
    return { ...clean, sig };
}

export type Rfc9421RequestMeta = {
    method: string;
    path: string;
    authority?: string;
    body?: string;
    headers: Record<string, string | undefined>;
};

export type ParsedRfc9421Input = {
    label: string;
    components: string[];
    created?: number;
    expires?: number;
    keyid?: string;
    alg?: string;
    rawParams: string;
};

/** Calcula el header `content-digest` estándar (RFC 9530): `sha-256=:<b64url>:`. */
export function computeContentDigest(body: string): string {
    return `sha-256=:${sha256Base64Url(body)}:`;
}

/** Parsea `Signature-Input: sig1=("@method" "@path" "content-digest");created=...;keyid="...";alg="ed25519"`. */
export function parseRfc9421SignatureInput(
    header: string,
): ParsedRfc9421Input | null {
    const eq = header.indexOf("=");
    if (eq <= 0) return null;
    const label = header.slice(0, eq).trim();
    const rest = header.slice(eq + 1).trim();
    if (!rest.startsWith("(")) return null;
    const close = rest.indexOf(")");
    if (close < 0) return null;
    const inner = rest.slice(1, close).trim();
    const components: string[] = [];
    if (inner.length > 0) {
        const re = /"([^"]+)"/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(inner)) !== null) components.push(m[1]);
    }
    const rawParams = rest.slice(close + 1);
    let created: number | undefined;
    let expires: number | undefined;
    let keyid: string | undefined;
    let alg: string | undefined;
    const parts = rawParams.split(";").slice(1);
    for (let i = 0; i < parts.length; i++) {
        const p = parts[i].trim();
        const peq = p.indexOf("=");
        if (peq <= 0) continue;
        const k = p.slice(0, peq).trim();
        let v = p.slice(peq + 1).trim();
        if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
        if (k === "created") {
            const n = Number(v);
            if (Number.isFinite(n)) created = n;
        } else if (k === "expires") {
            const n = Number(v);
            if (Number.isFinite(n)) expires = n;
        } else if (k === "keyid") {
            keyid = v;
        } else if (k === "alg") {
            alg = v;
        }
    }
    return { label, components, created, expires, keyid, alg, rawParams };
}

/** Construye la signature base canónica RFC 9421 §2.5. */
export function buildRfc9421SignatureBase(
    req: Rfc9421RequestMeta,
    input: ParsedRfc9421Input,
): string {
    const lowerHeaders: Record<string, string> = {};
    const entries = Object.entries(req.headers);
    for (let i = 0; i < entries.length; i++) {
        const val = entries[i][1];
        if (typeof val === "string") {
            lowerHeaders[entries[i][0].toLowerCase()] = val.trim();
        }
    }
    const lines: string[] = [];
    for (let i = 0; i < input.components.length; i++) {
        const comp = input.components[i];
        let val = "";
        if (comp === "@method") val = req.method.toUpperCase();
        else if (comp === "@path") val = req.path;
        else if (comp === "@authority") val = req.authority ?? lowerHeaders["host"] ?? "";
        else val = lowerHeaders[comp.toLowerCase()] ?? "";
        lines.push(`"${comp}": ${val}`);
    }
    const compList = input.components.map((c) => `"${c}"`).join(" ");
    lines.push(`"@signature-params": (${compList})${input.rawParams}`);
    return lines.join("\n");
}

/** Construye headers `content-digest`, `signature-input` y `signature` RFC 9421
 *  usando un `SduiSigner` Ed25519 (ADR-0228 §S2). */
export async function signRfc9421Request(
    req: { method: string; path: string; authority?: string; body?: string },
    signer: SduiSigner,
    opts?: { nowSec?: number; ttlSec?: number; label?: string },
): Promise<Record<string, string>> {
    const label = opts?.label ?? "sig1";
    const created = opts?.nowSec ?? Math.floor(Date.now() / 1000);
    const expires = created + (opts?.ttlSec ?? 300);
    const digest = computeContentDigest(req.body ?? "");
    const components = ["@method", "@path", "content-digest"];
    const rawParams =
        `;created=${created};expires=${expires};keyid="${signer.kid()}";alg="ed25519"`;
    const parsed: ParsedRfc9421Input = {
        label,
        components,
        created,
        expires,
        keyid: signer.kid(),
        alg: "ed25519",
        rawParams,
    };
    const base = buildRfc9421SignatureBase(
        { ...req, headers: { "content-digest": digest } },
        parsed,
    );
    const sig = await signer.sign(base);
    return {
        "content-digest": digest,
        "signature-input": `${label}=(${components.map((c) => `"${c}"`).join(" ")})${rawParams}`,
        "signature": `${label}=:${sig.sig}:`,
    };
}

/** Verifica una petición HTTP firmada con RFC 9421 Ed25519 contra `trustedPublishers`. */
export async function verifyRfc9421Request(
    req: Rfc9421RequestMeta,
    verify: VerifyFn,
    trustedPublishers: Record<string, string>,
    opts?: { nowSec?: number; maxAgeSec?: number },
): Promise<{ ok: boolean; keyid?: string; error?: string }> {
    const lower: Record<string, string> = {};
    const entries = Object.entries(req.headers);
    for (let i = 0; i < entries.length; i++) {
        const val = entries[i][1];
        if (typeof val === "string") lower[entries[i][0].toLowerCase()] = val;
    }
    const sigInputRaw = lower["signature-input"];
    const sigRaw = lower["signature"];
    if (!sigInputRaw || !sigRaw) {
        return { ok: false, error: "faltan headers Signature-Input / Signature" };
    }
    const parsed = parseRfc9421SignatureInput(sigInputRaw);
    if (!parsed || !parsed.keyid) {
        return { ok: false, error: "Signature-Input inválido o sin keyid" };
    }
    if (parsed.alg && parsed.alg !== "ed25519") {
        return { ok: false, error: `algoritmo no soportado: ${parsed.alg}` };
    }
    if (!parsed.components.includes("@method") ||
        !parsed.components.includes("@path") ||
        !parsed.components.includes("content-digest")) {
        return { ok: false, error: "componentes mínimos requeridos: @method, @path, content-digest" };
    }
    const expectedDigest = computeContentDigest(req.body ?? "");
    if ((lower["content-digest"] ?? "").trim() !== expectedDigest) {
        return { ok: false, error: "content-digest no coincide con el body" };
    }
    const now = opts?.nowSec ?? Math.floor(Date.now() / 1000);
    const maxAge = opts?.maxAgeSec ?? 300;
    if (parsed.created === undefined || !Number.isFinite(parsed.created)) {
        return { ok: false, error: "firma RFC 9421 sin parámetro obligatorio created" };
    }
    if (Math.abs(now - parsed.created) > maxAge) {
        return { ok: false, error: "firma RFC 9421 fuera de ventana temporal" };
    }
    if (parsed.expires !== undefined && now > parsed.expires) {
        return { ok: false, error: "firma RFC 9421 expirada" };
    }
    const pub = trustedPublishers[parsed.keyid];
    if (!pub) {
        return { ok: false, error: `keyid "${parsed.keyid}" no autorizado` };
    }
    const sigPrefix = `${parsed.label}=:`;
    const idx = sigRaw.indexOf(sigPrefix);
    if (idx < 0) {
        return { ok: false, error: `label "${parsed.label}" ausente en Signature` };
    }
    const start = idx + sigPrefix.length;
    const end = sigRaw.indexOf(":", start);
    if (end < 0) {
        return { ok: false, error: "delimitador de byte-sequence ausente en Signature" };
    }
    const sigB64 = sigRaw.slice(start, end);
    const base = buildRfc9421SignatureBase(req, parsed);
    let ok = false;
    try {
        ok = await verify(base, {
            alg: "ed25519",
            kid: parsed.keyid,
            key: pub,
            sig: sigB64,
        });
    } catch {
        ok = false;
    }
    return ok
        ? { ok: true, keyid: parsed.keyid }
        : { ok: false, error: "firma Ed25519 RFC 9421 inválida" };
}
