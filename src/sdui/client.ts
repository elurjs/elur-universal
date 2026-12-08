// src/sdui/client.ts — cliente SDUI/A2UI DOM-free (ADR-0184, ADR-0185, ADR-0188,
// ADR-0226, ADR-0227, ADR-0228, ADR-0229): fetch → negociación → verificación
// criptográfica v2 (JCS + domain separation + context binding + trust chain +
// hash-chain + anti-rollback durable) → materialización con grants atenuados.

import type { Diagnostic } from "./diagnostics";
import { diagnostic, hasErrors } from "./diagnostics";
import type { IRDocument } from "../ir/schema";
import {
    mountEnvelope, validateEnvelope,
} from "./envelope";
import type {
    MountedSdui, SduiEnvelope, SignerGrants, ValidateOpts,
} from "./envelope";
import type { EpochSeqState, EpochSeqStore } from "./epochReset";
import type { SduiProfile } from "./gateway";
import type { HttpRequest, HttpResponse } from "./httpModule";
import type { IntentContext } from "./intents";
import type { SeqStore } from "./seqStore";
import {
    A2UI_WIRE_LEGACY_VERSION, a2uiFrameHash, envelopeHash,
    isSupportedA2uiWireVersion, verifyA2uiSignature, verifyEnvelopeSignature,
} from "./sign";
import type { SignedA2uiFrame, VerifyFn } from "./sign";
import {
    intersectGrants, verifyTrustChain, type TrustPolicy,
} from "./trust";

function isEpochSeqStore(s: SeqStore | undefined): s is SeqStore & EpochSeqStore {
    return !!s &&
        typeof (s as unknown as EpochSeqStore).readState === "function" &&
        typeof (s as unknown as EpochSeqStore).writeState === "function";
}

/** ADR-0185 / ADR-0227 / ADR-0229 — política de seguridad del CLIENTE (vive
 *  fuera del wire — ningún campo del envelope puede elevar sus propios permisos). */
export type SduiPolicy = {
    /** Exige firma — rechaza también `mode:"static"`. */
    requireSig?: boolean;
    /** Keyring plano del cliente: `Record<kid, pubkey>` o lista de pubkeys pineadas. */
    trustedSigners?: Record<string, string> | string[];
    /** ADR-0229 — cadena de confianza Root → SignedKeyset → DelegationToken. */
    trust?: TrustPolicy;
    /** Anti-rollback: último `seq` aceptado del doc. */
    lastSeq?: number;
    /** ADR-0188 / ADR-0228 — anti-rollback durable (`kvEpochSeqStore` o `kvSeqStore`). */
    seqs?: SeqStore | (SeqStore & EpochSeqStore);
    /** Reloj inyectable (ms epoch) para `notBefore`/`notAfter` y delegación. */
    nowMs?: number;
    /** Mínimo privilegio por firmante — si hubo delegación (ADR-0229), los
     *  permisos efectivos son `clientGrants ∩ delegatedGrants`. */
    grants?: Record<string, SignerGrants>;
    /** ADR-0227 — versión mínima aceptada de SDUI (`2` bloquea downgrade a v1). */
    minSduiVersion?: 1 | 2;
    /** ADR-0227 — versión mínima aceptada del wire A2UI (`2` bloquea downgrade a v1). */
    minA2uiWireVersion?: 1 | 2;
    /** ADR-0227 — `aud` esperado (`applicationId`/`bundleId`). */
    expectedAud?: string;
    /** ADR-0227 — `docId` esperado en SDUI (impide cross-document replay). */
    expectedDocId?: string;
    /** ADR-0227 — `surfaceId` esperado en A2UI. */
    expectedSurfaceId?: string;
    /** ADR-0227 — `tenant` esperado (aislamiento multi-tenant). */
    expectedTenant?: string;
    /** ADR-0227 — `sessionId` esperado. */
    expectedSessionId?: string;
    /** ADR-0227 — exige `prevHash` válido en todos los frames incrementales A2UI. */
    requireHashChain?: boolean;
};

/** Transporte inyectable del cliente — httpTransport(módulo) en nativo,
 *  wrapper de fetch en web. */
export type SduiTransport = (req: HttpRequest) => Promise<HttpResponse>;

