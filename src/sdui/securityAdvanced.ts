// src/sdui/securityAdvanced.ts — HPKE (RFC 9180), agilidad criptográfica
// híbrida PQC (`ed25519+ml-dsa-65`, FIPS 204) y Transparency Log con
// pruebas de inclusión Merkle (ADR-0236 §S7). 100 % DOM-free.

import { diagnostic, type Diagnostic } from "./diagnostics";
import { sha256Bytes, sha256Hex, utf8Encode } from "./hash";
import { jcsStringify } from "./jcs";
import { SIG_DOMAINS, type SduiSig, type VerifyFn } from "./sign";
import type { SduiSigner } from "./signer";

export type HpkeCipherSuite =
    | "DHKEM-X25519-HKDF-SHA256/HKDF-SHA256/AES-256-GCM"
    | "DHKEM-X25519-HKDF-SHA256/HKDF-SHA256/ChaCha20Poly1305";

/** Payload confidencial cifrado con HPKE opt-in (RFC 9180) para superficies
 *  con PII en tránsito por relays/CDNs compartidos. */
export type HpkeSealedPayload = {
    v: 1;
    suite: HpkeCipherSuite;
    /** Clave pública efímera encapsulada (`enc`, base64url). */
    enc: string;
    /** Associated Data canónico con domain separation `elur.hpke.aad.v1\0`. */
    aad: string;
    /** Ciphertext autenticado (`ct`, base64url). */
    ct: string;
    /** Identificador opcional de la clave de destinatario. */
    kid?: string;
};

export interface HpkeProvider {
    readonly suite: HpkeCipherSuite;
    seal(
        recipientPublicKey: string,
        plaintext: string,
        aad: string,
    ): Promise<{ enc: string; ct: string }> | { enc: string; ct: string };
    open(
        recipientSecretRef: string,
        enc: string,
        ct: string,
        aad: string,
    ): Promise<string> | string;
}

/** Construye el AAD normativo con separación de dominio para vincular un
 *  ciphertext HPKE al contexto exacto (`aud`, `docId`/`surfaceId`, `seq`). */
export function hpkeAadForEnvelope(meta: {
    aud?: string;
    docId?: string;
    surfaceId?: string;
    tenant?: string;
    seq?: number;
}): string {
    const obj: Record<string, unknown> = {};
    if (meta.aud !== undefined) obj.aud = meta.aud;
    if (meta.docId !== undefined) obj.docId = meta.docId;
    if (meta.surfaceId !== undefined) obj.surfaceId = meta.surfaceId;
    if (meta.tenant !== undefined) obj.tenant = meta.tenant;
    if (meta.seq !== undefined) obj.seq = meta.seq;
    return SIG_DOMAINS.hpkeAadV1 + jcsStringify(obj);
}

/** Cifra un objeto JSON serializable (envelope/frame/dataModel sensible)
 *  vinculándolo al AAD normativo. */
export async function sealSensitivePayload(
    payload: unknown,
    recipientPublicKey: string,
    aad: string,
    provider: HpkeProvider,
    kid?: string,
): Promise<HpkeSealedPayload> {
    const plaintext = jcsStringify(payload);
    const { enc, ct } = await provider.seal(recipientPublicKey, plaintext, aad);
    const out: HpkeSealedPayload = {
        v: 1,
        suite: provider.suite,
        enc,
        aad,
        ct,
    };
    if (kid) out.kid = kid;
    return out;
}

/** Descifra un `HpkeSealedPayload` verificando fail-closed que versión,
 *  suite y AAD coincidan exactamente con el contexto esperado. */
export async function openSensitivePayload<T = unknown>(
    sealed: HpkeSealedPayload,
    recipientSecretRef: string,
    expectedAad: string,
    provider: HpkeProvider,
): Promise<{ ok: true; payload: T } | { ok: false; diagnostics: Diagnostic[] }> {
    if (!sealed || sealed.v !== 1 || typeof sealed.enc !== "string" || typeof sealed.ct !== "string") {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.hpke.shape", "intent-auth", "error",
                "payload HPKE malformado o versión no soportada")],
        };
    }
    if (sealed.suite !== provider.suite) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.hpke.suite_mismatch", "intent-auth", "error",
                `suite HPKE incompatible: ${sealed.suite} !== ${provider.suite}`)],
        };
    }
    if (sealed.aad !== expectedAad) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.hpke.aad_mismatch", "intent-auth", "error",
                "AAD del ciphertext HPKE no coincide con el contexto esperado")],
        };
    }
    try {
        const plain = await provider.open(recipientSecretRef, sealed.enc, sealed.ct, expectedAad);
        return { ok: true, payload: JSON.parse(plain) as T };
    } catch {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.hpke.open_failed", "intent-auth", "error",
                "fallo al autenticar/descifrar payload HPKE")],
        };
    }
}

