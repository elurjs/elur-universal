// Primitivas del plugin SDK — §6.2 · NATIVE_ABI_VERSION 3
// (ADR-0043/0051/0076).
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [opcional]
//                — control: handshake / subscribe / unsubscribe viajan
//                  como commands sobre el módulo reservado MODULE_CTL
//                  ("__elur_module_ctl"); el host lo atiende internamente
//                  (cero glue nuevo por motor — spec §4.1/§11).
//   host → JS:   dispatchEvent("__elur_module_result",
//                  '{"callId":N,"ok":bool,"data":…|"error":{"code","msg"}}')
//                dispatchEvent("__elur_module_event",
//                  '{"module":"x","event":"y","sessionId":N,"data":…}')
// Los nombres __elur_module_* están reservados por el host embebido.
// Errores: vocabulario canónico ModuleErrorCode (v4.1 §6.2.5 + adiciones).

import {
    MODULE_CTL,
    NATIVE_ABI_VERSION,
    PLATFORM_NAMES,
    SHARED_MEMORY_CAPABILITY,
} from "./manifest";
import type {
    CommandSpec,
    EventDecl,
    NativeModuleDef,
    PermissionDecl,
} from "./manifest";
import { isSharedMarker, resolveSharedMarker } from "./sharedMemory";

export { NATIVE_ABI_VERSION, SHARED_MEMORY_CAPABILITY, MODULE_CTL };
export {
    attachSharedRegion,
    disposeSharedRegions,
    resolveSharedMarker,
    sharedMemoryAvailable,
} from "./sharedMemory";
export type { SharedRegion, SharedRegionDecl } from "./sharedMemory";
export type {
    NativeModuleDef,
    CommandSpec,
    PermissionDecl,
    EventDecl,
    ModuleErrorCode,
    UnavailableReason,
} from "./manifest";

// extends Error es inseguro en ES5 (message/prototype se pierden en el
// down-compile) — el error tipado se construye por factory.
export function moduleError(code: string, msg: string): Error & { code: string } {
    const e = new Error(msg) as Error & { code: string };
    e.code = code;
    return e;
}

const EVENT_CLASSES = ["discrete", "continuous"];

function checkEventMap(
    name: string, field: string, events: Record<string, EventDecl> | undefined,
): void {
    if (!events) return;
    for (const ev in events) {
        const cls = events[ev] && events[ev].class;
        if (EVENT_CLASSES.indexOf(cls) < 0) {
            throw new Error(
                "[native] " + name + "." + field + "." + ev +
                " sin class discrete|continuous");
        }
    }
}

function checkSerializable(name: string, v: unknown, seen: unknown[]): void {
    if (typeof v === "function") {
        throw new Error("[native] " + name + " no es JSON-serializable (función)");
    }
    if (v === null || typeof v !== "object") return;
    if (seen.indexOf(v) >= 0) {
        throw new Error("[native] " + name + " no es JSON-serializable (circular)");
    }
    seen.push(v);
    for (const k in v as Record<string, unknown>) {
        checkSerializable(name, (v as Record<string, unknown>)[k], seen);
    }
    seen.pop();
}

