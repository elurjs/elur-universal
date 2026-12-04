// src/sdui/cbor.ts — CBOR determinista (RFC 8949 §4.2) + COSE_Sign1 (RFC 9052).
// ADR-0227: transporte binario opcional negociable vía
// `Accept: application/elur-sdui+cbor`. DOM-free, sin BigInt ni dependencias.

import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from "./hash";
import type { SduiSig } from "./sign";

export const CBOR_MEDIA_TYPE = "application/elur-sdui+cbor";

/** Tag CBOR de COSE_Sign1 (RFC 9052 §2). */
export const COSE_SIGN1_TAG = 18;
/** Algoritmo EdDSA en IANA COSE Algorithms (-8). */
export const COSE_ALG_EDDSA = -8;
/** Header privado para la clave pública Ed25519 raw (32 bytes). */
export const COSE_HDR_PUBKEY = -65537;

function writeHead(out: number[], major: number, val: number): void {
    const mt = major << 5;
    if (val < 24) {
        out.push(mt | val);
    } else if (val < 0x100) {
        out.push(mt | 24, val);
    } else if (val < 0x10000) {
        out.push(mt | 25, (val >> 8) & 0xff, val & 0xff);
    } else if (val <= 0xffffffff) {
        out.push(
            mt | 26,
            (val >>> 24) & 0xff,
            (val >>> 16) & 0xff,
            (val >>> 8) & 0xff,
            val & 0xff,
        );
    } else {
        const hi = Math.floor(val / 0x100000000);
        const lo = val - hi * 0x100000000;
        out.push(
            mt | 27,
            (hi >>> 24) & 0xff,
            (hi >>> 16) & 0xff,
            (hi >>> 8) & 0xff,
            hi & 0xff,
            (lo >>> 24) & 0xff,
            (lo >>> 16) & 0xff,
            (lo >>> 8) & 0xff,
            lo & 0xff,
        );
    }
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
    const len = a.length < b.length ? a.length : b.length;
    for (let i = 0; i < len; i++) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
}

function encodeAny(out: number[], v: unknown): void {
    if (v === null) {
        out.push(0xf6);
        return;
    }
    if (v === false) {
        out.push(0xf4);
        return;
    }
    if (v === true) {
        out.push(0xf5);
        return;
    }
    const t = typeof v;
    if (t === "number") {
        const n = v as number;
        if (!isFinite(n)) throw new TypeError("CBOR: non-finite number");
        if (n === 0) {
            out.push(0x00);
            return;
        }
        if (Math.floor(n) === n && n >= -9007199254740991 && n <= 9007199254740991) {
            if (n >= 0) {
                writeHead(out, 0, n);
            } else {
                writeHead(out, 1, -1 - n);
            }
            return;
        }
        const buf = new ArrayBuffer(8);
        new DataView(buf).setFloat64(0, n, false);
        const fb = new Uint8Array(buf);
        out.push(0xfb, fb[0], fb[1], fb[2], fb[3], fb[4], fb[5], fb[6], fb[7]);
        return;
    }
    if (t === "string") {
        const b = utf8Encode(v as string);
        writeHead(out, 3, b.length);
        for (let i = 0; i < b.length; i++) out.push(b[i]);
        return;
    }
    if (v instanceof Uint8Array) {
        writeHead(out, 2, v.length);
        for (let i = 0; i < v.length; i++) out.push(v[i]);
        return;
    }
    if (Array.isArray(v)) {
        writeHead(out, 4, v.length);
        for (let i = 0; i < v.length; i++) {
            const item = v[i];
            encodeAny(out, item === undefined ? null : item);
        }
        return;
    }
    if (v instanceof CborTag) {
        writeHead(out, 6, v.tag);
        encodeAny(out, v.value);
        return;
    }
    if (v instanceof Map) {
        const entries: { k: Uint8Array; v: Uint8Array }[] = [];
        v.forEach((mv, mk) => {
            if (mv !== undefined) {
                entries.push({ k: cborEncode(mk), v: cborEncode(mv) });
            }
        });
        entries.sort((a, b) => compareBytes(a.k, b.k));
        writeHead(out, 5, entries.length);
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            for (let j = 0; j < e.k.length; j++) out.push(e.k[j]);
            for (let j = 0; j < e.v.length; j++) out.push(e.v[j]);
        }
        return;
    }
    if (t === "object") {
        const obj = v as Record<string, unknown>;
        const ks = Object.keys(obj);
        const entries: { k: Uint8Array; v: Uint8Array }[] = [];
        for (let i = 0; i < ks.length; i++) {
            const k = ks[i];
            const val = obj[k];
            const vt = typeof val;
            if (val === undefined || vt === "function" || vt === "symbol") continue;
            entries.push({ k: cborEncode(k), v: cborEncode(val) });
        }
        entries.sort((a, b) => compareBytes(a.k, b.k));
        writeHead(out, 5, entries.length);
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            for (let j = 0; j < e.k.length; j++) out.push(e.k[j]);
            for (let j = 0; j < e.v.length; j++) out.push(e.v[j]);
        }
        return;
    }
    throw new TypeError(`CBOR: unsupported type "${t}"`);
}