/** Resultado del wire ya verificado (firma, contexto y confianza incluidos). */
export type ServedResult =
    | {
        mode: "live";
        envelope: SduiEnvelope;
        diagnostics: Diagnostic[];
        /** Hash SHA-256 base64url del envelope verificado (WYSIWYS, ADR-0228). */
        envelopeHash?: string;
        /** Grants delegados verificados en `sig.chain` (ADR-0229). */
        delegatedGrants?: SignerGrants;
    }
    | { mode: "static"; document: IRDocument; diagnostics: Diagnostic[] }
    | { mode: "notModified"; diagnostics: Diagnostic[] };

/** Frescura de una copia cacheada (`ttl` en segundos desde `fetchedAtMs`). */
export function envelopeFresh(
    env: SduiEnvelope,
    fetchedAtMs: number,
    nowMs: number,
): boolean {
    const ttl = env.ttl;
    if (typeof ttl !== "number" || !isFinite(ttl) || ttl <= 0) {
        return false;
    }
    return nowMs - fetchedAtMs < ttl * 1000;
}

export class SduiClientError extends Error {
    diagnostics: Diagnostic[];
    constructor(msg: string, diagnostics: Diagnostic[]) {
        super(msg);
        this.diagnostics = diagnostics;
    }
}

function isEnvelope(v: unknown): v is SduiEnvelope {
    return typeof v === "object" && v !== null &&
        typeof (v as SduiEnvelope).sdui === "number" &&
        typeof (v as SduiEnvelope).doc === "object";
}

function isIRDocument(v: unknown): v is IRDocument {
    return typeof v === "object" && v !== null &&
        typeof (v as IRDocument).irVersion === "number" &&
        typeof (v as IRDocument).root === "object";
}

function checkContextBinding(
    ctx: {
        aud?: string;
        docId?: string;
        surfaceId?: string;
        tenant?: string;
        sessionId?: string;
    },
    policy: SduiPolicy | undefined,
    requestedDoc?: string,
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    if (policy?.expectedAud && ctx.aud !== policy.expectedAud) {
        diags.push(diagnostic("sdui.ctx.aud", "intent-auth", "error",
            `aud="${String(ctx.aud)}" no coincide con "${policy.expectedAud}"`,
            { expected: policy.expectedAud, actual: String(ctx.aud) }));
    }
    if (policy?.expectedDocId && ctx.docId !== policy.expectedDocId) {
        diags.push(diagnostic("sdui.ctx.doc", "intent-auth", "error",
            `docId="${String(ctx.docId)}" no coincide con "${policy.expectedDocId}"`,
            { expected: policy.expectedDocId, actual: String(ctx.docId) }));
    } else if (requestedDoc && ctx.docId !== undefined && ctx.docId !== requestedDoc) {
        diags.push(diagnostic("sdui.ctx.doc", "intent-auth", "error",
            `docId="${ctx.docId}" no coincide con el documento solicitado "${requestedDoc}"`,
            { expected: requestedDoc, actual: ctx.docId }));
    }
    if (policy?.expectedSurfaceId && ctx.surfaceId !== policy.expectedSurfaceId) {
        diags.push(diagnostic("sdui.ctx.surface", "intent-auth", "error",
            `surfaceId="${String(ctx.surfaceId)}" no coincide con "${policy.expectedSurfaceId}"`,
            { expected: policy.expectedSurfaceId, actual: String(ctx.surfaceId) }));
    }
    if (policy?.expectedTenant && ctx.tenant !== policy.expectedTenant) {
        diags.push(diagnostic("sdui.ctx.tenant", "intent-auth", "error",
            `tenant="${String(ctx.tenant)}" no coincide con "${policy.expectedTenant}"`,
            { expected: policy.expectedTenant, actual: String(ctx.tenant) }));
    }
    if (policy?.expectedSessionId && ctx.sessionId !== policy.expectedSessionId) {
        diags.push(diagnostic("sdui.ctx.session", "intent-auth", "error",
            `sessionId="${String(ctx.sessionId)}" no coincide con "${policy.expectedSessionId}"`,
            { expected: policy.expectedSessionId, actual: String(ctx.sessionId) }));
    }
    return diags;
}

/** `POST {url}/serve {doc,profile}` contra el gateway — verifica firma,
 *  cadena de confianza (ADR-0229), context binding (ADR-0227), ventana
 *  temporal (`notBefore`/`notAfter`) y anti-rollback durable (ADR-0228). */