export type PqcVerifyFn = (
    payload: string,
    pqcSig: string,
    pqcKey: string,
) => boolean | Promise<boolean>;

/** Verifica una firma híbrida `ed25519+ml-dsa-65` (o clásica `ed25519`)
 *  exigiendo que **ambas** componentes verifiquen cuando `alg` es híbrido
 *  (o cuando `requireHybrid: true`). Fail-closed. */
export async function verifyHybridSignature(
    payload: string,
    sig: SduiSig,
    ed25519Verify: VerifyFn,
    pqcVerify?: PqcVerifyFn,
    opts?: { requireHybrid?: boolean },
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    if (opts?.requireHybrid && sig.alg !== "ed25519+ml-dsa-65") {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.sig.pqc_required", "intent-auth", "error",
                "la política exige firma híbrida ed25519+ml-dsa-65")],
        };
    }
    const classicOk = await ed25519Verify(payload, sig);
    if (!classicOk) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.sig.invalid", "intent-auth", "error",
                "firma Ed25519 inválida")],
        };
    }
    if (sig.alg === "ed25519+ml-dsa-65") {
        if (!sig.pqcSig || !sig.pqcKey) {
            return {
                ok: false,
                diagnostics: [diagnostic("sdui.sig.pqc_missing", "intent-auth", "error",
                    "pqcSig o pqcKey ausente en firma híbrida")],
            };
        }
        if (!pqcVerify) {
            return {
                ok: false,
                diagnostics: [diagnostic("sdui.sig.pqc_unavailable", "intent-auth", "error",
                    "verificador ML-DSA-65 no provisto para firma híbrida")],
            };
        }
        const pqcOk = await pqcVerify(payload, sig.pqcSig, sig.pqcKey);
        if (!pqcOk) {
            return {
                ok: false,
                diagnostics: [diagnostic("sdui.sig.pqc_invalid", "intent-auth", "error",
                    "componente ML-DSA-65 inválida en firma híbrida")],
            };
        }
    }
    return { ok: true, diagnostics: [] };
}

// ---------------------------------------------------------------------------
// Transparency Log (Merkle Tree append-only estilo RFC 6962, ADR-0236 §S7)
// ---------------------------------------------------------------------------

export type TransparencyEntry = {
    ts: number;
    kind: "envelope" | "a2ui" | "action" | "keyset" | "epoch-reset";
    kid: string;
    payloadHash: string;
    surfaceId?: string;
    docId?: string;
    modelId?: string;
    promptHash?: string;
    traceId?: string;
};

export type MerkleAuditStep = {
    side: "left" | "right";
    hash: string;
};

export type MerkleInclusionProof = {
    index: number;
    size: number;
    leafHash: string;
    root: string;
    auditPath: MerkleAuditStep[];
};

export type SignedAuditCheckpoint = {
    v: 1;
    size: number;
    root: string;
    ts: number;
    sig: SduiSig;
};

function hexToBytes(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

function bytesToHex(bytes: Uint8Array): string {
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        out += hex[b >>> 4] + hex[b & 0xf];
    }
    return out;
}

/** Hash de hoja Merkle con prefijo `0x00` (protección contra second-preimage). */
export function merkleLeafHash(entry: TransparencyEntry): string {
    const body = utf8Encode(jcsStringify(entry));
    const buf = new Uint8Array(1 + body.length);
    buf[0] = 0x00;
    buf.set(body, 1);
    return bytesToHex(sha256Bytes(buf));
}

