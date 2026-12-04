// src/sdui/jcs.ts — RFC 8785 JSON Canonicalization Scheme (JCS), DOM-free.
// ADR-0227: serialización determinista cross-language (TS/JS/Go/Kotlin/C++)
// para payloads firmados SDUI/A2UI v2. Sin APIs de host ni TextEncoder.

const HEX = "0123456789abcdef";

/** Ordenación RFC 8785 §3.2.3 por UTF-16 code units (lexicográfico uint16). */
export function compareUtf16(a: string, b: string): number {
    const len = a.length < b.length ? a.length : b.length;
    for (let i = 0; i < len; i++) {
        const ca = a.charCodeAt(i);
        const cb = b.charCodeAt(i);
        if (ca !== cb) return ca - cb;
    }
    return a.length - b.length;
}

function escapeJcsString(s: string): string {
    let out = '"';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c === 0x22) {
            out += '\\"';
        } else if (c === 0x5c) {
            out += "\\\\";
        } else if (c === 0x08) {
            out += "\\b";
        } else if (c === 0x09) {
            out += "\\t";
        } else if (c === 0x0a) {
            out += "\\n";
        } else if (c === 0x0c) {
            out += "\\f";
        } else if (c === 0x0d) {
            out += "\\r";
        } else if (c < 0x20) {
            out += "\\u00" + HEX[(c >> 4) & 0xf] + HEX[c & 0xf];
        } else if (c >= 0xd800 && c <= 0xdbff) {
            const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
            if (next < 0xdc00 || next > 0xdfff) {
                throw new TypeError("JCS: lone high surrogate");
            }
            out += s[i] + s[i + 1];
            i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            throw new TypeError("JCS: lone low surrogate");
        } else {
            out += s[i];
        }
    }
    return out + '"';
}

function serializeNumber(n: number): string {
    if (!isFinite(n)) {
        throw new TypeError("JCS: non-finite number (NaN/Infinity)");
    }
    if (n === 0) return "0";
    return String(n);
}

function serializeValue(v: unknown, stack: object[]): string {
    if (v === null) return "null";
    const t = typeof v;
    if (t === "boolean") return v ? "true" : "false";
    if (t === "number") return serializeNumber(v as number);
    if (t === "string") return escapeJcsString(v as string);
    if (t !== "object") {
        throw new TypeError(`JCS: unsupported type "${t}"`);
    }
    const obj = v as Record<string, unknown>;
    if (typeof (obj as { toJSON?: unknown }).toJSON === "function") {
        const converted = (obj as { toJSON: () => unknown }).toJSON();
        if (converted !== v) return serializeValue(converted, stack);
    }
    if (stack.indexOf(obj) !== -1) {
        throw new TypeError("JCS: circular structure");
    }
    stack.push(obj);
    try {
        if (Array.isArray(obj)) {
            let out = "[";
            for (let i = 0; i < obj.length; i++) {
                if (i > 0) out += ",";
                const item = obj[i];
                const it = typeof item;
                if (item === undefined || it === "function" || it === "symbol") {
                    out += "null";
                } else {
                    out += serializeValue(item, stack);
                }
            }
            return out + "]";
        }
        const keys = Object.keys(obj).sort(compareUtf16);
        let out = "{";
        let first = true;
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const val = obj[k];
            const vt = typeof val;
            if (val === undefined || vt === "function" || vt === "symbol") {
                continue;
            }
            if (!first) out += ",";
            first = false;
            out += escapeJcsString(k) + ":" + serializeValue(val, stack);
        }
        return out + "}";
    } finally {
        stack.pop();
    }
}

/** Serializa un valor JSON según RFC 8785 (JCS). Rechaza NaN, Infinity,
 *  surrogates huérfanos, ciclos y tipos no-JSON en raíz; normaliza -0 → 0,
 *  ordena claves por UTF-16 code units y omite propiedades `undefined`. */
export function jcsStringify(value: unknown): string {
    return serializeValue(value, []);
}
