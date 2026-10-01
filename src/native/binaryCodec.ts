// CONTRATO — codec binario opt-in (ADR-0106). DOM-free.
// Serialización flat little-endian de args/results sobre el ring CESM
// en vez de JSON: la capability `elur.binary-codec` lo declara en el
// def y el host lo negocia en el handshake (`hello.capabilities`
// contiene "binaryCodec"). El transporte es `{$bin:"<region>",len}`:
// los bytes viajan por la región ring, el marcador por el canal de
// Commands normal. El host responde en binario solo a quien habló
// binario (request-scoped, §2.3 del ADR).
// Formato (tag u8 + payload LE):
//   0x00 null · 0x01 false · 0x02 true · 0x03 f64 (8B IEEE754)
//   0x04 string: u32 len + UTF-8 · 0x05 array: u32 n + items
//   0x06 object: u32 n + (u16 klen + utf8 key + value)*
// UTF-8 manual — TextEncoder/TextDecoder están prohibidos en código
// embebido (AGENTS §convenciones).

export const BINARY_CODEC_CAPABILITY = "elur.binary-codec";

/** Marcador wire: args/result cuyo payload está en la región ring. */
export type BinMarker = { $bin: string; len: number };

export function isBinMarker(v: unknown): v is BinMarker {
    return !!v && typeof v === "object" &&
        typeof (v as BinMarker).$bin === "string" &&
        typeof (v as BinMarker).len === "number";
}

const T_NULL = 0, T_FALSE = 1, T_TRUE = 2, T_F64 = 3,
    T_STR = 4, T_ARR = 5, T_OBJ = 6;

// IEEE754 f64 sin DataView (DOM-free): descomposición por potencias.
function pushF64(out: number[], v: number) {
    if (Number.isNaN(v)) { out.push(0, 0, 0, 0, 0, 0, 0xF8, 0x7F); return; }
    let sign = 0;
    if (v < 0 || (v === 0 && 1 / v < 0)) { sign = 0x80; v = -v; }
    if (v === Infinity) { out.push(0, 0, 0, 0, 0, 0, 0xF0, 0x7F | sign); return; }
    if (v === 0) { out.push(0, 0, 0, 0, 0, 0, 0, sign); return; }
    let e = Math.floor(Math.log(v) / Math.LN2) + 1;
    let m = v / Math.pow(2, e);              // mantisa objetivo [0.5, 1)
    if (m < 0.5) { m *= 2; e--; }            // Math.log sobrestimó
    else if (m >= 1) { m /= 2; e++; }        // subestimó (potencias de 2)
    let biased = e + 1022;   // v = m·2^e = (2m)·2^(e-1) → E-1023 = e-1
    let frac: number;
    if (biased <= 0) {                       // subnormal
        biased = 0;
        // v·2^1074 en dos pasos — 2^1074 desborda a Infinity.
        frac = (v * Math.pow(2, 537)) * Math.pow(2, 537);
    } else if (biased >= 2047) {             // overflow → inf
        biased = 2047; frac = 0;
    } else {
        // Campo mantissa = significand sin el 1 implícito: (2m-1)·2⁵².
        frac = (2 * m - 1) * Math.pow(2, 52);
    }
    const lo = frac % 4294967296;
    const hi = Math.floor(frac / 4294967296);
    out.push(
        lo & 0xFF, (lo >>> 8) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 24) & 0xFF,
        hi & 0xFF, (hi >>> 8) & 0xFF,
        ((hi >>> 16) & 0x0F) | ((biased & 0x0F) << 4),
        (biased >> 4) | sign,
    );
}

function readF64(b: number[], i: number): { v: number; i: number } {
    if (i + 8 > b.length) throw new Error("[bincodec] fin de buffer en f64");
    const lo = b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
    const hi = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24);
    const sign = (hi >>> 31) ? -1 : 1;
    const exp = (hi >>> 20) & 0x7FF;
    const frac = (hi & 0xFFFFF) * 4294967296 + (lo >>> 0);
    let v: number;
    if (exp === 0x7FF) v = frac ? NaN : sign * Infinity;
    else if (exp === 0) v = sign * frac * Math.pow(2, -1074);
    else v = sign * (frac + 4503599627370496) * Math.pow(2, exp - 1075);
    return { v, i: i + 8 };
}

function utf8Encode(s: string, out: number[]) {
    for (let i = 0; i < s.length; i++) {
        let c = s.charCodeAt(i);
        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1);
            if (d >= 0xDC00 && d <= 0xDFFF) {
                c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00);
                i++;
            }
        }
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        else if (c < 0x10000) {
            out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
        } else {
            out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F),
                0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
        }
    }
}

