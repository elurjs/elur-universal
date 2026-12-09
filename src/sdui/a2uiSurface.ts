// src/sdui/a2uiSurface.ts — superficie A2UI viva (ADR-0207).
//
// Separa los mensajes de DATOS (`updateDataModel`) de los ESTRUCTURALES
// (`createSurface`/`updateComponents`/`deleteSurface`):
//
// - datos: parchea las signals vivas del mount en un `batch()` — el
//   reconciler emite update-text/update-props puntuales, sin remontar
//   ni perder foco;
// - estructura: re-monta el envelope (el consumidor decide cómo, vía
//   `mount`).
//
// Con `sendDataModel: true`, cada acción A2UI (`a2ui.action`/
// `a2ui.function`) sincroniza los bindings two-way al model y adjunta
// `dataModel` al payload que recibe el agente.

import { batch } from "@elurjs/core/signals";
import {
    a2uiSignalName, createA2uiRenderer,
    type A2uiMutationSpec, type A2uiMutationStatus, type A2uiRenderer,
    type A2uiRendererOpts,
} from "./a2ui";
import {
    grantAllows, mountEnvelope, SENSITIVE_ACTION_MODULES, urlHost,
    type MountedSdui, type ValidateOpts,
} from "./envelope";
import type { IntentContext } from "./intents";
import { diagnostic, type Diagnostic } from "./diagnostics";
import {
    evaluatePermissionRequirement,
    type PermissionEvaluator,
    type PermissionStatus,
} from "./permissions";
import { resolveModule } from "../native/module";

export interface A2uiEphemeralState {
    focusedNodeId?: string | null;
    selectionStart?: number | null;
    selectionEnd?: number | null;
    scrollOffsets?: Record<string, number>;
    custom?: Record<string, unknown>;
}

export interface A2uiMountHandle {
    destroy?(): void;
    /** Captura estado efímero (foco, selección, scroll) antes de un remount por `updateComponents`. */
    captureState?(): A2uiEphemeralState | null;
    /** Restaura el estado efímero tras aplicar `updateComponents`. */
    restoreState?(state: A2uiEphemeralState): void;
}

export interface MountA2uiSurfaceOptions
    extends Omit<IntentContext, "signals" | "machines"> {
    /** Monta (o re-monta) el documento en el backend/reconciler. */
    mount: (mounted: MountedSdui) => A2uiMountHandle | void;
    validate?: ValidateOpts;
    /**
     * Preserva borradores two-way de signals vivas al recibir un `updateComponents`
     * estructural (default: `true`).
     */
    preserveDrafts?: boolean;
    /** Opciones reenviadas al renderer A2UI (ej. `designAdapter`, `catalogRegistry`). */
    rendererOpts?: A2uiRendererOpts;
}

export interface A2uiMutationState {
    readonly id: string;
    readonly statusPath: string;
    readonly status: A2uiMutationStatus;
    readonly pending: boolean;
    readonly error: string | null;
}

export interface A2uiSurfaceHandle {
    readonly surfaceId: string;
    readonly renderer: A2uiRenderer;
    /** Aplica un mensaje del stream; devuelve los diagnósticos nuevos. */
    apply(msg: unknown): Diagnostic[];
    mounted(): MountedSdui | null;
    model(): Record<string, unknown> | null;
    boundPaths(): Record<string, string>;
    /** Escribe los bindings two-way en el model y lo devuelve. */
    syncModel(): Record<string, unknown> | null;
    /** ADR-0242 — confirma una mutación pendiente (`pending → success`). */
    confirmMutation(mutationId: string): boolean;
    /** ADR-0242 — rechaza una mutación pendiente (`pending → error`) y revierte parches optimistas. */
    rejectMutation(mutationId: string, error?: string): boolean;
    /** ADR-0242 — estado actual de una mutación declarativa por id. */
    mutationState(mutationId: string): A2uiMutationState | null;
    /** ADR-0242 — notifica que la superficie recuperó foco (ejecuta `createSurface.onFocus`, ej. tras volver de Ajustes). */
    notifyFocus(): Promise<void>;
    /** ADR-0242 — solicita/consulta un permiso bajo demanda en esta superficie y actualiza `statusPath`. */
    requestPermission(req: {
        permission: string;
        mode?: "request" | "check";
        statusPath?: string;
        deniedMessage?: string;
        onResultEvent?: string;
    }): Promise<{ allowed: boolean; status: PermissionStatus }>;
    diagnostics(): readonly Diagnostic[];
    destroy(): void;
}