function checkCommandSpecs(
    name: string, field: string, cmds: Record<string, CommandSpec> | undefined,
): void {
    if (!cmds) return;
    for (const cmd in cmds) {
        const spec = cmds[cmd];
        if (!spec || typeof spec.input !== "object" || typeof spec.output !== "object") {
            throw new Error(
                "[native] " + name + "." + cmd + " sin spec input/output");
        }
        const t = spec.threading;
        if (t !== undefined && t !== "main" && t !== "worker" && t !== "any") {
            throw new Error(
                "[native] " + name + "." + cmd + " threading inválido");
        }
        if (spec.timeoutMs !== undefined &&
            (typeof spec.timeoutMs !== "number" || spec.timeoutMs <= 0)) {
            throw new Error(
                "[native] " + name + "." + cmd + " timeoutMs debe ser > 0");
        }
    }
}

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
    if (def.platforms !== undefined) {
        if (!Array.isArray(def.platforms)) {
            throw new Error("[native] " + def.name + ".platforms debe ser lista");
        }
        for (const p of def.platforms) {
            if (PLATFORM_NAMES.indexOf(p) < 0) {
                throw new Error(
                    "[native] " + def.name + ".platforms: '" + p +
                    "' fuera del vocabulario canónico (manifest.ts)");
            }
        }
    }
    checkSerializable(def.name, def, []);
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
    checkCommandSpecs(def.name, "commands", def.commands);
    checkEventMap(def.name, "events", def.events);
    if (def.hostObjects) {
        for (const h in def.hostObjects) {
            const ho = def.hostObjects[h];
            checkCommandSpecs(def.name, "hostObjects." + h, ho && ho.methods);
            checkEventMap(def.name, "hostObjects." + h, ho && ho.events);
        }
    }
    if (def.platformViews) {
        for (const v in def.platformViews) {
            const pv = def.platformViews[v];
            if (!pv || typeof pv.props !== "object") {
                throw new Error(
                    "[native] " + def.name + ".platformViews." + v + " sin props");
            }
            checkEventMap(def.name, "platformViews." + v, pv.events);
        }
    }
    return def;
}

/** Superficie host que el runtime necesita (ElurBridge o TestHost). */
export type CommandBridge = {
    callCommand(callId: number, module: string, command: string, argsJson: string): void;
    cancelCommand?(callId: number): void;
};

export type ModuleEvent = {
    module: string;
    event: string;
    /** Epoch del host que emitió — el runtime descarta eventos de otra
     *  sesión (ADR-0076 §11.2.3). */
    sessionId?: number;
    data: unknown;
};

/** Descriptor de sesión devuelto por el handshake ctl (ADR-0076):
 *  identidad de época, plataforma que responde, catálogo de primitivas
 *  y módulos registrados en el host. */
export type ModuleHello = {
    sessionId: number;
    platform: string;
    primitives: string[];
    modules: string[];
};

export type Invocation = Promise<unknown> & { cancel(): void };

export type ModuleHandle = {
    name: string;
    invoke(command: string, args?: Record<string, unknown>): Invocation;
    on(event: string, cb: (data: unknown) => void): () => void;
};

/** Entrada negociada: handle vivo o sentinel explícito — nunca null
 *  implícito (spec §8.3.3). */
export type ModuleEntry =
    | ModuleHandle
    | { status: "unavailable"; reason: string };

export type ModuleNegotiation = {
    ok: boolean;
    /** Nombres required que el host no puede probar. */
    missing: string[];
    handles: Record<string, ModuleEntry>;
    /** null = host sin canal de control (módulos no verificables). */
    hello: ModuleHello | null;
};

export type ModuleRuntime = {
    /** Instala el módulo validado; devuelve su handle. */
    register(def: NativeModuleDef): ModuleHandle;
    module(name: string): ModuleHandle | null;
    /** Handshake contra el canal de control del host: establece la
     *  sesión (el host descarta suscripciones del epoch anterior) y
     *  devuelve el descriptor. null = host sin ctl (módulos no
     *  verificables — la negociación de required falla cerrada). */
    handshake(): Promise<ModuleHello | null>;
    /** Descriptor de sesión tras handshake resuelto; null antes/fallo. */
    sessionInfo(): ModuleHello | null;
    /** Negociación spec §8.3: valida defs, verifica presencia en el
     *  host y entrega handles o sentinels `unavailable`. */
    negotiate(declared?: {
        required?: NativeModuleDef[];
        optional?: NativeModuleDef[];
    }): Promise<ModuleNegotiation>;
    /** Punto de entrada del host: resultado de un callId pendiente. */
    dispatchResult(callId: number, ok: boolean, payload: unknown): void;
    /** Punto de entrada del host: evento de módulo. */
    dispatchEvent(evt: ModuleEvent): void;
    /** Cancela y rechaza todas las invocaciones pendientes, desuscribe
     *  del host (best-effort) y purga listeners. */
    reset(): void;
};

type PendingSlot = {
    resolve(v: unknown): void;
    reject(e: Error): void;
    module: string;
    command: string;
};