function utf8Decode(b: number[], i: number, len: number): string {
    let s = "";
    const end = i + len;
    while (i < end) {
        const c = b[i];
        let cp: number;
        if (c < 0x80) { cp = c; i += 1; }
        else if (c < 0xE0) { cp = ((c & 0x1F) << 6) | (b[i + 1] & 0x3F); i += 2; }
        else if (c < 0xF0) {
            cp = ((c & 0x0F) << 12) | ((b[i + 1] & 0x3F) << 6) | (b[i + 2] & 0x3F);
            i += 3;
        } else {
            cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3F) << 12) |
                ((b[i + 2] & 0x3F) << 6) | (b[i + 3] & 0x3F);
            i += 4;
        }
        if (cp < 0x10000) s += String.fromCharCode(cp);
        else {
            cp -= 0x10000;
            s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
        }
    }
    return s;
}

function pushU32(out: number[], v: number) {
    out.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF);
}
function pushU16(out: number[], v: number) { out.push(v & 0xFF, (v >>> 8) & 0xFF); }
function readU32(b: number[], i: number): number {
    return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

/** Codifica un valor JSON-able a bytes. Devuelve null para valores no
 *  representables (undefined, function, bigint, ciclos) — el llamador
 *  cae a JSON (degradación graceful, no silencio). */
export function encodeBin(value: unknown): number[] | null {
    const out: number[] = [];
    try {
        if (!writeVal(value, out, 0)) return null;
    } catch {
        return null; // ciclo → JSON
    }
    return out;
}

function writeVal(v: unknown, out: number[], depth: number): boolean {
    if (depth > 64) return false;
    if (v === null || v === undefined) { out.push(T_NULL); return true; }
    if (v === false) { out.push(T_FALSE); return true; }
    if (v === true) { out.push(T_TRUE); return true; }
    if (typeof v === "number") { out.push(T_F64); pushF64(out, v); return true; }
    if (typeof v === "string") {
        out.push(T_STR);
        const bytes: number[] = [];
        utf8Encode(v, bytes);
        pushU32(out, bytes.length);
        for (const b of bytes) out.push(b);
        return true;
    }
    if (Array.isArray(v)) {
        out.push(T_ARR);
        pushU32(out, v.length);
        for (const it of v) if (!writeVal(it, out, depth + 1)) return false;
        return true;
    }
    if (typeof v === "object") {
        const keys = Object.keys(v as Record<string, unknown>);
        out.push(T_OBJ);
        pushU32(out, keys.length);
        for (const k of keys) {
            const kb: number[] = [];
            utf8Encode(k, kb);
            if (kb.length > 0xFFFF) return false;
            pushU16(out, kb.length);
            for (const b of kb) out.push(b);
            if (!writeVal((v as Record<string, unknown>)[k], out, depth + 1)) {
                return false;
            }
        }
        return true;
    }
    return false; // function/symbol/bigint — no representable
}

/** Decodifica bytes → valor. Malformed → excepción (fail-loud). */
export function decodeBin(b: number[] | Uint8Array): unknown {
    const buf = Array.isArray(b) ? b : Array.prototype.slice.call(b);
    const r = readVal(buf, 0, 0);
    if (r.i !== buf.length) {
        throw new Error("[bincodec] trailing bytes tras el valor raíz");
    }
    return r.v;
}

function readVal(b: number[], i: number, depth: number): { v: unknown; i: number } {
    if (depth > 64) throw new Error("[bincodec] profundidad máxima");
    if (i >= b.length) throw new Error("[bincodec] fin de buffer");
    const tag = b[i++];
    switch (tag) {
        case T_NULL: return { v: null, i };
        case T_FALSE: return { v: false, i };
        case T_TRUE: return { v: true, i };
        case T_F64: return readF64(b, i);
        case T_STR: {
            const len = readU32(b, i); i += 4;
            const s = utf8Decode(b, i, len);
            return { v: s, i: i + len };
        }
        case T_ARR: {
            const n = readU32(b, i); i += 4;
            const a: unknown[] = [];
            for (let k = 0; k < n; k++) {
                const r = readVal(b, i, depth + 1);
                a.push(r.v); i = r.i;
            }
            return { v: a, i };
        }
        case T_OBJ: {
            const n = readU32(b, i); i += 4;
            const o: Record<string, unknown> = {};
            for (let k = 0; k < n; k++) {
                const klen = b[i] | (b[i + 1] << 8); i += 2;
                const key = utf8Decode(b, i, klen); i += klen;
                const r = readVal(b, i, depth + 1);
                o[key] = r.v; i = r.i;
            }
            return { v: o, i };
        }
        default:
            throw new Error("[bincodec] tag desconocido " + tag);
    }
}