/** Etiqueta CBOR (major type 6) — p. ej. tag 18 para COSE_Sign1. */
export class CborTag {
    tag: number;
    value: unknown;
    constructor(tag: number, value: unknown) {
        this.tag = tag;
        this.value = value;
    }
}

/** Codifica un valor en CBOR determinista (RFC 8949 §4.2). */
export function cborEncode(value: unknown): Uint8Array {
    const out: number[] = [];
    encodeAny(out, value);
    return new Uint8Array(out);
}

/** Decodifica CBOR estricto (rechaza bytes sobrantes e items indefinidos). */
export function cborDecode(bytes: Uint8Array): unknown {
    let pos = 0;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const readArg = (ai: number): number => {
        if (ai < 24) return ai;
        if (ai === 24) {
            if (pos + 1 > bytes.length) throw new TypeError("CBOR: truncated u8");
            return bytes[pos++];
        }
        if (ai === 25) {
            if (pos + 2 > bytes.length) throw new TypeError("CBOR: truncated u16");
            const v = view.getUint16(pos, false);
            pos += 2;
            return v;
        }
        if (ai === 26) {
            if (pos + 4 > bytes.length) throw new TypeError("CBOR: truncated u32");
            const v = view.getUint32(pos, false);
            pos += 4;
            return v;
        }
        if (ai === 27) {
            if (pos + 8 > bytes.length) throw new TypeError("CBOR: truncated u64");
            const hi = view.getUint32(pos, false);
            const lo = view.getUint32(pos + 4, false);
            pos += 8;
            const v = hi * 0x100000000 + lo;
            if (!Number.isSafeInteger(v)) {
                throw new TypeError("CBOR: integer outside safe IEEE 754 range");
            }
            return v;
        }
        throw new TypeError(`CBOR: unsupported additional info ${ai}`);
    };

    const readAny = (): unknown => {
        if (pos >= bytes.length) throw new TypeError("CBOR: unexpected EOF");
        const ib = bytes[pos++];
        const major = ib >> 5;
        const ai = ib & 0x1f;
        if (major === 0) return readArg(ai);
        if (major === 1) return -1 - readArg(ai);
        if (major === 2) {
            const len = readArg(ai);
            if (pos + len > bytes.length) throw new TypeError("CBOR: truncated bstr");
            const slice = bytes.slice(pos, pos + len);
            pos += len;
            return slice;
        }
        if (major === 3) {
            const len = readArg(ai);
            if (pos + len > bytes.length) throw new TypeError("CBOR: truncated tstr");
            const slice = bytes.subarray(pos, pos + len);
            pos += len;
            return utf8Decode(slice);
        }
        if (major === 4) {
            const len = readArg(ai);
            const arr: unknown[] = new Array(len);
            for (let i = 0; i < len; i++) arr[i] = readAny();
            return arr;
        }
        if (major === 5) {
            const len = readArg(ai);
            const pairs: [unknown, unknown][] = new Array(len);
            let allStrings = true;
            for (let i = 0; i < len; i++) {
                const k = readAny();
                const val = readAny();
                if (typeof k !== "string") allStrings = false;
                pairs[i] = [k, val];
            }
            if (allStrings) {
                const obj: Record<string, unknown> = {};
                for (let i = 0; i < len; i++) {
                    obj[pairs[i][0] as string] = pairs[i][1];
                }
                return obj;
            }
            const m = new Map<unknown, unknown>();
            for (let i = 0; i < len; i++) m.set(pairs[i][0], pairs[i][1]);
            return m;
        }
        if (major === 6) {
            const tag = readArg(ai);
            return new CborTag(tag, readAny());
        }
        if (major === 7) {
            if (ai === 20) return false;
            if (ai === 21) return true;
            if (ai === 22) return null;
            if (ai === 26) {
                if (pos + 4 > bytes.length) throw new TypeError("CBOR: truncated f32");
                const f = view.getFloat32(pos, false);
                pos += 4;
                return f;
            }
            if (ai === 27) {
                if (pos + 8 > bytes.length) throw new TypeError("CBOR: truncated f64");
                const f = view.getFloat64(pos, false);
                pos += 8;
                return f;
            }
            throw new TypeError(`CBOR: unsupported simple/float ai=${ai}`);
        }
        throw new TypeError(`CBOR: invalid major ${major}`);
    };

    const res = readAny();
    if (pos !== bytes.length) {
        throw new TypeError("CBOR: trailing bytes");
    }
    return res;
}