export async function fetchServed(opts: {
    url: string;
    doc: string;
    profile: SduiProfile;
    transport: SduiTransport;
    etag?: string;
    verify?: VerifyFn;
    requireSig?: boolean;
    policy?: SduiPolicy;
}): Promise<ServedResult> {
    let res: HttpResponse;
    try {
        res = await opts.transport({
            method: "POST",
            url: opts.url.replace(/\/+$/, "") + "/serve",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                doc: opts.doc,
                profile: opts.profile,
                ...(opts.etag ? { etag: opts.etag } : {}),
            }),
        });
    } catch (e) {
        throw new SduiClientError(
            "[elur/sdui] client: transporte fallido — " +
            (e instanceof Error ? e.message : String(e)),
            [diagnostic("sdui.client.transport", "capability", "error",
                "la petición no llegó al gateway",
                { actual: e instanceof Error ? e.message : String(e) })]);
    }
    if (res.status === 304) {
        return { mode: "notModified", diagnostics: [] };
    }
    let body: unknown;
    try {
        body = JSON.parse(res.body);
    } catch {
        throw new SduiClientError(
            `[elur/sdui] client: respuesta no-JSON (status ${res.status})`,
            [diagnostic("sdui.client.body", "schema", "error",
                `status ${res.status} sin JSON parseable`)]);
    }
    const diags = ((body as { diagnostics?: Diagnostic[] }).diagnostics ??
        []) as Diagnostic[];
    if (res.status !== 200) {
        throw new SduiClientError(
            `[elur/sdui] client: gateway rechazó (status ${res.status})`,
            diags.length
                ? diags
                : [diagnostic("sdui.client.status", "schema", "error",
                    `status ${res.status} sin diagnósticos`)]);
    }
    const b = body as {
        mode?: string;
        envelope?: unknown;
        document?: unknown;
    };
    const policy = opts.policy;
    const requireSig = policy?.requireSig ?? opts.requireSig ?? false;
    const nowMs = policy?.nowMs ?? Date.now();
    if (b.mode === "live" && isEnvelope(b.envelope)) {
        const envelope = b.envelope;
        if (policy?.minSduiVersion !== undefined &&
            envelope.sdui < policy.minSduiVersion) {
            throw new SduiClientError(
                "[elur/sdui] client: downgrade de versión SDUI rechazado",
                [diagnostic("sdui.version.downgrade", "intent-auth", "error",
                    `sdui=${envelope.sdui} < mínimo exigido ${policy.minSduiVersion}`,
                    { expected: `>= ${policy.minSduiVersion}`, actual: String(envelope.sdui) })]);
        }
        const needSig = requireSig || Boolean(policy?.trustedSigners) || Boolean(policy?.trust);
        if (needSig && !envelope.sig) {
            throw new SduiClientError(
                "[elur/sdui] client: firma ausente exigida",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "la política exige sig y el envelope no la trae")]);
        }
        let delegatedGrants: SignerGrants | undefined;
        if (envelope.sig) {
            if (!opts.verify) {
                throw new SduiClientError(
                    "[elur/sdui] client: envelope firmado sin VerifyFn",
                    [diagnostic("sdui.sig.unavailable", "intent-auth",
                        "error",
                        "el documento viene firmado y no hay VerifyFn inyectado")]);
            }
            const v = await verifyEnvelopeSignature(
                envelope,
                opts.verify,
                policy?.trust ? undefined : policy?.trustedSigners,
            );
            if (!v.ok) {
                throw new SduiClientError(
                    "[elur/sdui] client: firma rechazada", v.diagnostics);
            }
            if (policy?.trust) {
                const tr = await verifyTrustChain(
                    envelope.sig,
                    opts.verify,
                    policy.trust,
                    {
                        aud: policy.expectedAud ?? envelope.aud,
                        docId: policy.expectedDocId ?? envelope.docId ?? opts.doc,
                        tenant: policy.expectedTenant ?? envelope.tenant,
                        nowMs,
                    },
                );
                if (!tr.ok) {
                    throw new SduiClientError(
                        "[elur/sdui] client: cadena de confianza rechazada",
                        tr.diagnostics);
                }
                delegatedGrants = tr.delegatedGrants;
            }
        }
        const ctxDiags = checkContextBinding(
            {
                aud: envelope.aud,
                docId: envelope.docId,
                tenant: envelope.tenant,
                sessionId: envelope.sessionId,
            },
            policy,
            opts.doc,
        );
        if (ctxDiags.length > 0) {
            throw new SduiClientError(
                "[elur/sdui] client: context binding rechazado", ctxDiags);
        }
        if (typeof envelope.notBefore === "number" && nowMs < envelope.notBefore) {
            throw new SduiClientError(
                "[elur/sdui] client: envelope aún no válido",
                [diagnostic("sdui.env.not_yet_valid", "intent-auth", "error",
                    `notBefore ${envelope.notBefore} > ahora`)]);
        }
        if (typeof envelope.notAfter === "number" &&
            nowMs > envelope.notAfter) {
            throw new SduiClientError(
                "[elur/sdui] client: envelope caducado",
                [diagnostic("sdui.env.expired", "intent-auth", "error",
                    `notAfter ${envelope.notAfter} < ahora — doc firmado ` +
                    "fuera de ventana")]);
        }
        const envHash = envelopeHash(envelope);
        if (policy?.lastSeq !== undefined || policy?.seqs) {
            if (typeof envelope.seq !== "number") {
                throw new SduiClientError(
                    "[elur/sdui] client: política seq sin campo",
                    [diagnostic("sdui.env.seq", "intent-auth", "error",
                        "anti-rollback activo y el envelope no declara " +
                        "seq — sin monotonía no hay anti-rollback")]);
            }
            const who = envelope.sig?.kid ?? envelope.sig?.key ?? "";
            const epochScope = `sdui:${envelope.docId ?? opts.doc}`;
            let prevState: EpochSeqState | null = null;
            let stored: number | null = null;
            if (isEpochSeqStore(policy?.seqs)) {
                prevState = await policy.seqs.readState(epochScope);
                stored = prevState ? prevState.seq : null;
            } else if (policy?.seqs) {
                stored = await policy.seqs.read(who);
            }
            const floor = Math.max(policy?.lastSeq ?? -1, stored ?? -1);
            if (envelope.seq <= floor) {
                throw new SduiClientError(
                    "[elur/sdui] client: rollback rechazado",
                    [diagnostic("sdui.env.rollback", "intent-auth",
                        "error",
                        `seq ${envelope.seq} <= último aceptado ` +
                        `${floor} — envelope viejo reenviado`,
                        { expected: `> ${floor}` })]);
            }
            if (envelope.sig && policy?.seqs) {
                try {
                    if (isEpochSeqStore(policy.seqs)) {
                        await policy.seqs.writeState(epochScope, {
                            epochSeq: prevState?.epochSeq ?? 0,
                            seq: envelope.seq,
                            lastFrameHash: envHash,
                        });
                    } else {
                        await policy.seqs.write(who, envelope.seq);
                    }
                } catch (e) {
                    throw new SduiClientError(
                        "[elur/sdui] client: piso seq no persistido",
                        [diagnostic("sdui.env.seq.persist", "intent-auth",
                            "error",
                            "el store rechazó la escritura — aceptar " +
                            "sin persistir reabre el rollback",
                            {
                                actual: e instanceof Error
                                    ? e.message : String(e)
                            })]);
                }
            }
        }
        return {
            mode: "live",
            envelope,
            diagnostics: diags,
            envelopeHash: envHash,
            ...(delegatedGrants ? { delegatedGrants } : {}),
        };
    }
    if (b.mode === "static" && isIRDocument(b.document)) {
        if (requireSig || policy?.trustedSigners || policy?.trust ||
            policy?.lastSeq !== undefined || policy?.seqs) {
            throw new SduiClientError(
                "[elur/sdui] client: static bajo política de firma",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "mode:static no transporta firma verificable — la " +
                    "política la exige (downgrade rechazado)")]);
        }
        return { mode: "static", document: b.document, diagnostics: diags };
    }
    throw new SduiClientError(
        "[elur/sdui] client: payload 200 sin forma de servicio",
        [diagnostic("sdui.client.shape", "schema", "error",
            "ni mode:live con envelope ni mode:static con document")]);
}

