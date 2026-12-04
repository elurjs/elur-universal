// src/sdui/hash.ts — UTF-8, base64url y SHA-256 (FIPS 180-4) DOM-free.
// ADR-0227: primitiva criptográfica determinista ejecutable en V8, QuickJS-ng
// y Hermes sin TextEncoder/TextDecoder/Buffer/BigInt ni WebCrypto.

const B64U = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64U_REV = new Int16Array(128);
for (let i = 0; i < 128; i++) B64U_REV[i] = -1;
for (let i = 0; i < B64U.length; i++) B64U_REV[B64U.charCodeAt(i)] = i;

const HEX = "0123456789abcdef";

/** Codifica string JS (UTF-16) a bytes UTF-8 válidos; rechaza surrogates sueltos. */
export function utf8Encode(str: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < str.length; i++) {
        let cp = str.charCodeAt(i);
        if (cp < 0x80) {
            out.push(cp);
        } else if (cp < 0x800) {
            out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        } else if (cp >= 0xd800 && cp <= 0xdbff) {
            const lo = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
            if (lo < 0xdc00 || lo > 0xdfff) {
                throw new TypeError("UTF-8: lone high surrogate");
            }
            cp = 0x10000 + (((cp - 0xd800) << 10) | (lo - 0xdc00));
            i++;
            out.push(
                0xf0 | (cp >> 18),
                0x80 | ((cp >> 12) & 0x3f),
                0x80 | ((cp >> 6) & 0x3f),
                0x80 | (cp & 0x3f),
            );
        } else if (cp >= 0xdc00 && cp <= 0xdfff) {
            throw new TypeError("UTF-8: lone low surrogate");
        } else {
            out.push(
                0xe0 | (cp >> 12),
                0x80 | ((cp >> 6) & 0x3f),
                0x80 | (cp & 0x3f),
            );
        }
    }
    return new Uint8Array(out);
}

/** Decodifica bytes UTF-8 a string JS. */
export function utf8Decode(bytes: Uint8Array): string {
    let out = "";
    let i = 0;
    while (i < bytes.length) {
        const b0 = bytes[i++];
        if (b0 < 0x80) {
            out += String.fromCharCode(b0);
        } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
            const b1 = bytes[i++];
            out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            out += String.fromCharCode(
                ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f),
            );
        } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            const b3 = bytes[i++];
            const cp =
                (((b0 & 0x07) << 18) |
                    ((b1 & 0x3f) << 12) |
                    ((b2 & 0x3f) << 6) |
                    (b3 & 0x3f)) -
                0x10000;
            out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        } else {
            throw new TypeError("UTF-8: invalid byte sequence");
        }
    }
    return out;
}

/** Codifica bytes en base64url sin padding (RFC 4648 §5). */
export function base64UrlEncode(bytes: Uint8Array): string {
    let out = "";
    const len = bytes.length;
    let i = 0;
    while (i + 2 < len) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out +=
            B64U[(n >> 18) & 63] +
            B64U[(n >> 12) & 63] +
            B64U[(n >> 6) & 63] +
            B64U[n & 63];
        i += 3;
    }
    const rem = len - i;
    if (rem === 1) {
        const n = bytes[i];
        out += B64U[(n >> 2) & 63] + B64U[(n << 4) & 63];
    } else if (rem === 2) {
        const n = (bytes[i] << 8) | bytes[i + 1];
        out +=
            B64U[(n >> 10) & 63] +
            B64U[(n >> 4) & 63] +
            B64U[(n << 2) & 63];
    }
    return out;
}

/** Decodifica base64url (con o sin padding) a Uint8Array. */
export function base64UrlDecode(str: string): Uint8Array {
    let clean = str;
    while (clean.length > 0 && clean.charCodeAt(clean.length - 1) === 0x3d) {
        clean = clean.slice(0, -1);
    }
    const mod = clean.length % 4;
    if (mod === 1) throw new TypeError("base64url: invalid length");
    const outLen = Math.floor((clean.length * 3) / 4);
    const out = new Uint8Array(outLen);
    let oi = 0;
    let i = 0;
    const decodeChar = (idx: number): number => {
        const code = clean.charCodeAt(idx);
        const val = code < 128 ? B64U_REV[code] : -1;
        if (val < 0) throw new TypeError("base64url: invalid character");
        return val;
    };
    while (i + 3 < clean.length) {
        const n =
            (decodeChar(i) << 18) |
            (decodeChar(i + 1) << 12) |
            (decodeChar(i + 2) << 6) |
            decodeChar(i + 3);
        out[oi++] = (n >> 16) & 0xff;
        out[oi++] = (n >> 8) & 0xff;
        out[oi++] = n & 0xff;
        i += 4;
    }
    if (mod === 2) {
        const n = (decodeChar(i) << 6) | decodeChar(i + 1);
        out[oi++] = (n >> 4) & 0xff;
    } else if (mod === 3) {
        const n =
            (decodeChar(i) << 12) |
            (decodeChar(i + 1) << 6) |
            decodeChar(i + 2);
        out[oi++] = (n >> 10) & 0xff;
        out[oi++] = (n >> 2) & 0xff;
    }
    return out;
}

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 (FIPS 180-4) sobre bytes o string UTF-8. Devuelve 32 bytes. */
export function sha256Bytes(input: Uint8Array | string): Uint8Array {
    const msg = typeof input === "string" ? utf8Encode(input) : input;
    const len = msg.length;
    const paddedLen = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(msg);
    buf[len] = 0x80;
    const bitLenHi = Math.floor(len / 0x20000000) >>> 0;
    const bitLenLo = (len << 3) >>> 0;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, bitLenHi, false);
    view.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < paddedLen; off += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(off + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 =
                ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
                ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
                (w[i - 15] >>> 3);
            const s1 =
                ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
                ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
                (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        let f = h5;
        let g = h6;
        let h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, h0, false);
    outView.setUint32(4, h1, false);
    outView.setUint32(8, h2, false);
    outView.setUint32(12, h3, false);
    outView.setUint32(16, h4, false);
    outView.setUint32(20, h5, false);
    outView.setUint32(24, h6, false);
    outView.setUint32(28, h7, false);
    return out;
}

/** SHA-256 en base64url sin padding (43 caracteres). */
export function sha256Base64Url(input: Uint8Array | string): string {
    return base64UrlEncode(sha256Bytes(input));
}

/** SHA-256 en hexadecimal minúsculas (64 caracteres). */
export function sha256Hex(input: Uint8Array | string): string {
    const bytes = sha256Bytes(input);
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
        out += HEX[(bytes[i] >> 4) & 0xf] + HEX[bytes[i] & 0xf];
    }
    return out;
}
