// Variante web de módulo nativo (spec §15 D-F, ADR-0082). DOM-free —
// el contrato es JS puro; la impl concreta del plugin puede usar DOM
// (navigator, mediaDevices…) porque solo se registra en el entry web.
//
// Un módulo declara `def.fallback.web = "<ruta>"` (espejo al manifest
// por defToPluginManifest) y el paquete publica esa entrada: al
// importarla se auto-registra vía registerWebModule — simétrico a
// `registry.register(ElurI18nModule(ctx))` en MainActivity, pero el
// "import" es el equivalente web al binding host. mountWebApp crea un
// ModuleRuntime sobre el bridge local de este archivo y llama a
// negotiate() — misma semántica que el host embebido: `platforms` sin
// "web" o impl no registrada → sentinel `unavailable` (optional) o
// `module_not_found` (required). Declarar fallback.web sin registrar
// la impl = módulo ausente (el bundle no incluyó la variante).
//
//   JS → impl:   onCommand(callId, command, argsJson, reply)
//   impl → JS:   reply.ok(dataJson) / reply.err(code, msg)
//                attach(emit) → emit(event, dataJson)  [ElurEventSource]
//
// El wire entre handle e impl replica el del host (JSON strings) para
// que la variante web valide el mismo contrato — un impl que se salta
// la serialización divergiría del binding nativo.

import {
    MODULE_CTL,
    NATIVE_ABI_VERSION,
    PERMISSION_REQUEST,
    createModuleRuntime,
    mergeDeclaredModules,
    moduleError,
} from "./module";
import type {
    CommandBridge,
    ModuleEntry,
    ModuleRuntime,
    NativeModuleDef,
} from "./module";

/** Reply del canal web — espejo de `ModuleReply` (ModuleRegistry.kt).
 *  `dataJson` se parsea antes de resolver: el impl produce JSON como
 *  el host. */
export type WebModuleReply = {
    ok(dataJson: string): void;
    err(code: string, msg: string): void;
};

/** Espejo JS de `ElurModule` + `ElurEventSource` (ModuleRegistry.kt):
 *  misma superficie, mismas convenciones de wire (`<obj>/create`,
 *  `release`, handleId opaco en args). */
export type WebModule = {
    readonly name: string;
    onCommand(
        callId: number, command: string, argsJson: string,
        reply: WebModuleReply,
    ): void;
    /** Cancelación cooperativa (best-effort). */
    onCancel?(callId: number): void;
    /** Cierre de época — liberar handles vivos (§7.4.3). */
    onSessionEnd?(): void;
    /** El runtime inyecta el emisor al registrar — ElurEventSource. */
    attach?(emit: (event: string, dataJson: string) => void): void;
    /** Gate de suscripciones: la primera enciende el producer, la
     *  última baja lo apaga (§11.2.4). */
    onEventSubscription?(event: string, active: boolean): void;
    /**
     * Comando estándar `permission.request` (spec §10.2, ADR-0093):
     * el bridge lo intercepta antes de `onCommand` — el impl corre el
     * flujo del navegador para el `id` (navigator.permissions,
     * mediaDevices…) y responde `{granted: bool}`. Impl sin el hook →
     * `unavailable` (host sin flujo); el id ya vino validado contra
     * `def.permissions` por el runtime.
     */
    requestPermission?(id: string, reply: WebModuleReply): void;
};

const impls: Record<string, WebModule> = {};

/** Registra la variante web del módulo. Idempotente por nombre — la
 *  misma impl importada dos veces (bundle + subpath) no duplica. */
export function registerWebModule(impl: WebModule): void {
    if (!impl || typeof impl.name !== "string" || !impl.name) {
        throw new Error("[native] registerWebModule: impl sin name");
    }
    impls[impl.name] = impl;
}

/** Quita la impl — tests y remount de desarrollo. */
export function unregisterWebModule(name: string): void {
    delete impls[name];
}

/** Nombres con impl web registrada (hello.modules del host local). */
export function registeredWebModules(): string[] {
    return Object.keys(impls).sort();
}

let nextSession = 1;

/** ModuleRuntime sobre un bridge in-process hacia las impls web
 *  registradas. El ctl se atiende localmente (handshake/subscribe/
 *  unsubscribe/release-all) — mismo contrato que ModuleRegistry, sin
 *  postToJs porque la respuesta puede resolverse en el mismo stack. */