/** Materializa el resultado del servicio aplicando la intersección de grants
 *  `clientPolicy.grants ∩ delegatedGrants` (ADR-0185 / ADR-0229). */
export function materializeServed(
    res: ServedResult,
    deps?: Omit<IntentContext, "signals">,
    opts?: ValidateOpts,
    policy?: SduiPolicy,
): MountedSdui {
    if (res.mode === "notModified") {
        throw new SduiClientError(
            "[elur/sdui] client: notModified no materializa — " +
            "monta la copia cacheada del etag enviado",
            [diagnostic("sdui.client.notModified", "schema", "error",
                "304 sin copia cacheada — etag enviado sin payload " +
                "guardado")]);
    }
    if (res.mode === "live") {
        let vopts = opts;
        let effectiveGrants: SignerGrants | undefined = opts?.grants;
        if (policy?.grants) {
            const s = res.envelope.sig;
            const who = s?.kid ?? s?.key ?? "";
            const g = policy.grants[who] ?? policy.grants["*"];
            if (g === undefined) {
                throw new SduiClientError(
                    "[elur/sdui] client: firmante sin concesiones",
                    [diagnostic("sdui.grant.scope", "intent-auth",
                        "error", `grants activos sin entrada para ` +
                    `"${who}" — mínimo privilegio exige declararla`)]);
            }
            effectiveGrants = effectiveGrants
                ? intersectGrants(effectiveGrants, g)
                : g;
        }
        if (res.delegatedGrants) {
            effectiveGrants = effectiveGrants
                ? intersectGrants(effectiveGrants, res.delegatedGrants)
                : res.delegatedGrants;
        }
        if (effectiveGrants !== undefined) {
            vopts = { ...opts, grants: effectiveGrants };
        }
        return mountEnvelope(res.envelope, deps ?? {}, vopts);
    }
    return {
        document: res.document,
        signals: {},
        handlers: {},
        diagnostics: res.diagnostics,
    };
}

