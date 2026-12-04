// src/sdui/surfaceSlot.ts — primitiva multi-superficie / multi-agente
// (`<surface-slot>`, ADR-0235 §A6). DOM-free.
// Cada slot posee su propia `SduiPolicy` (`trustedSigners`/`trust`, `grants`,
// `expectedAud`, `seqs`), su propio `A2uiSurfaceHandle` y aislamiento de fallos:
// un rechazo de firma o error en el slot A jamás afecta al slot B.

import { createA2uiRenderer, type A2uiRenderer } from "./a2ui";
import { mountA2uiSurface, type A2uiSurfaceHandle } from "./a2uiSurface";
import {
    materializeServed, verifyA2uiFrames,
    type SduiPolicy, type ServedResult,
} from "./client";
import type { CatalogRegistry } from "./customCatalog";
import type { Diagnostic } from "./diagnostics";
import type { MountedSdui, SduiEnvelope } from "./envelope";
import type { IntentContext } from "./intents";
import { createMemoryEpochSeqStore } from "./seqStore";
import {
    envelopeHash, verifyEnvelopeSignature,
    type SignedA2uiFrame, type VerifyFn,
} from "./sign";
import { verifyTrustChain } from "./trust";

export type SurfaceSlotStatus = "idle" | "mounted" | "fallback" | "error";

export type SurfaceSlotConfig = {
    /** Identificador único del slot (también `surfaceId` / `docId` por defecto). */
    id: string;
    /** Política aislada para este slot (firmantes, grants, TrustPolicy, SeqStore). */
    policy: SduiPolicy;
    /** Verificador Ed25519 inyectable. */
    verify: VerifyFn;
    /** Catálogo custom opcional para componentes propios de la marca. */
    catalogRegistry?: CatalogRegistry;
    /** Callback invocado cada vez que el slot monta/actualiza su contenido. */
    onMount?: (mounted: MountedSdui, slotId: string) => void;
    /** Callback de error aislado (no derriba otros slots). */
    onError?: (err: Error, diagnostics: Diagnostic[], slotId: string) => void;
    /** Dependencias de intents (`actions`, `onEmit`, `navigate`, etc.). */
    deps?: Omit<IntentContext, "signals">;
};

export type SurfaceSlotHandle = {
    readonly id: string;
    status(): SurfaceSlotStatus;
    lastFrameHash(): string;
    lastError(): string | null;
    mounted(): MountedSdui | null;
    applyEnvelope(env: SduiEnvelope): Promise<boolean>;
    applyA2uiFrames(frames: readonly SignedA2uiFrame[]): Promise<boolean>;
    destroy(): void;
};

