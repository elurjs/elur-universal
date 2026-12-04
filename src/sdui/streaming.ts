// src/sdui/streaming.ts — Streaming Progresivo Autenticado (Token-to-UI, ADR-0235 §A2).
// Convierte chunks incrementales del LLM en micro-frames `SignedA2uiFrame` v2
// encadenados por `prevHash` y firmados con Ed25519 + nodos `skeleton` con
// altura reservada para evitar layout shift. DOM-free.

import { A2UI_BASIC_CATALOG_V1 } from "./a2ui";
import {
    A2UI_WIRE_VERSION, a2uiFrameHash, a2uiSigPayload, a2uiSnapshotHash,
    type SignedA2uiFrame,
} from "./sign";
import type { SduiSigner } from "./signer";

export type SkeletonSpec = {
    id: string;
    height: number;
    width?: number | string;
    borderRadius?: number;
    label?: string;
};

/** Construye un componente `skeleton` declarativo con altura reservada mínima
 *  para evitar layout shift durante la hidratación progresiva (ADR-0235 §A2). */
export function skeletonComponent(spec: SkeletonSpec): Record<string, unknown> {
    return {
        id: spec.id,
        component: "Card",
        pending: true,
        style: {
            minHeight: Math.max(16, spec.height),
            height: Math.max(16, spec.height),
            ...(spec.width !== undefined ? { width: spec.width } : {}),
            borderRadius: spec.borderRadius ?? 8,
            backgroundColor: "#1E293B",
        },
        child: `${spec.id}:label`,
    };
}

export type ProgressiveFramerOpts = {
    surfaceId: string;
    aud?: string;
    signer: SduiSigner;
    initialSeq?: number;
    catalogId?: string;
};

export type ProgressiveFramer = {
    readonly surfaceId: string;
    lastHash(): string | null;
    currentSeq(): number;
    /** Emite el frame checkpoint inicial (`append: false`, `prevHash: null`)
     *  con esqueleto / placeholders `skeleton` en <300 ms. */
    emitSkeleton(
        components: Record<string, unknown>[],
        initialData?: Record<string, unknown>,
    ): Promise<SignedA2uiFrame>;
    /** Emite un micro-frame incremental `updateComponents` firmado en cadena. */
    emitComponentsChunk(
        components: Record<string, unknown>[],
    ): Promise<SignedA2uiFrame>;
    /** Emite un micro-frame incremental `updateDataModel` O(1) firmado en cadena. */
    emitDataChunk(
        patches: Record<string, unknown>,
        snapshotData?: unknown,
    ): Promise<SignedA2uiFrame>;
};

/** Framer progresivo autenticado: convierte una generación streaming de IA en
 *  frames A2UI v2 firmados y encadenados por `prevHash` (ADR-0235 §A2). */
export function createProgressiveFramer(
    opts: ProgressiveFramerOpts,
): ProgressiveFramer {
    let seq = opts.initialSeq ?? 1;
    let prevHash: string | null = null;

    const signAndChain = async (
        append: boolean,
        messages: unknown[],
        snapshotData?: unknown,
    ): Promise<SignedA2uiFrame> => {
        const frame: SignedA2uiFrame = {
            a2ui: A2UI_WIRE_VERSION,
            surfaceId: opts.surfaceId,
            ...(opts.aud ? { aud: opts.aud } : {}),
            append,
            seq: seq++,
            prevHash: append ? prevHash : null,
            ...(snapshotData !== undefined
                ? { snapshotHash: a2uiSnapshotHash(snapshotData) } : {}),
            messages,
        };
        frame.sig = await opts.signer.sign(a2uiSigPayload(frame));
        prevHash = a2uiFrameHash(frame);
        return frame;
    };

    return {
        surfaceId: opts.surfaceId,
        lastHash: () => prevHash,
        currentSeq: () => seq,
        emitSkeleton: (components, initialData) =>
            signAndChain(false, [{
                version: "1.0",
                createSurface: {
                    surfaceId: opts.surfaceId,
                    catalogId: opts.catalogId ?? A2UI_BASIC_CATALOG_V1,
                    ...(initialData ? { dataModel: initialData } : {}),
                    components,
                },
            }], initialData),
        emitComponentsChunk: (components) =>
            signAndChain(true, [{
                version: "1.0",
                updateComponents: {
                    surfaceId: opts.surfaceId,
                    components,
                },
            }]),
        emitDataChunk: (patches, snapshotData) => {
            const msgs = Object.entries(patches).map(([k, value]) => ({
                version: "1.0",
                updateDataModel: {
                    surfaceId: opts.surfaceId,
                    path: k.startsWith("/") ? k : `/${k}`,
                    value,
                },
            }));
            return signAndChain(true, msgs, snapshotData);
        },
    };
}