/** El ciclo completo en una llamada. */
export async function fetchAndMaterialize(opts: {
    url: string;
    doc: string;
    profile: SduiProfile;
    transport: SduiTransport;
    verify?: VerifyFn;
    requireSig?: boolean;
    policy?: SduiPolicy;
}, deps?: Omit<IntentContext, "signals">,
    vopts?: ValidateOpts): Promise<MountedSdui> {
    const res = await fetchServed(opts);
    const mounted = materializeServed(res, deps, vopts, opts.policy);
    if (hasErrors(mounted.diagnostics)) {
        throw new SduiClientError(
            "[elur/sdui] client: documento materializado con errores",
            mounted.diagnostics);
    }
    return mounted;
}

export type VerifiedA2uiBatch = {
    lastFrameHash: string;
    lastSeq: number | null;
    delegatedGrants?: SignerGrants;
};

/** ADR-0226 / ADR-0227 / ADR-0229 — verifica una secuencia de `SignedA2uiFrame`
 *  bajo `SduiPolicy`: firma Ed25519 por frame, keyring o TrustPolicy (Root →
 *  Keyset → Delegation), context binding, ventana `notBefore`/`notAfter`,
 *  continuidad criptográfica `prevHash` (hash-chain, ADR-0227 §S4) y piso
 *  anti-rollback durable `(epochSeq, seq, lastFrameHash)`. */
