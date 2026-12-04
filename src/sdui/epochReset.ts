// src/sdui/epochReset.ts — anti-rollback irrompible vía SignedEpochReset
// (ADR-0228, DOM-free). Reemplaza el reset sin firma por `epoch`/`reset:true`.
// Solo una Root/Admin Key puede autorizar bajar el piso de `seq`.

import { diagnostic, type Diagnostic } from "./diagnostics";
import { jcsStringify } from "./jcs";
import {
    checkSigShape, checkTrustedSigner, SIG_DOMAINS,
    type SduiSig, type VerifyFn,
} from "./sign";

/** Mensaje firmado por Root/Admin Key para reiniciar una secuencia sin abrir
 *  vectores de rollback ante un MitM o gateway comprometido (ADR-0228). */
export type SignedEpochReset = {
    type: "epoch-reset";
    version: 1;
    aud: string;
    /** Alcance del reset: `"*"` (global) o `"sdui:<docId>"` / `"a2ui:<surfaceId>"`. */
    scope: string;
    /** Entero estrictamente monótono > `epochSeq` almacenado en el cliente. */
    epochSeq: number;
    /** Nuevo piso inicial de `seq` (entero >= 0). */
    newSeqFloor: number;
    issuedAt: number;
    notAfter?: number;
    sig: SduiSig;
};

/** Estado persistido atómicamente por alcance (ADR-0228 §S5). */
export type EpochSeqState = {
    epochSeq: number;
    seq: number;
    lastFrameHash: string | null;
};

/** Store durable de `(epochSeq, seq, lastFrameHash)` — actualización atómica
 *  antes de montar para impedir ventanas de rollback tras cold start. */
export type EpochSeqStore = {
    readState(scope: string): Promise<EpochSeqState | null>;
    writeState(scope: string, state: EpochSeqState): Promise<unknown>;
};

export function epochResetSigPayload(reset: SignedEpochReset): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(reset as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sig") rest[entries[i][0]] = entries[i][1];
    }
    return SIG_DOMAINS.epochResetV1 + jcsStringify(rest);
}

/** Verifica criptográficamente un `SignedEpochReset` contra las Root/Admin Keys. */
export async function verifySignedEpochReset(
    reset: SignedEpochReset,
    verify: VerifyFn,
    opts: {
        rootKeys: Record<string, string> | string[];
        expectedAud?: string;
        expectedScope?: string;
        currentEpochSeq?: number;
        nowMs?: number;
    },
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags: Diagnostic[] = [];
    if (!reset || typeof reset !== "object" ||
        reset.type !== "epoch-reset" || reset.version !== 1 ||
        typeof reset.aud !== "string" || reset.aud.length === 0 ||
        typeof reset.scope !== "string" || reset.scope.length === 0 ||
        typeof reset.epochSeq !== "number" ||
        !Number.isSafeInteger(reset.epochSeq) || reset.epochSeq < 1 ||
        typeof reset.newSeqFloor !== "number" ||
        !Number.isSafeInteger(reset.newSeqFloor) || reset.newSeqFloor < 0 ||
        typeof reset.issuedAt !== "number" || !isFinite(reset.issuedAt)) {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.epoch.shape", "schema", "error",
                "SignedEpochReset mal formado")],
        };
    }
    diags.push(...checkSigShape({ sdui: 2, doc: {}, sig: reset.sig }, true));
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    if (opts.expectedAud && reset.aud !== opts.expectedAud) {
        diags.push(diagnostic("sdui.ctx.aud", "intent-auth", "error",
            `epochReset aud="${reset.aud}" !== "${opts.expectedAud}"`));
    }
    if (opts.expectedScope && reset.scope !== "*" &&
        reset.scope !== opts.expectedScope) {
        diags.push(diagnostic("sdui.epoch.scope", "intent-auth", "error",
            `epochReset scope="${reset.scope}" no cubre "${opts.expectedScope}"`));
    }
    const curEpoch = opts.currentEpochSeq ?? 0;
    if (reset.epochSeq <= curEpoch) {
        diags.push(diagnostic("sdui.epoch.rollback", "intent-auth", "error",
            `epochSeq ${reset.epochSeq} <= actual ${curEpoch}`,
            { expected: `> ${curEpoch}`, actual: String(reset.epochSeq) }));
    }
    const now = opts.nowMs ?? Date.now();
    if (typeof reset.notAfter === "number" && now > reset.notAfter) {
        diags.push(diagnostic("sdui.env.expired", "intent-auth", "error",
            `epochReset expirado en ${reset.notAfter}`));
    }
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    const trustDiags = checkTrustedSigner(reset.sig, opts.rootKeys);
    if (trustDiags.length > 0) {
        return { ok: false, diagnostics: trustDiags };
    }

    let valid = false;
    try {
        valid = await verify(epochResetSigPayload(reset), reset.sig);
    } catch {
        valid = false;
    }
    if (!valid) {
        diags.push(diagnostic("sdui.sig.invalid", "intent-auth", "error",
            "firma inválida en SignedEpochReset"));
    }
    return { ok: valid && diags.length === 0, diagnostics: diags };
}

/** Verifica y aplica atómicamente un `SignedEpochReset` sobre un `EpochSeqStore`. */
export async function applySignedEpochReset(
    store: EpochSeqStore,
    scope: string,
    reset: SignedEpochReset,
    verify: VerifyFn,
    opts: {
        rootKeys: Record<string, string> | string[];
        expectedAud?: string;
        nowMs?: number;
    },
): Promise<{ ok: boolean; state?: EpochSeqState; diagnostics: Diagnostic[] }> {
    const prev = await store.readState(scope);
    const v = await verifySignedEpochReset(reset, verify, {
        ...opts,
        expectedScope: scope,
        currentEpochSeq: prev?.epochSeq ?? 0,
    });
    if (!v.ok) return { ok: false, diagnostics: v.diagnostics };
    const next: EpochSeqState = {
        epochSeq: reset.epochSeq,
        seq: reset.newSeqFloor - 1,
        lastFrameHash: null,
    };
    await store.writeState(scope, next);
    return { ok: true, state: next, diagnostics: [] };
}