function isStructural(msg: Record<string, unknown>): boolean {
    return msg.createSurface !== undefined ||
        msg.updateComponents !== undefined ||
        msg.deleteSurface !== undefined;
}

/**
 * Sesión viva de una superficie A2UI sobre un renderer compartido.
 * `apply` puede llamarse con cada mensaje del stream (JSONL, SSE, …).
 */
export function mountA2uiSurface(
    renderer: A2uiRenderer,
    surfaceId: string,
    opts: MountA2uiSurfaceOptions,
): A2uiSurfaceHandle {
    let mounted: MountedSdui | null = null;
    let mountHandle: A2uiMountHandle | null = null;
    let dataPaths: string[] = [];
    const all: Diagnostic[] = [];
    let destroyed = false;

    type PendingMutation = {
        spec: A2uiMutationSpec;
        rollback: Array<{ path: string; hadValue: boolean; prevValue: unknown }>;
        timer?: ReturnType<typeof setTimeout>;
    };
    const pendingMutations = new Map<string, PendingMutation>();
    const mutationStates = new Map<string, A2uiMutationState>();

    const readPathValue = (pointer: string): { exists: boolean; value: unknown } => {
        const sigName = a2uiSignalName(pointer);
        if (mounted && sigName in mounted.signals) {
            return { exists: true, value: mounted.signals[sigName].value };
        }
        const m = renderer.model(surfaceId);
        if (!m) return { exists: false, value: undefined };
        const segs = pointer.replace(/^\/+/, "").split("/").filter(Boolean);
        let cur: unknown = m;
        for (const seg of segs) {
            if (cur === null || typeof cur !== "object" || !(seg in (cur as Record<string, unknown>))) {
                return { exists: false, value: undefined };
            }
            cur = (cur as Record<string, unknown>)[seg];
        }
        return { exists: true, value: cur };
    };

    const cloneVal = <T>(v: T): T => {
        if (v === null || typeof v !== "object") return v;
        try { return JSON.parse(JSON.stringify(v)) as T; } catch { return v; }
    };

    const writeDataPatch = (path: string, value: unknown): void => {
        const normPath = path.startsWith("/") ? path : `/${path}`;
        const specVer = renderer.specVersion(surfaceId) ?? "1.0";
        apply({
            version: specVer,
            updateDataModel: {
                surfaceId,
                path: normPath,
                value,
            },
        });
    };

    const setMutationStatus = (
        spec: A2uiMutationSpec,
        status: A2uiMutationStatus,
        error: string | null,
    ): void => {
        const base = spec.statusPath.replace(/\/+$/, "");
        const state: A2uiMutationState = {
            id: spec.id,
            statusPath: base,
            status,
            pending: status === "pending",
            error,
        };
        mutationStates.set(spec.id, state);
        batch(() => {
            writeDataPatch(`${base}/status`, status);
            writeDataPatch(`${base}/pending`, status === "pending");
            writeDataPatch(`${base}/error`, error);
        });
    };

    const confirmMutation = (mutationId: string): boolean => {
        const p = pendingMutations.get(mutationId);
        if (!p) return false;
        if (p.timer) clearTimeout(p.timer);
        pendingMutations.delete(mutationId);
        setMutationStatus(p.spec, "success", null);
        return true;
    };

    const rejectMutation = (mutationId: string, error = "mutation failed"): boolean => {
        const p = pendingMutations.get(mutationId);
        if (!p) return false;
        if (p.timer) clearTimeout(p.timer);
        pendingMutations.delete(mutationId);
        batch(() => {
            for (const snap of p.rollback) {
                writeDataPatch(snap.path, snap.hadValue ? snap.prevValue : null);
            }
            setMutationStatus(p.spec, "error", error);
        });
        return true;
    };

    const beginMutation = (spec: A2uiMutationSpec): void => {
        const existing = pendingMutations.get(spec.id);
        if (existing?.timer) clearTimeout(existing.timer);
        const rollback: PendingMutation["rollback"] = [];
        if (spec.optimistic) {
            for (const [rawPath] of Object.entries(spec.optimistic)) {
                const normPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
                const cur = readPathValue(normPath);
                rollback.push({
                    path: normPath,
                    hadValue: cur.exists,
                    prevValue: cloneVal(cur.value),
                });
            }
        }
        const entry: PendingMutation = { spec, rollback };
        if (spec.timeoutMs && spec.timeoutMs > 0) {
            entry.timer = setTimeout(() => {
                if (!destroyed) {
                    rejectMutation(spec.id, `timeout tras ${spec.timeoutMs}ms`);
                }
            }, spec.timeoutMs);
        }
        pendingMutations.set(spec.id, entry);
        batch(() => {
            if (spec.optimistic) {
                for (const [rawPath, val] of Object.entries(spec.optimistic)) {
                    writeDataPatch(rawPath, val);
                }
            }
            setMutationStatus(spec, "pending", null);
        });
    };

    const teardown = (): void => {
        try {
            mountHandle?.destroy?.();
        } catch {
            // Un teardown del consumidor no puede romper el stream.
        }
        mountHandle = null;
        mounted = null;
        dataPaths = [];
    };

    const sync = (): Record<string, unknown> | null => mounted
        ? renderer.syncModel(
            surfaceId,
            (name) => mounted!.signals[name]?.value,
        )
        : renderer.model(surfaceId);

    const invokeNativeModule = async (
        modName: string,
        cmdName: string,
        cmdArgs: Record<string, unknown>,
    ): Promise<unknown> => {
        if (opts.invoke) {
            return opts.invoke(modName, cmdName, cmdArgs);
        }
        const resolved = resolveModule(modName) as {
            invoke?: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
        } | null;
        if (!resolved || typeof resolved.invoke !== "function") {
            throw new Error(`[elur/sdui] módulo nativo "${modName}" no instalado o no disponible en este host`);
        }
        return resolved.invoke(cmdName, cmdArgs);
    };

    /** Envuelve las acciones del agente para:
     *  1) gestionar el ciclo declarativo de mutaciones (`idle → pending → success | error` + rollback)
     *  2) adjuntar `dataModel` cuando la superficie lo pidió (`sendDataModel: true`)
     *  3) ejecutar invocaciones declarativas `action.module` sobre módulos nativos instalados. */
    const actionsForMount = ():
        Record<string, (args: Record<string, unknown>) => void> | undefined => {
        const actions = opts.actions;
        const wantModel = renderer.sendDataModel(surfaceId);
        const out: Record<string, (args: Record<string, unknown>) => void> =
            actions ? { ...actions } : {};
        for (const name of ["a2ui.action", "a2ui.function"]) {
            const fn = out[name];
            if (typeof fn !== "function") continue;
            out[name] = (rawArgs: Record<string, unknown>) => {
                const mutSpec = name === "a2ui.action" &&
                    rawArgs.__mutation &&
                    typeof rawArgs.__mutation === "object"
                    ? (rawArgs.__mutation as A2uiMutationSpec)
                    : null;
                const cleanArgs: Record<string, unknown> = { ...rawArgs };
                if (mutSpec) {
                    delete cleanArgs.__mutation;
                    cleanArgs.mutationId = mutSpec.id;
                    beginMutation(mutSpec);
                }
                const model = wantModel ? sync() : null;
                const finalArgs = {
                    ...cleanArgs,
                    ...(model === null ? {} : { dataModel: model }),
                };
                try {
                    const ret = fn(finalArgs) as unknown;
                    if (mutSpec && ret && typeof (ret as PromiseLike<unknown>).then === "function") {
                        void Promise.resolve(ret).then(
                            () => { if (!destroyed) confirmMutation(mutSpec.id); },
                            (err: unknown) => {
                                if (!destroyed) {
                                    const msg = err instanceof Error ? err.message : String(err);
                                    rejectMutation(mutSpec.id, msg);
                                }
                            },
                        );
                    }
                } catch (err) {
                    if (mutSpec) {
                        const msg = err instanceof Error ? err.message : String(err);
                        rejectMutation(mutSpec.id, msg);
                    } else {
                        throw err;
                    }
                }
            };
        }
        out["a2ui.module"] = (rawArgs: Record<string, unknown>) => {
            const call = typeof rawArgs.call === "string" ? rawArgs.call : "";
            const dot = call.lastIndexOf(".");
            if (dot < 1 || dot === call.length - 1) return;
            const modName = call.slice(0, dot);
            const cmdName = call.slice(dot + 1);
            const cmdArgs = rawArgs.args && typeof rawArgs.args === "object" && !Array.isArray(rawArgs.args)
                ? (rawArgs.args as Record<string, unknown>)
                : {};
            const resultPath = typeof rawArgs.resultPath === "string" ? rawArgs.resultPath : "";
            const statusPath = typeof rawArgs.statusPath === "string" ? rawArgs.statusPath : "";
            const onResultEvent = typeof rawArgs.onResultEvent === "string" ? rawArgs.onResultEvent : "";
            const denyModule = (reason: string) => {
                if (statusPath) {
                    batch(() => {
                        writeDataPatch(statusPath, "error");
                        writeDataPatch(`${statusPath}Error`, reason);
                    });
                }
            };
            const vManifest = opts.validate?.manifest;
            const vGrants = opts.validate?.grants;
            const explicitInManifest = Boolean(vManifest?.modules?.[modName]?.[cmdName]);
            if (vManifest?.modules !== undefined && !explicitInManifest) {
                denyModule(`módulo "${call}" fuera de manifest.modules`);
                return;
            }
            if (vGrants !== undefined) {
                if (!grantAllows(vGrants.modules ?? [], call, { dotWild: true })) {
                    denyModule(`módulo "${call}" fuera de grants.modules`);
                    return;
                }
                if (call === "http.request" && vGrants.hosts !== undefined) {
                    const host = urlHost(cmdArgs.url);
                    if (!host || !grantAllows(vGrants.hosts, host)) {
                        denyModule(`egreso http.request a "${String(cmdArgs.url)}" fuera de grants.hosts`);
                        return;
                    }
                }
            } else if (SENSITIVE_ACTION_MODULES.has(modName) && !explicitInManifest) {
                denyModule(`módulo sensible "${call}" denegado por defecto en action.module`);
                return;
            }
            if (statusPath) {
                batch(() => {
                    writeDataPatch(statusPath, "running");
                    writeDataPatch(`${statusPath}Error`, null);
                });
            }
            void invokeNativeModule(modName, cmdName, cmdArgs).then(
                (res) => {
                    if (destroyed) return;
                    const canceled = Boolean(res && typeof res === "object" && (res as { canceled?: unknown }).canceled === true);
                    batch(() => {
                        if (resultPath && !canceled) {
                            writeDataPatch(resultPath, res);
                        }
                        if (statusPath) {
                            writeDataPatch(statusPath, canceled ? "canceled" : "success");
                            writeDataPatch(`${statusPath}Error`, null);
                        }
                    });
                    if (onResultEvent && typeof out["a2ui.action"] === "function") {
                        out["a2ui.action"]({
                            name: onResultEvent,
                            surface: surfaceId,
                            call,
                            canceled,
                            result: res,
                        });
                    }
                },
                (err: unknown) => {
                    if (destroyed) return;
                    const msg = err instanceof Error ? err.message : String(err);
                    if (statusPath) {
                        batch(() => {
                            writeDataPatch(statusPath, "error");
                            writeDataPatch(`${statusPath}Error`, msg);
                        });
                    }
                },
            );
        };
        return out;
    };

    const handlePermissionPush = async (req: {
        permission: string;
        mode?: "request" | "check";
        statusPath?: string;
        deniedMessage?: string;
        onResultEvent?: string;
    }): Promise<{ allowed: boolean; status: PermissionStatus }> => {
        const vGrants = opts.validate?.grants;
        if (vGrants?.permissions !== undefined && !grantAllows(vGrants.permissions, req.permission)) {
            if (!destroyed && req.statusPath) {
                const norm = req.statusPath.startsWith("/") ? req.statusPath : `/${req.statusPath}`;
                batch(() => {
                    writeDataPatch(norm, "denied");
                    if (req.deniedMessage !== undefined) {
                        writeDataPatch(`${norm}Message`, req.deniedMessage);
                    }
                });
            }
            return { allowed: false, status: "denied" };
        }
        const res = await evaluatePermissionRequirement(req, opts.permissions as PermissionEvaluator | null | undefined);
        if (destroyed) return { allowed: res.allowed, status: res.status };
        if (req.statusPath) {
            const norm = req.statusPath.startsWith("/") ? req.statusPath : `/${req.statusPath}`;
            batch(() => {
                writeDataPatch(norm, res.status);
                if (req.deniedMessage !== undefined) {
                    writeDataPatch(`${norm}Message`, res.allowed ? null : req.deniedMessage);
                }
            });
        }
        if (req.onResultEvent) {
            const act = actionsForMount()?.["a2ui.action"];
            if (typeof act === "function") {
                act({
                    name: req.onResultEvent,
                    surface: surfaceId,
                    permission: req.permission,
                    status: res.status,
                    allowed: res.allowed,
                });
            }
        }
        return { allowed: res.allowed, status: res.status };
    };

    const mountNow = (ephemeral: A2uiEphemeralState | null = null, triggerMount = false): Diagnostic[] => {
        teardown();
        const env = renderer.envelope(surfaceId);
        if (!env) return renderer.envelopeDiagnostics(surfaceId);
        const translated = renderer.envelopeDiagnostics(surfaceId);
        try {
            const m = mountEnvelope(env, {
                invoke: invokeNativeModule,
                nav: opts.nav,
                warn: opts.warn,
                actions: actionsForMount(),
                onEmit: opts.onEmit,
                format: opts.format,
                permissions: opts.permissions,
            }, opts.validate);
            mounted = m;
            // Drena cualquier delta previo al mount inicial: el árbol recién
            // montado ya materializó el snapshot actual del model.
            renderer.takeDataDelta?.(surfaceId);
            dataPaths = [];
            mountHandle = opts.mount(m) ?? null;
            if (ephemeral !== null) {
                try {
                    mountHandle?.restoreState?.(ephemeral);
                } catch {
                    // Un fallo al restaurar estado efímero no debe romper el mount.
                }
            }
            if (triggerMount && m.runOnMount) {
                void m.runOnMount();
            }
            all.push(...translated, ...m.diagnostics);
            return [...translated, ...m.diagnostics];
        } catch (e) {
            const errDiags = (e as { diagnostics?: Diagnostic[] })
                .diagnostics;
            if (errDiags) {
                all.push(...translated, ...errDiags);
                return [...translated, ...errDiags];
            }
            const d = diagnostic(
                "sdui.a2ui.mount", "schema", "error",
                `mount de ${surfaceId} falló: ${String(e)}`,
            );
            all.push(...translated, d);
            return [...translated, d];
        }
    };

    const apply = (msg: unknown): Diagnostic[] => {
        if (destroyed) return [];
        let obj = msg !== null && typeof msg === "object"
            ? msg as Record<string, unknown> : null;
        if (obj !== null) {
            // ADR-0226 — completa surfaceId implícito en parches locales
            // (p.ej. puente viewport `/vw`/`/vh` del shell consumidor).
            for (const key of ["updateDataModel", "updateComponents", "deleteSurface"] as const) {
                const inner = obj[key];
                if (inner !== null && typeof inner === "object" &&
                    (inner as { surfaceId?: unknown }).surfaceId === undefined) {
                    const spec = renderer.specVersion(surfaceId);
                    obj = {
                        ...(spec && obj.version === undefined ? { version: spec } : {}),
                        ...obj,
                        [key]: { surfaceId, ...(inner as object) },
                    };
                    break;
                }
            }
        }
        const structural = obj !== null && isStructural(obj);
        const isUpdateComponents = obj !== null && obj.updateComponents !== undefined;
        let ephemeral: A2uiEphemeralState | null = null;
        if (isUpdateComponents && mounted !== null) {
            // Sincroniza borradores locales (signals two-way) al dataModel del
            // renderer ANTES de desmontar para que un cambio estructural del
            // agente no borre lo que el operador estaba escribiendo.
            if (opts.preserveDrafts !== false) {
                sync();
            }
            try {
                ephemeral = mountHandle?.captureState?.() ?? null;
            } catch {
                ephemeral = null;
            }
        }
        const diags = renderer.apply(obj ?? msg);
        all.push(...diags);

        if (structural) {
            if (!renderer.surfaces().includes(surfaceId)) {
                teardown();
                return diags;
            }
            // Sin root todavía (createSurface / updateComponents
            // parcial): no hay nada que montar aún.
            const isFirstMount = mounted === null;
            const mountedDiags = mountNow(ephemeral, isFirstMount);
            return [...diags, ...mountedDiags];
        }

        // ADR-0242: mensaje push `requestPermission` en cualquier momento del flujo del agente.
        if (obj?.requestPermission && typeof obj.requestPermission === "object") {
            const rp = obj.requestPermission as {
                surfaceId?: string;
                permission?: string;
                mode?: "request" | "check";
                statusPath?: string;
                deniedMessage?: string;
                onResultEvent?: string;
            };
            if ((!rp.surfaceId || rp.surfaceId === surfaceId) && typeof rp.permission === "string" && rp.permission) {
                void handlePermissionPush({
                    permission: rp.permission,
                    mode: rp.mode,
                    statusPath: rp.statusPath,
                    deniedMessage: rp.deniedMessage,
                    onResultEvent: rp.onResultEvent,
                });
            }
            return diags;
        }

        // Datos: solo si ya hay un árbol montado. Si aún no, el mount
        // inicial ya leerá el model actualizado.
        if (mounted !== null && obj?.updateDataModel !== undefined) {
            const sigs = mounted.signals;
            const delta = typeof renderer.takeDataDelta === "function"
                ? renderer.takeDataDelta(surfaceId)
                : null;
            if (delta !== null) {
                // Camino O(profundidad + |subárbol|): solo toca las signals
                // afectadas por el JSON Pointer del parche.
                batch(() => {
                    for (const [name, value] of Object.entries(delta.changed)) {
                        const s = sigs[name];
                        if (s) s.value = value;
                    }
                    // Una clave borrada del model no puede dejar el valor
                    // viejo en una signal que un `when` sigue leyendo.
                    for (let i = 0; i < delta.removed.length; i++) {
                        const s = sigs[delta.removed[i]];
                        if (s) s.value = null;
                    }
                });
            } else {
                // Fallback para renderers custom sin takeDataDelta.
                const next = renderer.dataSignals(surfaceId) ?? {};
                const removed = dataPaths.filter((p) => !(p in next));
                batch(() => {
                    for (const [name, value] of Object.entries(next)) {
                        const s = sigs[name];
                        if (s) s.value = value;
                    }
                    for (const name of removed) {
                        const s = sigs[name];
                        if (s) s.value = null;
                    }
                });
                dataPaths = Object.keys(next);
            }
        }
        return diags;
    };

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        for (const p of pendingMutations.values()) {
            if (p.timer) clearTimeout(p.timer);
        }
        pendingMutations.clear();
        teardown();
        renderer.dispose(surfaceId);
    };

    return {
        surfaceId,
        renderer,
        apply,
        mounted: () => mounted,
        model: () => renderer.model(surfaceId),
        boundPaths: () => renderer.boundPaths(surfaceId),
        syncModel: sync,
        confirmMutation,
        rejectMutation,
        mutationState: (id: string) => mutationStates.get(id) ?? null,
        notifyFocus: async () => {
            if (!destroyed && mounted?.runOnFocus) {
                await mounted.runOnFocus();
            }
        },
        requestPermission: handlePermissionPush,
        diagnostics: () => all,
        destroy,
    };
}

/** Conveniencia: renderer propio para una única superficie. */
export function createA2uiSurface(
    surfaceId: string,
    opts: MountA2uiSurfaceOptions,
): A2uiSurfaceHandle {
    return mountA2uiSurface(createA2uiRenderer(opts.rendererOpts), surfaceId, opts);
}