/** Crea un slot aislado multi-agente con política, SeqStore y error boundary propios. */
export function createSurfaceSlot(cfg: SurfaceSlotConfig): SurfaceSlotHandle {
    const seqs = cfg.policy.seqs ?? createMemoryEpochSeqStore();
    const policy: SduiPolicy = { ...cfg.policy, seqs };
    let curStatus: SurfaceSlotStatus = "idle";
    let curFrameHash = "";
    let curError: string | null = null;
    let curMounted: MountedSdui | null = null;
    let renderer: A2uiRenderer | null = null;
    let surfaceHandle: A2uiSurfaceHandle | null = null;

    const failSlot = (err: unknown): false => {
        const e = err instanceof Error ? err : new Error(String(err));
        const diags = (err as { diagnostics?: Diagnostic[] })?.diagnostics ?? [];
        curStatus = "error";
        curError = e.message;
        cfg.onError?.(e, diags, cfg.id);
        return false;
    };

    const applyEnvelope = async (env: SduiEnvelope): Promise<boolean> => {
        try {
            if (policy.minSduiVersion !== undefined && env.sdui < policy.minSduiVersion) {
                throw new Error(`sdui=${env.sdui} < minSduiVersion=${policy.minSduiVersion}`);
            }
            const needSig = policy.requireSig || Boolean(policy.trustedSigners) || Boolean(policy.trust);
            if (needSig && !env.sig) throw new Error("sdui.sig.absent");
            let delegatedGrants;
            if (env.sig) {
                const v = await verifyEnvelopeSignature(
                    env,
                    cfg.verify,
                    policy.trust ? undefined : policy.trustedSigners,
                );
                if (!v.ok) {
                    const e = new Error("firma SDUI rechazada en slot " + cfg.id) as Error & { diagnostics: Diagnostic[] };
                    e.diagnostics = v.diagnostics;
                    throw e;
                }
                if (policy.trust) {
                    const tr = await verifyTrustChain(env.sig, cfg.verify, policy.trust, {
                        aud: policy.expectedAud ?? env.aud,
                        docId: policy.expectedDocId ?? env.docId ?? cfg.id,
                        tenant: policy.expectedTenant ?? env.tenant,
                        nowMs: policy.nowMs,
                    });
                    if (!tr.ok) {
                        const e = new Error("cadena de confianza rechazada en slot " + cfg.id) as Error & { diagnostics: Diagnostic[] };
                        e.diagnostics = tr.diagnostics;
                        throw e;
                    }
                    delegatedGrants = tr.delegatedGrants;
                }
            }
            if (policy.expectedAud && env.aud !== policy.expectedAud) {
                throw new Error(`aud mismatch en slot ${cfg.id}`);
            }
            if (policy.expectedDocId && env.docId !== policy.expectedDocId) {
                throw new Error(`docId mismatch en slot ${cfg.id}`);
            }
            const res: ServedResult = {
                mode: "live",
                envelope: env,
                diagnostics: [],
                envelopeHash: envelopeHash(env),
                ...(delegatedGrants ? { delegatedGrants } : {}),
            };
            const mounted = materializeServed(res, cfg.deps, undefined, policy);
            surfaceHandle?.destroy();
            surfaceHandle = null;
            curMounted = mounted;
            curFrameHash = res.envelopeHash ?? "";
            curStatus = "mounted";
            curError = null;
            cfg.onMount?.(mounted, cfg.id);
            return true;
        } catch (err) {
            return failSlot(err);
        }
    };

    const applyA2uiFrames = async (
        frames: readonly SignedA2uiFrame[],
    ): Promise<boolean> => {
        try {
            const verified = await verifyA2uiFrames(frames, {
                verify: cfg.verify,
                policy,
            });
            if (!renderer) {
                const allowedRf = policy.grants?.["*"]?.rendererFunctions;
                renderer = createA2uiRenderer({
                    catalogRegistry: cfg.catalogRegistry,
                    ...(allowedRf !== undefined ? { allowedRendererFunctions: allowedRf } : {}),
                });
            }
            for (let i = 0; i < frames.length; i++) {
                const frame = frames[i];
                if (!frame.append || !surfaceHandle) {
                    surfaceHandle?.destroy();
                    renderer.dispose(frame.surfaceId);
                    surfaceHandle = mountA2uiSurface(renderer, frame.surfaceId, {
                        ...(cfg.deps ?? {}),
                        mount: (m) => {
                            curMounted = m;
                            cfg.onMount?.(m, cfg.id);
                        },
                    });
                }
                for (let j = 0; j < frame.messages.length; j++) {
                    surfaceHandle.apply(frame.messages[j]);
                }
            }
            curFrameHash = verified.lastFrameHash;
            curStatus = "mounted";
            curError = null;
            return true;
        } catch (err) {
            return failSlot(err);
        }
    };

    return {
        id: cfg.id,
        status: () => curStatus,
        lastFrameHash: () => curFrameHash,
        lastError: () => curError,
        mounted: () => curMounted,
        applyEnvelope,
        applyA2uiFrames,
        destroy() {
            surfaceHandle?.destroy();
            surfaceHandle = null;
            renderer = null;
            curMounted = null;
            curStatus = "idle";
        },
    };
}

export type SurfaceHost = {
    register(slot: SurfaceSlotHandle): void;
    unregister(slotId: string): void;
    get(slotId: string): SurfaceSlotHandle | null;
    listIds(): string[];
    /** Enruta un evento multiplexado del stream SSE/WS al slot correspondiente
     *  por `surfaceId` o `doc`, aislando cualquier fallo por slot. */
    dispatchEvent(ev: Record<string, unknown>): Promise<boolean>;
    destroyAll(): void;
};

/** Multiplexador de N `<surface-slot>` sobre una única conexión realtime (ADR-0235). */
export function createSurfaceHost(
    initialSlots?: readonly SurfaceSlotHandle[],
): SurfaceHost {
    const slots = new Map<string, SurfaceSlotHandle>();
    if (initialSlots) {
        for (let i = 0; i < initialSlots.length; i++) {
            slots.set(initialSlots[i].id, initialSlots[i]);
        }
    }
    return {
        register: (slot) => { slots.set(slot.id, slot); },
        unregister: (id) => {
            const s = slots.get(id);
            s?.destroy();
            slots.delete(id);
        },
        get: (id) => slots.get(id) ?? null,
        listIds: () => Array.from(slots.keys()),
        dispatchEvent: async (ev) => {
            if (!ev || typeof ev !== "object") return false;
            if (ev.kind === "a2ui") {
                const sid = typeof ev.surfaceId === "string" ? ev.surfaceId : "";
                const slot = slots.get(sid);
                if (!slot) return false;
                const frames = Array.isArray(ev.frames)
                    ? (ev.frames as SignedA2uiFrame[])
                    : (ev.frame ? [ev.frame as SignedA2uiFrame] : []);
                if (frames.length === 0) return false;
                return await slot.applyA2uiFrames(frames);
            }
            if (ev.kind === "sdui" && ev.envelope && typeof ev.envelope === "object") {
                const doc = typeof ev.doc === "string" ? ev.doc : "home";
                const slot = slots.get(doc);
                if (!slot) return false;
                return await slot.applyEnvelope(ev.envelope as SduiEnvelope);
            }
            return false;
        },
        destroyAll: () => {
            slots.forEach((s) => s.destroy());
            slots.clear();
        },
    };
}
