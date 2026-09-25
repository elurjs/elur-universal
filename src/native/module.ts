// Primitivas del plugin SDK — §6.2 · NATIVE_ABI_VERSION 2 (ADR-0043/0055)
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [opcional]
//   host → JS:   dispatchEvent("__elur_module_result",
//                  '{"callId":N,"ok":bool,"data":…|"error":{"code","msg"}}')
//                dispatchEvent("__elur_module_event",
//                  '{"module":"x","event":"y","data":…}')
// Los nombres __elur_module_* están reservados por el host embebido.

import { NATIVE_ABI_VERSION, SHARED_MEMORY_CAPABILITY } from "./manifest";
import type { NativeModuleDef, CommandSpec, PermissionDecl } from "./manifest";

export { NATIVE_ABI_VERSION, SHARED_MEMORY_CAPABILITY };
export {
    attachSharedRegion,
    disposeSharedRegions,
    resolveSharedMarker,
    sharedMemoryAvailable,
} from "./sharedMemory";
export type { SharedRegion, SharedRegionDecl } from "./sharedMemory";
export type { NativeModuleDef, CommandSpec, PermissionDecl };

/** Valida el manifiesto contra el ABI vigente. Fall-loud. */
export function defineNativeModule(def: NativeModuleDef): NativeModuleDef {
    if (!def || typeof def !== "object") throw new Error("[native] def inválida");
    if (typeof def.name !== "string" || !def.name) {
        throw new Error("[native] name requerido");
    }
    if (def.abiVersion !== NATIVE_ABI_VERSION) {
        throw new Error(
            "[native] abiVersion " + def.abiVersion + " != " + NATIVE_ABI_VERSION +
            " — el plugin se compiló contra otro ABI host↔módulo",
        );
    }
    if (!Array.isArray(def.capabilities) || def.capabilities.length === 0) {
        throw new Error("[native] capabilities[] vacío en " + def.name);
    }
    if (!def.commands && !def.hostObjects && !def.platformViews && !def.events && !def.sharedMemory) {
        throw new Error("[native] " + def.name + " no declara ninguna primitiva");
    }
    if (def.sharedMemory) {
        if (def.capabilities.indexOf(SHARED_MEMORY_CAPABILITY) < 0) {
            throw new Error(
                "[native] " + def.name + " declara sharedMemory sin la capability " +
                SHARED_MEMORY_CAPABILITY,
            );
        }
        for (const region in def.sharedMemory) {
            const d = def.sharedMemory[region];
            if (!d || typeof d.byteLength !== "number" || d.byteLength <= 0) {
                throw new Error("[native] " + def.name + "." + region + " sin byteLength > 0");
            }
            if (d.mode === "ring") {
                throw new Error("[native] " + def.name + "." + region + ": mode ring sin implementar (ADR-0055)");
            }
        }
    }
    if (def.commands) {
        for (const cmd in def.commands) {
            const spec = def.commands[cmd];
            if (!spec || typeof spec.input !== "object" || typeof spec.output !== "object") {
                throw new Error("[native] " + def.name + "." + cmd + " sin spec input/output");
            }
        }
    }
    return def;
}

/** Superficie host que el runtime necesita (ElurBridge o TestHost). */
export type CommandBridge = {
    callCommand(callId: number, module: string, command: string, argsJson: string): void;
    cancelCommand?(callId: number): void;
};

export type ModuleEvent = { module: string; event: string; data: unknown };

export type Invocation = Promise<unknown> & { cancel(): void };

export type ModuleHandle = {
    name: string;
    invoke(command: string, args?: Record<string, unknown>): Invocation;
    on(event: string, cb: (data: unknown) => void): () => void;
};

export type ModuleRuntime = {
    /** Instala el módulo validado; devuelve su handle. */
    register(def: NativeModuleDef): ModuleHandle;
    module(name: string): ModuleHandle | null;
    /** Punto de entrada del host: resultado de un callId pendiente. */
    dispatchResult(callId: number, ok: boolean, payload: unknown): void;
    /** Punto de entrada del host: evento de módulo. */
    dispatchEvent(evt: ModuleEvent): void;
    /** Cancela y rechaza todas las invocaciones pendientes. */
    reset(): void;
};

// extends Error es inseguro en ES5 (message/prototype se pierden en el
// down-compile) — el error tipado se construye por factory.
function moduleError(code: string, msg: string): Error & { code: string } {
    const e = new Error(msg) as Error & { code: string };
    e.code = code;
    return e;
}

type PendingSlot = {
    resolve(v: unknown): void;
    reject(e: Error): void;
    module: string;
    command: string;
};

export function createModuleRuntime(bridge: CommandBridge): ModuleRuntime {
    const handles: Record<string, ModuleHandle> = {};
    const pending: Record<number, PendingSlot> = {};
    const listeners: Record<string, Array<(data: unknown) => void>> = {};
    let nextCallId = 1;

    function invoke(def: NativeModuleDef, command: string, args?: Record<string, unknown>): Invocation {
        if (!def.commands || !def.commands[command]) {
            const p = Promise.reject(
                moduleError("ENOENT", "[native] " + def.name + "." + command + " no declarado"),
            ) as Invocation;
            p.cancel = () => { };
            return p;
        }
        const callId = nextCallId++;
        const p = new Promise<unknown>((resolve, reject) => {
            pending[callId] = { resolve, reject, module: def.name, command };
            try {
                bridge.callCommand(callId, def.name, command, args ? JSON.stringify(args) : "{}");
            } catch (e) {
                delete pending[callId];
                reject(e instanceof Error ? e : new Error(String(e)));
            }
        }) as Invocation;
        p.cancel = () => {
            const slot = pending[callId];
            if (!slot) return;
            delete pending[callId];
            try {
                bridge.cancelCommand?.(callId);
            } catch { /* host caído durante cancelación */ }
            slot.reject(moduleError("ECANCEL", "[native] invocación cancelada"));
        };
        return p;
    }

    function register(def: NativeModuleDef): ModuleHandle {
        defineNativeModule(def);
        const handle: ModuleHandle = {
            name: def.name,
            invoke: (command, args) => invoke(def, command, args),
            on: (event, cb) => {
                const key = def.name + ":" + event;
                (listeners[key] = listeners[key] || []).push(cb);
                return () => {
                    const list = listeners[key];
                    if (!list) return;
                    const i = list.indexOf(cb);
                    if (i >= 0) list.splice(i, 1);
                };
            },
        };
        handles[def.name] = handle;
        return handle;
    }

    return {
        register,
        module: (name) => handles[name] || null,

        dispatchResult(callId, ok, payload) {
            const slot = pending[callId];
            if (!slot) return; // tardío tras cancel/reset — ignorado
            delete pending[callId];
            if (ok) {
                slot.resolve(payload);
            } else {
                const e = payload as { code?: string; msg?: string };
                slot.reject(moduleError(e?.code || "EHOST", e?.msg || "[native] fallo host"));
            }
        },

        dispatchEvent(evt) {
            if (!evt || typeof evt.module !== "string") return;
            const list = listeners[evt.module + ":" + evt.event];
            if (!list) return;
            for (const cb of list.slice()) cb(evt.data);
        },

        reset() {
            for (const id in pending) {
                const slot = pending[+id];
                delete pending[+id];
                slot.reject(moduleError("ERESET", "[native] runtime reiniciado"));
            }
            // U10: los listeners son closures de la sesión muerta — sin
            // vaciarlos, dispatchEvent post-reset invoca código de la
            // runtime anterior.
            for (const key in listeners) delete listeners[key];
        },
    };
}
