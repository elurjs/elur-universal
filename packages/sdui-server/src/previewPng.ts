// packages/sdui-server/src/previewPng.ts — rasterizador PNG determinista 100 %
// puro (sin headless Chrome ni dependencias nativas) desde `WireframeNode[]`
// para bloques MCP `type: "image"` (`image/png`, ADR-0234 §A5).

import { deflateSync } from "node:zlib";
import type { WireframeNode } from "../../../src/sdui/index";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    const crcInput = out.subarray(4, 8 + data.length);
    dv.setUint32(8 + data.length, crc32(crcInput), false);
    return out;
}

type Rgba = readonly [number, number, number, number];

function blendPixel(buf: Uint8Array, idx: number, c: Rgba): void {
    const a = c[3] / 255;
    if (a <= 0) return;
    if (a >= 1) {
        buf[idx] = c[0];
        buf[idx + 1] = c[1];
        buf[idx + 2] = c[2];
        buf[idx + 3] = 255;
        return;
    }
    const inv = 1 - a;
    buf[idx] = Math.round(c[0] * a + buf[idx] * inv);
    buf[idx + 1] = Math.round(c[1] * a + buf[idx + 1] * inv);
    buf[idx + 2] = Math.round(c[2] * a + buf[idx + 2] * inv);
    buf[idx + 3] = 255;
}

function fillRect(
    buf: Uint8Array,
    w: number,
    h: number,
    x0: number,
    y0: number,
    rw: number,
    rh: number,
    c: Rgba,
): void {
    const sx = Math.max(0, Math.floor(x0));
    const sy = Math.max(0, Math.floor(y0));
    const ex = Math.min(w, Math.ceil(x0 + rw));
    const ey = Math.min(h, Math.ceil(y0 + rh));
    for (let y = sy; y < ey; y++) {
        for (let x = sx; x < ex; x++) {
            blendPixel(buf, (y * w + x) * 4, c);
        }
    }
}

function strokeRect(
    buf: Uint8Array,
    w: number,
    h: number,
    x0: number,
    y0: number,
    rw: number,
    rh: number,
    c: Rgba,
): void {
    if (rw <= 0 || rh <= 0) return;
    fillRect(buf, w, h, x0, y0, rw, 1, c);
    fillRect(buf, w, h, x0, y0 + rh - 1, rw, 1, c);
    fillRect(buf, w, h, x0, y0, 1, rh, c);
    fillRect(buf, w, h, x0 + rw - 1, y0, 1, rh, c);
}

/** Rasteriza `WireframeNode[]` (rects de `layout_oracle`) a PNG estándar (<3 ms). */
export function renderWireframePng(
    nodes: readonly WireframeNode[],
    opts?: { width?: number; height?: number; scale?: number },
): Uint8Array {
    let maxW = opts?.width ?? 390;
    let maxH = opts?.height ?? 844;
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.x + n.w > maxW) maxW = Math.ceil(n.x + n.w);
        if (n.y + n.h > maxH) maxH = Math.ceil(n.y + n.h);
    }
    const scale = opts?.scale ?? (maxW > 640 || maxH > 960 ? 0.5 : 1);
    const width = Math.max(16, Math.min(1280, Math.round(maxW * scale)));
    const height = Math.max(16, Math.min(1280, Math.round(maxH * scale)));

    const rgba = new Uint8Array(width * height * 4);
    fillRect(rgba, width, height, 0, 0, width, height, [11, 18, 32, 255]);

    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const x = n.x * scale;
        const y = n.y * scale;
        const rw = n.w * scale;
        const rh = n.h * scale;
        if (n.type === "button") {
            fillRect(rgba, width, height, x, y, rw, rh, [29, 78, 216, 255]);
            strokeRect(rgba, width, height, x, y, rw, rh, [96, 165, 250, 255]);
        } else if (n.type === "text-input") {
            fillRect(rgba, width, height, x, y, rw, rh, [30, 41, 59, 255]);
            strokeRect(rgba, width, height, x, y, rw, rh, [100, 116, 139, 255]);
        } else if (n.type === "text") {
            // Barra indicadora de línea de texto proporcional a longitud
            const barW = Math.min(rw, Math.max(12, ((n.text?.length ?? 8) * 6) * scale));
            const barH = Math.max(3, Math.min(10, rh * 0.45));
            fillRect(rgba, width, height, x + 2, y + Math.max(1, (rh - barH) / 2), barW, barH, [248, 250, 252, 220]);
        } else {
            fillRect(rgba, width, height, x, y, rw, rh, [148, 163, 184, 28]);
            strokeRect(rgba, width, height, x, y, rw, rh, [51, 65, 85, 255]);
        }
    }

    // PNG scanlines (filter byte 0 per row)
    const stride = width * 4;
    const raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowOff = y * (stride + 1);
        raw[rowOff] = 0;
        raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOff + 1);
    }

    const ihdr = new Uint8Array(13);
    const dv = new DataView(ihdr.buffer);
    dv.setUint32(0, width, false);
    dv.setUint32(4, height, false);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = deflateSync(raw);
    const c1 = pngChunk("IHDR", ihdr);
    const c2 = pngChunk("IDAT", idat);
    const c3 = pngChunk("IEND", new Uint8Array(0));

    const total = new Uint8Array(PNG_SIGNATURE.length + c1.length + c2.length + c3.length);
    let p = 0;
    total.set(PNG_SIGNATURE, p); p += PNG_SIGNATURE.length;
    total.set(c1, p); p += c1.length;
    total.set(c2, p); p += c2.length;
    total.set(c3, p);
    return total;
}

export function renderWireframePngBase64(
    nodes: readonly WireframeNode[],
    opts?: { width?: number; height?: number; scale?: number },
): string {
    return Buffer.from(renderWireframePng(nodes, opts)).toString("base64");
}

export function makeMcpImageBlock(
    nodes: readonly WireframeNode[],
    opts?: { width?: number; height?: number; scale?: number },
): { type: "image"; data: string; mimeType: "image/png" } {
    return {
        type: "image",
        data: renderWireframePngBase64(nodes, opts),
        mimeType: "image/png",
    };
}