/** Hash de nodo interno Merkle con prefijo `0x01`. */
export function merkleNodeHash(leftHex: string, rightHex: string): string {
    const l = hexToBytes(leftHex);
    const r = hexToBytes(rightHex);
    const buf = new Uint8Array(1 + l.length + r.length);
    buf[0] = 0x01;
    buf.set(l, 1);
    buf.set(r, 1 + l.length);
    return bytesToHex(sha256Bytes(buf));
}

function largestPowerOfTwoLessThan(n: number): number {
    let k = 1;
    while ((k << 1) < n) k <<= 1;
    return k;
}

function computeSubtreeRoot(leaves: readonly string[], start: number, end: number): string {
    const len = end - start;
    if (len === 0) return sha256Hex(new Uint8Array(0));
    if (len === 1) return leaves[start];
    const split = largestPowerOfTwoLessThan(len);
    const left = computeSubtreeRoot(leaves, start, start + split);
    const right = computeSubtreeRoot(leaves, start + split, end);
    return merkleNodeHash(left, right);
}

function buildInclusionPath(
    leaves: readonly string[],
    start: number,
    end: number,
    index: number,
    path: MerkleAuditStep[],
): void {
    const len = end - start;
    if (len <= 1) return;
    const split = largestPowerOfTwoLessThan(len);
    if (index < start + split) {
        buildInclusionPath(leaves, start, start + split, index, path);
        path.push({
            side: "right",
            hash: computeSubtreeRoot(leaves, start + split, end),
        });
    } else {
        buildInclusionPath(leaves, start + split, end, index, path);
        path.push({
            side: "left",
            hash: computeSubtreeRoot(leaves, start, start + split),
        });
    }
}

/** Verifica una prueba de inclusión Merkle sin acceso al árbol completo. */
export function verifyMerkleProof(proof: MerkleInclusionProof): boolean {
    if (!proof || proof.size <= 0 || proof.index < 0 || proof.index >= proof.size) {
        return false;
    }
    let cur = proof.leafHash;
    for (let i = 0; i < proof.auditPath.length; i++) {
        const step = proof.auditPath[i];
        cur = step.side === "left"
            ? merkleNodeHash(step.hash, cur)
            : merkleNodeHash(cur, step.hash);
    }
    return cur === proof.root;
}

export function auditCheckpointSigPayload(cp: { v: 1; size: number; root: string; ts: number }): string {
    return SIG_DOMAINS.auditCheckpointV1 + jcsStringify({
        v: cp.v,
        size: cp.size,
        root: cp.root,
        ts: cp.ts,
    });
}

export interface TransparencyLog {
    append(entry: TransparencyEntry): { index: number; leafHash: string; root: string; size: number };
    size(): number;
    root(): string;
    entries(): readonly TransparencyEntry[];
    inclusionProof(index: number): MerkleInclusionProof | null;
    signCheckpoint(signer: SduiSigner, ts?: number): Promise<SignedAuditCheckpoint>;
}

/** Transparency Log append-only en memoria con Merkle Tree RFC 6962. */
export function createTransparencyLog(): TransparencyLog {
    const items: TransparencyEntry[] = [];
    const leaves: string[] = [];

    return {
        append(entry) {
            const index = items.length;
            const lh = merkleLeafHash(entry);
            items.push(entry);
            leaves.push(lh);
            return {
                index,
                leafHash: lh,
                root: computeSubtreeRoot(leaves, 0, leaves.length),
                size: leaves.length,
            };
        },
        size() {
            return leaves.length;
        },
        root() {
            return computeSubtreeRoot(leaves, 0, leaves.length);
        },
        entries() {
            return items.slice();
        },
        inclusionProof(index) {
            if (index < 0 || index >= leaves.length) return null;
            const auditPath: MerkleAuditStep[] = [];
            buildInclusionPath(leaves, 0, leaves.length, index, auditPath);
            return {
                index,
                size: leaves.length,
                leafHash: leaves[index],
                root: computeSubtreeRoot(leaves, 0, leaves.length),
                auditPath,
            };
        },
        async signCheckpoint(signer, ts = Date.now()) {
            const base = {
                v: 1 as const,
                size: leaves.length,
                root: computeSubtreeRoot(leaves, 0, leaves.length),
                ts,
            };
            const payload = auditCheckpointSigPayload(base);
            const sig = await signer.sign(payload);
            return { ...base, sig };
        },
    };
}
