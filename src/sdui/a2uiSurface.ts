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
import { createA2uiRenderer, type A2uiRenderer } from "./a2ui";
import {
    mountEnvelope, type MountedSdui, type ValidateOpts,
} from "./envelope";
import type { IntentContext } from "./intents";
import { diagnostic, type Diagnostic } from "./diagnostics";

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

    /** Envuelve las acciones del agente para adjuntar `dataModel` cuando
     *  la superficie lo pidió (`sendDataModel: true`). */
    const actionsForMount = ():
        Record<string, (args: Record<string, unknown>) => void> | undefined => {
        const actions = opts.actions;
        if (!actions) return undefined;
        if (!renderer.sendDataModel(surfaceId)) return actions;
        const out: Record<string, (args: Record<string, unknown>) => void> =
            { ...actions };
        for (const name of ["a2ui.action", "a2ui.function"]) {
            const fn = out[name];
            if (typeof fn !== "function") continue;
            out[name] = (args: Record<string, unknown>) => {
                const model = sync();
                fn({
                    ...args,
                    ...(model === null ? {} : { dataModel: model }),
                });
            };
        }
        return out;
    };

    const mountNow = (ephemeral: A2uiEphemeralState | null = null): Diagnostic[] => {
        teardown();
        const env = renderer.envelope(surfaceId);
        if (!env) return renderer.envelopeDiagnostics(surfaceId);
        const translated = renderer.envelopeDiagnostics(surfaceId);
        try {
            const m = mountEnvelope(env, {
                invoke: opts.invoke,
                nav: opts.nav,
                warn: opts.warn,
                actions: actionsForMount(),
                onEmit: opts.onEmit,
                format: opts.format,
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
            const mountedDiags = mountNow(ephemeral);
            return [...diags, ...mountedDiags];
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
        diagnostics: () => all,
        destroy,
    };
}

/** Conveniencia: renderer propio para una única superficie. */
export function createA2uiSurface(
    surfaceId: string,
    opts: MountA2uiSurfaceOptions,
): A2uiSurfaceHandle {
    return mountA2uiSurface(createA2uiRenderer(), surfaceId, opts);
}