export async function verifyA2uiFrames(
    frames: readonly SignedA2uiFrame[],
    opts: {
        verify?: VerifyFn;
        requireSig?: boolean;
        policy?: SduiPolicy;
        /** Último `frameHash` conocido de la superficie (alternativa sin EpochSeqStore). */
        prevFrameHash?: string | null;
    },
): Promise<VerifiedA2uiBatch> {
    if (!Array.isArray(frames) || frames.length === 0) {
        throw new SduiClientError(
            "[elur/sdui] client: entrega A2UI sin frames",
            [diagnostic("sdui.a2ui.shape", "schema", "error",
                "entrega A2UI vacía")]);
    }
    const policy = opts.policy;
    const requireSig = policy?.requireSig ?? opts.requireSig ?? false;
    const nowMs = policy?.nowMs ?? Date.now();
    let prevSeq: number | null = null;
    let delegatedGrants: SignerGrants | undefined;

    const first = frames[0];
    const last = frames[frames.length - 1];
    const batchSurfaceId = first?.surfaceId ?? "";
    const lastSigner = last?.sig?.kid ?? last?.sig?.key ?? "";
    const scopeKey = `a2ui:${batchSurfaceId}:${lastSigner}`;

    let storedState: EpochSeqState | null = null;
    if (isEpochSeqStore(policy?.seqs)) {
        storedState = await policy.seqs.readState(scopeKey);
    }
    let expectedPrevHash: string | null =
        opts.prevFrameHash !== undefined
            ? opts.prevFrameHash
            : (storedState?.lastFrameHash ?? null);
    let lastHash = "";

    for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (!frame || typeof frame !== "object" ||
            typeof frame.surfaceId !== "string" ||
            !Array.isArray(frame.messages)) {
            throw new SduiClientError(
                "[elur/sdui] client: frame A2UI mal formado",
                [diagnostic("sdui.a2ui.shape", "schema", "error",
                    "frame A2UI sin surfaceId o messages[]")]);
        }
        if (frame.surfaceId !== batchSurfaceId) {
            throw new SduiClientError(
                "[elur/sdui] client: lote A2UI mezcla múltiples surfaceId",
                [diagnostic("sdui.ctx.surface", "intent-auth", "error",
                    `frame[${i}] surfaceId="${frame.surfaceId}" !== "${batchSurfaceId}"`)]);
        }
        const ver = frame.a2ui ?? A2UI_WIRE_LEGACY_VERSION;
        if (!isSupportedA2uiWireVersion(ver)) {
            throw new SduiClientError(
                "[elur/sdui] client: versión wire A2UI no soportada",
                [diagnostic("sdui.a2ui.version", "schema", "error",
                    `a2ui=${String(frame.a2ui)} no soportada`)]);
        }
        if (policy?.minA2uiWireVersion !== undefined &&
            ver < policy.minA2uiWireVersion) {
            throw new SduiClientError(
                "[elur/sdui] client: downgrade de versión wire A2UI rechazado",
                [diagnostic("sdui.a2ui.version", "intent-auth", "error",
                    `a2ui=${ver} < mínimo exigido ${policy.minA2uiWireVersion}`)]);
        }
        const needSig = requireSig || Boolean(policy?.trustedSigners) || Boolean(policy?.trust);
        if (needSig && !frame.sig) {
            throw new SduiClientError(
                "[elur/sdui] client: firma A2UI ausente exigida",
                [diagnostic("sdui.sig.absent", "intent-auth", "error",
                    "la política exige sig y el frame A2UI no la trae")]);
        }
        if (frame.sig) {
            if (!opts.verify) {
                throw new SduiClientError(
                    "[elur/sdui] client: frame A2UI firmado sin VerifyFn",
                    [diagnostic("sdui.sig.unavailable", "intent-auth",
                        "error", "frame A2UI firmado sin VerifyFn inyectado")]);
            }
            const v = await verifyA2uiSignature(
                frame,
                opts.verify,
                policy?.trust ? undefined : policy?.trustedSigners,
            );
            if (!v.ok) {
                throw new SduiClientError(
                    "[elur/sdui] client: firma A2UI rechazada", v.diagnostics);
            }
            if (policy?.trust) {
                const tr = await verifyTrustChain(
                    frame.sig,
                    opts.verify,
                    policy.trust,
                    {
                        aud: policy.expectedAud ?? frame.aud,
                        surfaceId: frame.surfaceId,
                        tenant: policy.expectedTenant ?? frame.tenant,
                        nowMs,
                    },
                );
                if (!tr.ok) {
                    throw new SduiClientError(
                        "[elur/sdui] client: cadena de confianza A2UI rechazada",
                        tr.diagnostics);
                }
                if (tr.delegatedGrants) {
                    delegatedGrants = delegatedGrants
                        ? intersectGrants(delegatedGrants, tr.delegatedGrants)
                        : tr.delegatedGrants;
                }
            }
        }
        const ctxDiags = checkContextBinding(
            {
                aud: frame.aud,
                surfaceId: frame.surfaceId,
                tenant: frame.tenant,
                sessionId: frame.sessionId,
            },
            policy,
        );
        if (ctxDiags.length > 0) {
            throw new SduiClientError(
                "[elur/sdui] client: context binding A2UI rechazado", ctxDiags);
        }
        if (typeof frame.notBefore === "number" && nowMs < frame.notBefore) {
            throw new SduiClientError(
                "[elur/sdui] client: frame A2UI aún no válido",
                [diagnostic("sdui.env.not_yet_valid", "intent-auth", "error",
                    `notBefore ${frame.notBefore} > ahora`)]);
        }
        if (typeof frame.notAfter === "number" && nowMs > frame.notAfter) {
            throw new SduiClientError(
                "[elur/sdui] client: frame A2UI caducado",
                [diagnostic("sdui.env.expired", "intent-auth", "error",
                    `notAfter ${frame.notAfter} < ahora`)]);
        }

        // ADR-0227 §S4 — verificación de hash-chain (prevHash).
        const checkChain = Boolean(policy?.requireHashChain) ||
            frame.prevHash !== undefined;
        if (checkChain) {
            if (!frame.append) {
                if (frame.prevHash !== undefined && frame.prevHash !== null) {
                    throw new SduiClientError(
                        "[elur/sdui] client: checkpoint A2UI con prevHash no nulo",
                        [diagnostic("sdui.a2ui.chain_broken", "intent-auth", "error",
                            "un checkpoint (append:false) exige prevHash === null")]);
                }
            } else {
                if (typeof frame.prevHash !== "string" || frame.prevHash.length === 0 ||
                    expectedPrevHash === null || frame.prevHash !== expectedPrevHash) {
                    throw new SduiClientError(
                        "[elur/sdui] client: cadena de frames A2UI rota (prevHash)",
                        [diagnostic("sdui.a2ui.chain_broken", "intent-auth", "error",
                            `prevHash="${String(frame.prevHash)}" !== esperado "${String(expectedPrevHash)}" — requiere resync desde checkpoint`,
                            {
                                expected: String(expectedPrevHash),
                                actual: String(frame.prevHash),
                            })]);
                }
            }
        }
        lastHash = a2uiFrameHash(frame);
        expectedPrevHash = lastHash;

        if (policy?.lastSeq !== undefined || policy?.seqs) {
            if (typeof frame.seq !== "number" || !isFinite(frame.seq) ||
                frame.seq < 0 || Math.floor(frame.seq) !== frame.seq) {
                throw new SduiClientError(
                    "[elur/sdui] client: política seq sin entero válido en A2UI",
                    [diagnostic("sdui.env.seq", "intent-auth", "error",
                        "anti-rollback activo y el frame A2UI no declara seq")]);
            }
            if (prevSeq !== null && frame.seq <= prevSeq) {
                throw new SduiClientError(
                    "[elur/sdui] client: orden seq no monótono en lote A2UI",
                    [diagnostic("sdui.env.rollback", "intent-auth", "error",
                        `seq ${frame.seq} <= previo ${prevSeq} en lote A2UI`)]);
            }
            prevSeq = frame.seq;
        }
    }

    if (policy?.lastSeq !== undefined || policy?.seqs) {
        const stored = isEpochSeqStore(policy?.seqs)
            ? (storedState ? storedState.seq : null)
            : (policy?.seqs ? await policy.seqs.read(scopeKey) : null);
        const floor = Math.max(policy?.lastSeq ?? -1, stored ?? -1);
        const minBatchSeq = first.seq as number;
        if (minBatchSeq <= floor || (last.seq as number) <= floor) {
            throw new SduiClientError(
                "[elur/sdui] client: rollback A2UI rechazado",
                [diagnostic("sdui.env.rollback", "intent-auth", "error",
                    `seq ${String(minBatchSeq)} <= último aceptado ${floor}`,
                    { expected: `> ${floor}` })]);
        }
        if (last.sig && policy?.seqs) {
            try {
                if (isEpochSeqStore(policy.seqs)) {
                    await policy.seqs.writeState(scopeKey, {
                        epochSeq: storedState?.epochSeq ?? 0,
                        seq: last.seq as number,
                        lastFrameHash: lastHash,
                    });
                } else {
                    await policy.seqs.write(scopeKey, last.seq as number);
                }
            } catch (e) {
                throw new SduiClientError(
                    "[elur/sdui] client: piso seq A2UI no persistido",
                    [diagnostic("sdui.env.seq.persist", "intent-auth", "error",
                        "el store rechazó la escritura del piso A2UI",
                        { actual: e instanceof Error ? e.message : String(e) })]);
            }
        }
    }

    return {
        lastFrameHash: lastHash,
        lastSeq: typeof last.seq === "number" ? last.seq : null,
        ...(delegatedGrants ? { delegatedGrants } : {}),
    };
}