export function createWebModuleRuntime(): ModuleRuntime {
    let rt: ModuleRuntime;
    const sessionId = nextSession++;
    const attached = new Set<string>();
    /** callId → impl que lo atiende, para cancelCommand. */
    const inflight = new Map<number, WebModule>();

    function replyFor(impl: WebModule, callId: number): WebModuleReply {
        let done = false;
        return {
            ok(dataJson) {
                if (done) return;
                done = true;
                inflight.delete(callId);
                let data: unknown;
                try {
                    data = JSON.parse(dataJson);
                } catch {
                    rt.dispatchResult(callId, false, {
                        code: "internal",
                        msg: impl.name + ": reply.ok con JSON inválido",
                    });
                    return;
                }
                rt.dispatchResult(callId, true, data);
            },
            err(code, msg) {
                if (done) return;
                done = true;
                inflight.delete(callId);
                rt.dispatchResult(callId, false, { code, msg });
            },
        };
    }

    function ensureAttached(impl: WebModule): void {
        if (impl.attach && !attached.has(impl.name)) {
            attached.add(impl.name);
            impl.attach((event, dataJson) => {
                let data: unknown;
                try {
                    data = JSON.parse(dataJson);
                } catch {
                    data = dataJson;
                }
                rt.dispatchEvent({
                    module: impl.name,
                    event,
                    sessionId: rt.sessionInfo()?.sessionId ?? sessionId,
                    data,
                });
            });
        }
    }

    function ctl(callId: number, command: string, argsJson: string): void {
        if (command === "handshake") {
            rt.dispatchResult(callId, true, {
                sessionId,
                platform: "web",
                primitives: ["commands", "events", "host-objects"],
                modules: registeredWebModules(),
                // ABI del host (este runtime local): el hello declara
                // la misma versión que implementa (ADR-0098).
                moduleAbi: NATIVE_ABI_VERSION,
            });
            return;
        }
        // subscribe/unsubscribe/release-all viajan fire-and-forget
        // (el JS no espera reply — §11.2); el gate llega al producer.
        let args: Record<string, unknown>;
        try {
            args = JSON.parse(argsJson) as Record<string, unknown>;
        } catch {
            return;
        }
        if (command === "release-all") {
            for (const name in impls) impls[name].onSessionEnd?.();
            return;
        }
        const impl = impls[args.module as string];
        if (!impl || typeof args.event !== "string") return;
        if (command === "subscribe") {
            ensureAttached(impl);
            impl.onEventSubscription?.(args.event, true);
        } else if (command === "unsubscribe") {
            impl.onEventSubscription?.(args.event, false);
        }
    }

    const bridge: CommandBridge = {
        callCommand(callId, module, command, argsJson) {
            if (module === MODULE_CTL) {
                ctl(callId, command, argsJson);
                return;
            }
            const impl = impls[module];
            if (!impl) {
                rt.dispatchResult(callId, false, {
                    code: "module_not_found",
                    msg: module + " sin variante web registrada",
                });
                return;
            }
            ensureAttached(impl);
            // Comando estándar §10.2 — espejo del ModuleRegistry: lo
            // atiende la capa host (aquí el bridge), nunca el
            // onCommand del impl. id ya validado por el runtime JS.
            if (command === PERMISSION_REQUEST) {
                inflight.set(callId, impl);
                try {
                    const id = (JSON.parse(argsJson) as { id?: unknown }).id;
                    if (typeof id !== "string" || !impl.requestPermission) {
                        inflight.delete(callId);
                        rt.dispatchResult(callId, false, {
                            code: "unavailable",
                            msg: impl.name + ": sin flujo web de permisos",
                        });
                        return;
                    }
                    impl.requestPermission(id, replyFor(impl, callId));
                } catch (e) {
                    inflight.delete(callId);
                    rt.dispatchResult(callId, false, {
                        code: "internal",
                        msg: impl.name + ".permission.request lanzó: " +
                            (e instanceof Error ? e.message : String(e)),
                    });
                }
                return;
            }
            inflight.set(callId, impl);
            try {
                impl.onCommand(callId, command, argsJson, replyFor(impl, callId));
            } catch (e) {
                inflight.delete(callId);
                rt.dispatchResult(callId, false, {
                    code: "internal",
                    msg: impl.name + "." + command + " lanzó: " +
                        (e instanceof Error ? e.message : String(e)),
                });
            }
        },
        cancelCommand(callId) {
            const impl = inflight.get(callId);
            if (impl) {
                inflight.delete(callId);
                impl.onCancel?.(callId);
            }
        },
    };
    rt = createModuleRuntime(bridge);
    return rt;
}

/**
 * ADR-0076/0100/0134 — negociación web única (SPA y SSR hidratado):
 * defs explícitos + auto-declarados por import. `required` sin variante
 * web aborta con `module_not_found`; `optional` entrega el sentinel
 * `unavailable`. Publica el registro ambient (resolveModule/whenModule).
 */
export async function negotiateWebModules(declared?: {
    required?: NativeModuleDef[];
    optional?: NativeModuleDef[];
}): Promise<{ modules: Record<string, ModuleEntry>; runtime: ModuleRuntime | null }> {
    const modules: Record<string, ModuleEntry> = {};
    const defs = mergeDeclaredModules(declared);
    if (!defs) return { modules, runtime: null };
    const runtime = createWebModuleRuntime();
    const neg = await runtime.negotiate(defs);
    for (const k in neg.handles) modules[k] = neg.handles[k];
    if (!neg.ok) {
        runtime.reset();
        throw moduleError(
            "module_not_found",
            "[native] módulos requeridos sin variante web: " + neg.missing.join(","));
    }
    return { modules, runtime };
}