/** RFC 9052 §4.4 Sig_structure para COSE_Sign1:
 *  `["Signature1", body_protected, external_aad, payload]`. */
export function coseSign1SigStructure(
    protectedHeader: Uint8Array,
    externalAad: Uint8Array,
    payload: Uint8Array,
): Uint8Array {
    return cborEncode(["Signature1", protectedHeader, externalAad, payload]);
}

export type DecodedCoseSign1 = {
    protectedHeader: Uint8Array;
    alg: number;
    kid?: string;
    key?: string;
    payload: Uint8Array;
    signature: Uint8Array;
    sig: SduiSig;
};

/** Empaqueta un payload CBOR + `SduiSig` en un objeto CBOR Tag 18 COSE_Sign1. */
export function encodeCoseSign1(
    payload: Uint8Array,
    sig: SduiSig,
): Uint8Array {
    const protMap = new Map<number, unknown>();
    protMap.set(1, COSE_ALG_EDDSA);
    if (sig.kid) protMap.set(4, utf8Encode(sig.kid));
    const protectedHeader = cborEncode(protMap);

    const unprotMap = new Map<number, unknown>();
    unprotMap.set(COSE_HDR_PUBKEY, base64UrlDecode(sig.key));
    const sigBytes = base64UrlDecode(sig.sig);

    return cborEncode(
        new CborTag(COSE_SIGN1_TAG, [
            protectedHeader,
            unprotMap,
            payload,
            sigBytes,
        ]),
    );
}

/** Construye los bytes `Sig_structure` que el firmante Ed25519 firma/verifica
 *  para un `COSE_Sign1` con `domain` como `external_aad`. */
export function coseSign1ToBeSigned(
    payload: Uint8Array,
    domain: string,
    kid?: string,
): { protectedHeader: Uint8Array; toBeSigned: Uint8Array } {
    const protMap = new Map<number, unknown>();
    protMap.set(1, COSE_ALG_EDDSA);
    if (kid) protMap.set(4, utf8Encode(kid));
    const protectedHeader = cborEncode(protMap);
    const toBeSigned = coseSign1SigStructure(
        protectedHeader,
        utf8Encode(domain),
        payload,
    );
    return { protectedHeader, toBeSigned };
}

/** Decodifica un CBOR Tag 18 COSE_Sign1 y reconstruye `SduiSig`. */
export function decodeCoseSign1(bytes: Uint8Array): DecodedCoseSign1 {
    const top = cborDecode(bytes);
    if (!(top instanceof CborTag) || top.tag !== COSE_SIGN1_TAG) {
        throw new TypeError("COSE_Sign1: expected CBOR tag 18");
    }
    const arr = top.value;
    if (!Array.isArray(arr) || arr.length !== 4) {
        throw new TypeError("COSE_Sign1: expected 4-element array");
    }
    const [protectedHeader, unprotected, payload, signature] = arr;
    if (
        !(protectedHeader instanceof Uint8Array) ||
        !(payload instanceof Uint8Array) ||
        !(signature instanceof Uint8Array)
    ) {
        throw new TypeError("COSE_Sign1: invalid element types");
    }
    const prot = protectedHeader.length > 0 ? cborDecode(protectedHeader) : new Map();
    const protMap = prot instanceof Map ? prot : new Map();
    const alg = protMap.get(1);
    if (alg !== COSE_ALG_EDDSA) {
        throw new TypeError(`COSE_Sign1: unsupported alg ${String(alg)}`);
    }
    const kidRaw = protMap.get(4);
    const kid = kidRaw instanceof Uint8Array ? utf8Decode(kidRaw) : undefined;
    const unprotMap = unprotected instanceof Map ? unprotected : new Map();
    const keyRaw = unprotMap.get(COSE_HDR_PUBKEY);
    if (!(keyRaw instanceof Uint8Array) || keyRaw.length !== 32) {
        throw new TypeError("COSE_Sign1: missing/invalid Ed25519 pubkey header");
    }
    const key = base64UrlEncode(keyRaw);
    const sig: SduiSig = {
        alg: "ed25519",
        key,
        ...(kid ? { kid } : {}),
        sig: base64UrlEncode(signature),
    };
    return { protectedHeader, alg, kid, key, payload, signature, sig };
}
