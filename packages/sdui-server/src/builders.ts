// packages/sdui-server/src/builders.ts — builders ergonómicos SDUI/A2UI con
// JSDoc completo para TypeScript y JavaScript ESM zero-build (ADR-0232).

import {
    A2UI_BASIC_CATALOG_V1, A2UI_WIRE_VERSION, SDUI_VERSION,
    type SduiEnvelope, type SignedA2uiFrame,
} from "../../../src/sdui/index";

/** Construye un `SduiEnvelope` v2 tipado con context binding (`aud`, `docId`). */
export function buildSduiEnvelope(opts: {
    aud?: string;
    docId: string;
    seq?: number;
    etag?: string;
    ttl?: number;
    signals?: Record<string, unknown>;
    root: SduiEnvelope["doc"]["root"];
    machines?: SduiEnvelope["doc"]["machines"];
    requires?: SduiEnvelope["requires"];
    notBefore?: number;
    notAfter?: number;
}): SduiEnvelope {
    return {
        sdui: SDUI_VERSION,
        ...(opts.aud ? { aud: opts.aud } : {}),
        docId: opts.docId,
        ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
        ...(opts.etag ? { etag: opts.etag } : {}),
        ...(opts.ttl !== undefined ? { ttl: opts.ttl } : {}),
        ...(opts.signals ? { signals: opts.signals } : {}),
        ...(opts.requires ? { requires: opts.requires } : {}),
        ...(opts.notBefore !== undefined ? { notBefore: opts.notBefore } : {}),
        ...(opts.notAfter !== undefined ? { notAfter: opts.notAfter } : {}),
        doc: {
            root: opts.root,
            ...(opts.machines ? { machines: opts.machines } : {}),
        },
    };
}

/** Construye un mensaje `createSurface` A2UI v1.0 listo para publicar. */
export function buildA2uiSurfaceMessages(opts: {
    surfaceId: string;
    catalogId?: string;
    theme?: Record<string, unknown>;
    dataModel?: Record<string, unknown>;
    components: Record<string, unknown>[];
}): unknown[] {
    return [{
        version: "1.0",
        createSurface: {
            surfaceId: opts.surfaceId,
            catalogId: opts.catalogId ?? A2UI_BASIC_CATALOG_V1,
            ...(opts.theme ? { metadata: { theme: opts.theme } } : {}),
            ...(opts.dataModel ? { dataModel: opts.dataModel } : {}),
            components: opts.components,
        },
    }];
}

/** Construye mensajes `updateDataModel` A2UI v1.0 desde un mapa `{ "/path": value }`. */
export function buildA2uiDataPatches(
    surfaceId: string,
    patches: Record<string, unknown>,
): unknown[] {
    return Object.entries(patches).map(([path, value]) => ({
        version: "1.0",
        updateDataModel: {
            surfaceId,
            path: path.startsWith("/") ? path : `/${path}`,
            value,
        },
    }));
}

/** Construye un `SignedA2uiFrame` v2 sin firmar (para firmar con `signA2uiFrameWith`). */
export function buildA2uiFrame(opts: {
    surfaceId: string;
    aud?: string;
    append: boolean;
    messages: unknown[];
    seq?: number;
    prevHash?: string | null;
    snapshotHash?: string;
    notBefore?: number;
    notAfter?: number;
}): SignedA2uiFrame {
    return {
        a2ui: A2UI_WIRE_VERSION,
        surfaceId: opts.surfaceId,
        ...(opts.aud ? { aud: opts.aud } : {}),
        append: opts.append,
        messages: opts.messages,
        ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
        ...(opts.prevHash !== undefined ? { prevHash: opts.prevHash } : {}),
        ...(opts.snapshotHash !== undefined ? { snapshotHash: opts.snapshotHash } : {}),
        ...(opts.notBefore !== undefined ? { notBefore: opts.notBefore } : {}),
        ...(opts.notAfter !== undefined ? { notAfter: opts.notAfter } : {}),
    };
}