export function createModuleRuntime(bridge: CommandBridge): ModuleRuntime {
    const handles: Record<string, ModuleHandle> = {};
    const defs: Record<string, NativeModuleDef> = {};
    const pending: Record<number, PendingSlot> = {};
    const listeners: Record<string, Array<(data: unknown) => void>> = {};
    let nextCallId = 1;
    let hello: ModuleHello | null | undefined;   // undefined = no intentado
    let ctlGate: Promise<unknown> | null = null;

    function invokeRaw(
        module: string, command: string, args?: Record<string, unknown>,
    ): Invocation {
        const callId = nextCallId++;
        const p = new Promise<unknown>((resolve, reject) => {
            pending[callId] = { resolve, reject, module, command };
            try {
                bridge.callCommand(callId, module, command, args ? JSON.stringify(args) : "{}");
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
            slot.reject(moduleError("cancelled", "[native] invocación cancelada"));
        };
        return p;
    }

    function invoke(def: NativeModuleDef, command: string, args?: Record<string, unknown>): Invocation {
        if (!def.commands || !def.commands[command]) {
            const p = Promise.reject(
                moduleError("unknown_command", "[native] " + def.name + "." + command + " no declarado"),
            ) as Invocation;
            p.cancel = () => { };
            return p;
        }
        return invokeRaw(def.name, command, args);
    }

    // Canal de control: fire-and-forget con tracking propio — la reply
    // vuelve como __elur_module_result huérfana (dispatchResult la
    // ignora). Se encola tras ctlGate: una suscripción emitida antes de
    // que el handshake aterrice NO debe perderse — el host descarta
    // subs del epoch anterior al registrar la sesión nueva (§11.2.3).
    function ctl(command: string, args: Record<string, unknown>): void {
        const send = () => {
            try {
                bridge.callCommand(nextCallId++, MODULE_CTL, command, JSON.stringify(args));
            } catch { /* host caído — suscripción best-effort */ }
        };
        // Solo se encola mientras el handshake está EN VUELO: un subscribe
        // anterior a él debe aterrizar tras la apertura de sesión, nunca
        // antes (el host purgaría subs de un epoch que aún no existe).
        // Resuelto (hello !== undefined) el envío es directo.
        if (hello === undefined && ctlGate) ctlGate.then(send, send);
        else send();
    }

    function parseHello(data: unknown): ModuleHello | null {
        const h = data as Partial<ModuleHello> | null;
        if (!h || typeof h.sessionId !== "number" ||
            typeof h.platform !== "string" ||
            !Array.isArray(h.primitives) || !Array.isArray(h.modules)) {
            return null;
        }
        return h as ModuleHello;
    }

    function handshake(): Promise<ModuleHello | null> {
        if (hello !== undefined) return Promise.resolve(hello);
        const p = invokeRaw(MODULE_CTL, "handshake", {})
            .then((data) => {
                hello = parseHello(data);
                return hello;
            }, () => {
                hello = null;   // host sin ctl — módulos no verificables
                return null;
            });
        ctlGate = p;
        return p;
    }

    function negotiate(declared?: {
        required?: NativeModuleDef[];
        optional?: NativeModuleDef[];
    }): Promise<ModuleNegotiation> {
        const required = declared?.required ?? [];
        const optional = declared?.optional ?? [];
        const handles: Record<string, ModuleEntry> = {};
        if (!required.length && !optional.length) {
            return Promise.resolve({ ok: true, missing: [], handles, hello: hello ?? null });
        }
        return handshake().then((h) => {
            const missing: string[] = [];
            const all = required.concat(optional);
            for (const def of all) {
                defineNativeModule(def);   // def inválida = error de autoría
                const platformExcluded = !!(
                    def.platforms && h && h.platform &&
                    def.platforms.indexOf(h.platform) < 0
                );
                const present = !!h && !platformExcluded &&
                    h.modules.indexOf(def.name) >= 0;
                if (present) {
                    handles[def.name] = register(def);
                } else {
                    // required ausente (sin ctl, no registrado o
                    // plataforma excluida del def) → missing: fail-loud.
                    if (required.indexOf(def) >= 0) missing.push(def.name);
                    handles[def.name] = {
                        status: "unavailable",
                        reason: "capability",
                    };
                }
            }
            return { ok: missing.length === 0, missing, handles, hello: h };
        });
    }

    function register(def: NativeModuleDef): ModuleHandle {
        defineNativeModule(def);
        defs[def.name] = def;
        const handle: ModuleHandle = {
            name: def.name,
            invoke: (command, args) => invoke(def, command, args),
            on: (event, cb) => {
                if (!def.events || !def.events[event]) {
                    throw moduleError(
                        "unknown_command",
                        "[native] " + def.name + "." + event + " no declarado en events");
                }
                const key = def.name + ":" + event;
                const list = listeners[key] || (listeners[key] = []);
                // El alta al host solo se emite en la transición 0→1:
                // un segundo listener local no re-suscribe, igual que la
                // baja solo sale cuando se vacía (gate del host §11.2.4).
                if (!list.length) {
                    ctl("subscribe", {
                        module: def.name,
                        event,
                        sessionId: hello ? hello.sessionId : 0,
                    });
                }
                list.push(cb);
                return () => {
                    const l = listeners[key];
                    if (!l) return;
                    const i = l.indexOf(cb);
                    if (i >= 0) l.splice(i, 1);
                    if (!l.length) {
                        delete listeners[key];
                        ctl("unsubscribe", {
                            module: def.name,
                            event,
                            sessionId: hello ? hello.sessionId : 0,
                        });
                    }
                };
            },
        };
        handles[def.name] = handle;
        return handle;
    }

    return {
        register,
        module: (name) => handles[name] || null,
        handshake,
        negotiate,
        sessionInfo: () => hello || null,

        dispatchResult(callId, ok, payload) {
            const slot = pending[callId];
            if (!slot) return; // tardío tras cancel/reset — ignorado
            delete pending[callId];
            if (ok) {
                slot.resolve(payload);
            } else {
                const e = payload as { code?: string; msg?: string };
                slot.reject(moduleError(e?.code || "internal", e?.msg || "[native] fallo host"));
            }
        },

        dispatchEvent(evt) {
            if (!evt || typeof evt.module !== "string") return;
            // Epoch: un evento con sessionId de otra sesión se descarta —
            // el host dejó de suscribirlo al abrir la sesión nueva.
            if (evt.sessionId !== undefined && hello &&
                evt.sessionId !== hello.sessionId) return;
            const def = defs[evt.module];
            const list = listeners[evt.module + ":" + evt.event];
            if (!list) return;
            let data = evt.data;
            if (isSharedMarker(data)) {
                // Marcador en evento no-continuous o sobre región no
                // declarada por el def = inconsistencia host↔spec —
                // fail-loud, nunca data vacía (spec §11.3).
                const cls = def?.events?.[evt.event]?.class;
                if (cls !== "continuous") {
                    throw moduleError(
                        "internal",
                        "[native] marcador CESM en evento no-continuous " +
                        evt.module + "." + evt.event);
                }
                if (def && (!def.sharedMemory ||
                    !Object.prototype.hasOwnProperty.call(def.sharedMemory, data.$cesm))) {
                    throw moduleError(
                        "internal",
                        "[native] marcador CESM de región no declarada: " +
                        evt.module + "." + data.$cesm);
                }
                data = resolveSharedMarker(data);
            }
            for (const cb of list.slice()) cb(data);
        },

        reset() {
            for (const id in pending) {
                const slot = pending[+id];
                delete pending[+id];
                slot.reject(moduleError("session_reset", "[native] runtime reiniciado"));
            }
            // U10: los listeners son closures de la sesión muerta — sin
            // vaciarlos, dispatchEvent post-reset invoca código de la
            // runtime anterior. Desuscripción best-effort: la sesión
            // puede estar muriéndose; la red de seguridad es el
            // descarte por epoch del host (§11.2.3).
            for (const key in listeners) {
                const sep = key.indexOf(":");
                ctl("unsubscribe", {
                    module: key.slice(0, sep),
                    event: key.slice(sep + 1),
                    sessionId: hello ? hello.sessionId : 0,
                });
                delete listeners[key];
            }
        },
    };
}
