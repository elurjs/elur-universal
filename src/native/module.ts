// Primitivas del plugin SDK — §6.2 · NATIVE_ABI_VERSION 7
// (ADR-0043/0051/0076/0079/0092/0093).
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [opcional]
//                — control: handshake / subscribe / unsubscribe /
//                  release-all viajan como commands sobre el módulo
//                  reservado MODULE_CTL ("__elur_module_ctl"); el host
//                  lo atiende internamente (cero glue nuevo por motor —
//                  spec §4.1/§11).
//   host → JS:   dispatchEvent("__elur_module_result",
//                  '{"callId":N,"ok":bool,"data":…|"error":{"code","msg"}}')
//                dispatchEvent("__elur_module_event",
//                  '{"module":"x","event":"y","sessionId":N,"data":…}')
// Los nombres __elur_module_* están reservados por el host embebido.
// Errores: vocabulario canónico ModuleErrorCode (v4.1 §6.2.5 + adiciones).
//
// Host Objects por handles (ADR-0079, spec §7): el objeto nativo no
// viaja — vive host-side identificado por `handleId` opaco. Convención
// de wire sobre el canal Commands existente:
//   creación   → command "<object>/create"        → {handleId, …props}
//   método     → command "<object>/<method>"      args {handleId,…args}
//   liberación → command "release"                args {handleId}
//   cortesía   → MODULE_CTL "release-all"         args {sessionId}
// Los handles pertenecen al epoch que los creó: al abrir sesión nueva
// (handshake) el host libera los anteriores por bookkeeping propio —
// `release-all` desde JS es cortesía, no la garantía (§7.4.3).

import {
    MODULE_CTL,
    NATIVE_ABI_VERSION,
    PERMISSION_REQUEST,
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
import { parseSpecType } from "./specType";
import { createModuleTrace, traceSummarize } from "./trace";
import type { ModuleTrace, ModuleTraceEntry } from "./trace";
import {
    BINARY_CODEC_CAPABILITY,
    decodeBin,
    encodeBin,
    isBinMarker,
} from "./binaryCodec";
import { attachSharedRing } from "./sharedMemory";

export { NATIVE_ABI_VERSION, SHARED_MEMORY_CAPABILITY, MODULE_CTL, PERMISSION_REQUEST };
export {
    attachSharedRegion,
    attachSharedRing,
    disposeSharedRegions,
    resolveSharedMarker,
    sharedMemoryAvailable,
} from "./sharedMemory";
export {
    BINARY_CODEC_CAPABILITY,
    decodeBin,
    encodeBin,
    isBinMarker,
} from "./binaryCodec";
export { setModuleTraceLive, moduleTraceLive } from "./trace";
export type { ModuleTrace, ModuleTraceEntry } from "./trace";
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

/** Valida un mapa campo→type-string contra la gramática cerrada del DSL
 *  (§6.2, ADR-0081). Fall-loud: una type-string malformada es error del
 *  def, no sorpresa del codegen. */
function checkTypeMap(
    name: string, field: string, map: Record<string, string> | undefined,
): void {
    if (!map) return;
    for (const k in map) {
        const t = map[k];
        if (typeof t !== "string") {
            throw new Error(
                "[native] " + name + "." + field + "." + k +
                " debe ser type-string del DSL (§6.2)");
        }
        try {
            parseSpecType(t);
        } catch (e) {
            throw new Error(
                "[native] " + name + "." + field + "." + k + ": " +
                (e as Error).message);
        }
    }
}

function checkCommandSpecs(
    name: string, field: string, cmds: Record<string, CommandSpec> | undefined,
): void {
    if (!cmds) return;
    for (const cmd in cmds) {
        // "/" es separador del wire de handles (§7.4.4):
        // "<objeto>/<método>" — un nombre con "/" rompe el dispatch.
        if (cmd.indexOf("/") >= 0) {
            throw new Error(
                "[native] " + name + "." + field + "." + cmd +
                ": '/' reservado al wire de handles (ADR-0079)");
        }
        const spec = cmds[cmd];
        if (!spec || typeof spec.input !== "object" || typeof spec.output !== "object") {
            throw new Error(
                "[native] " + name + "." + cmd + " sin spec input/output");
        }
        checkTypeMap(name, field + "." + cmd + ".input", spec.input);
        checkTypeMap(name, field + "." + cmd + ".output", spec.output);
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

/** Vocabulario cerrado de campos de una región CESM declarada
 *  (ADR-0092): cada campo es una type-string del DSL que fija el
 *  dominio admisible — un literal único pinna el valor. */
const SHARED_REGION_FIELDS: Record<string, boolean> = {
    mode: true, access: true, byteLength: true, workletSafe: true,
};
const REGION_MODES: Record<string, boolean> = { plain: true, ring: true };
const REGION_ACCESS: Record<string, boolean> = {
    read: true, write: true, readWrite: true,
};

function checkSharedRegionDecl(
    name: string, region: string, d: Record<string, string> | undefined,
): void {
    const at = "[native] " + name + ".sharedMemory." + region;
    if (!d || typeof d !== "object") {
        throw new Error(at + " debe ser mapa campo→type-string (ADR-0092)");
    }
    for (const f in d) {
        if (!SHARED_REGION_FIELDS[f]) {
            throw new Error(at + "." + f + ": campo fuera del vocabulario");
        }
    }
    if (typeof d.byteLength !== "string") {
        throw new Error(at + " sin byteLength (type-string \"number\")");
    }
    checkTypeMap(name, "sharedMemory." + region, d);
    const bl = parseSpecType(d.byteLength);
    if (bl.kind !== "primitive" || bl.name !== "number" ||
        bl.optional || bl.nullable) {
        throw new Error(at + ".byteLength debe ser \"number\"");
    }
    if (d.mode !== undefined) {
        const m = parseSpecType(d.mode);
        if (m.kind !== "literal") {
            throw new Error(at + ".mode debe ser unión literal ('plain'|'ring')");
        }
        for (const v of m.values) {
            if (!REGION_MODES[v]) {
                throw new Error(at + ".mode '" + v + "' fuera del vocabulario");
            }
        }
    }
    if (d.access !== undefined) {
        const a = parseSpecType(d.access);
        if (a.kind !== "literal") {
            throw new Error(at + ".access debe ser unión literal (read|write|readWrite)");
        }
        for (const v of a.values) {
            if (!REGION_ACCESS[v]) {
                throw new Error(at + ".access '" + v + "' fuera del vocabulario");
            }
        }
    }
    if (d.workletSafe !== undefined) {
        const w = parseSpecType(d.workletSafe);
        if (w.kind !== "primitive" || w.name !== "boolean") {
            throw new Error(at + ".workletSafe debe ser \"boolean\"");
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
    if (def.fallback !== undefined) {
        const fb = def.fallback;
        if (!fb || typeof fb !== "object" ||
            typeof fb.web !== "string" || !fb.web) {
            throw new Error(
                "[native] " + def.name + ".fallback.web debe ser " +
                "ruta de entrada no vacía (ADR-0082)");
        }
        if (def.platforms && def.platforms.indexOf("web") < 0) {
            throw new Error(
                "[native] " + def.name + " declara fallback.web sin " +
                "'web' en platforms — la variante sería inalcanzable");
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
            checkSharedRegionDecl(def.name, region, def.sharedMemory[region]);
        }
    }
    if (def.binaryCodec !== undefined) {
        // ADR-0106 — capability + región ring declarada, o el codec no
        // tiene transporte (fail-loud en authoring, no en runtime).
        const bc = def.binaryCodec;
        if (!bc || typeof bc !== "object" || typeof bc.region !== "string" ||
            !bc.region) {
            throw new Error("[native] " + def.name + ".binaryCodec.region requerido");
        }
        if (def.capabilities.indexOf(BINARY_CODEC_CAPABILITY) < 0) {
            throw new Error(
                "[native] " + def.name + " declara binaryCodec sin la capability " +
                BINARY_CODEC_CAPABILITY);
        }
        if (bc.byteLength !== undefined &&
            (typeof bc.byteLength !== "number" || bc.byteLength <= 0)) {
            throw new Error("[native] " + def.name + ".binaryCodec.byteLength debe ser > 0");
        }
        const decl = def.sharedMemory && def.sharedMemory[bc.region];
        if (!decl || typeof decl.mode !== "string" ||
            decl.mode.indexOf("'ring'") < 0) {
            throw new Error(
                "[native] " + def.name + ".binaryCodec.region '" + bc.region +
                "' debe ser una entrada sharedMemory con mode 'ring'");
        }
    }
    if (def.types) {
        for (const t in def.types) {
            if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(t)) {
                throw new Error(
                    "[native] " + def.name + ".types: nombre inválido '" + t + "'");
            }
            checkTypeMap(def.name, "types." + t, def.types[t]);
        }
    }
    checkCommandSpecs(def.name, "commands", def.commands);
    checkEventMap(def.name, "events", def.events);
    if (def.hostObjects) {
        for (const h in def.hostObjects) {
            if (h.indexOf("/") >= 0) {
                throw new Error(
                    "[native] " + def.name + ".hostObjects." + h +
                    ": '/' reservado al wire de handles (ADR-0079)");
            }
            const ho = def.hostObjects[h];
            checkCommandSpecs(def.name, "hostObjects." + h, ho && ho.methods);
            checkEventMap(def.name, "hostObjects." + h, ho && ho.events);
            checkTypeMap(def.name, "hostObjects." + h + ".props", ho && ho.props);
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
            checkTypeMap(def.name, "platformViews." + v + ".props", pv && pv.props);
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
 *  y módulos registrados en el host. `moduleAbi` es el ABI de módulos
 *  que el host declara implementar (ModuleRegistry.MODULE_ABI_VERSION)
 *  — ausente o distinto de NATIVE_ABI_VERSION = host de otro ABI →
 *  negotiate lo trata como incompatible (sentinel `abi_mismatch`),
 *  nunca drift silencioso (ADR-0098). */
export type ModuleHello = {
    sessionId: number;
    platform: string;
    primitives: string[];
    modules: string[];
    moduleAbi?: number;
};

export type Invocation = Promise<unknown> & { cancel(): void };

/** Handle JS de un host object (ADR-0079 §7): el objeto nativo vive en
 *  el host; este handle solo porta su `handleId` opaco. `release()` es
 *  el dispose normativo (§7.4.2) — la liberación por GC no es portable.
 *  Un handle liberado o de epoch muerto rechaza con `unavailable` +
 *  reason `handle_invalid`. */
export type HostObjectHandle = {
    /** ID opaco asignado por el host ("h-N") — primer campo del args en
     *  cada método. */
    readonly id: string;
    /** Módulo dueño del objeto. */
    readonly module: string;
    /** Nombre del hostObject en el def (`hostObjects.<object>`). */
    readonly object: string;
    /** Estado inicial devuelto por `<object>/create` (sin `handleId`). */
    readonly props: Record<string, unknown>;
    /** Invoca `<object>/<method>` con {handleId,…args}. */
    invoke(method: string, args?: Record<string, unknown>): Invocation;
    /** Libera el objeto host-side. Idempotente — §7.4.2. */
    release(): Invocation;
    /** Suscripción a un evento declarado del objeto, filtrada por
     *  handleId (los eventos del objeto viajan por el canal de eventos
     *  del módulo con `handleId` en `data`). */
    on(event: string, cb: (data: unknown) => void): () => void;
};

export type ModuleHandle = {
    name: string;
    /** El def validado — la app lo consulta para primitivas declaradas
     *  (p.ej. platformView() valida props/eventos contra él — §13). */
    readonly def: NativeModuleDef;
    invoke(command: string, args?: Record<string, unknown>): Invocation;
    on(event: string, cb: (data: unknown) => void): () => void;
    /** Crea un host object declarado en `def.hostObjects[object]` —
     *  command `<object>/create`; la reply {handleId,…} se envuelve en
     *  HostObjectHandle. */
    createObject(object: string, args?: Record<string, unknown>): Promise<HostObjectHandle>;
    /** Comando estándar `permission.request {id}` (spec §10.2, ABI v5):
     *  dispara el flujo de permiso de la plataforma para un `id`
     *  declarado en `def.permissions` → `granted`. Módulo sin
     *  `permissions` o id no declarado → `unknown_command`. */
    requestPermission(id: string): Promise<boolean>;
};

/** Entrada negociada: handle vivo o sentinel explícito — nunca null
 *  implícito (spec §8.3.3). El sentinel porta `name` para que APIs
 *  como platformView() puedan emitir el nodo placeholder igual. */
export type ModuleEntry =
    | ModuleHandle
    | { status: "unavailable"; reason: string; name: string };

export type ModuleNegotiation = {
    ok: boolean;
    /** Nombres required que el host no puede probar. */
    missing: string[];
    handles: Record<string, ModuleEntry>;
    /** null = host sin canal de control (módulos no verificables). */
    hello: ModuleHello | null;
};

type AmbientSlot = { token: object; entry: ModuleEntry };

/** Registro ambient nombre→ModuleEntry (ADR-0099, estilo
 *  NativeModules de RN): vive en globalThis — los bundles generados
 *  inlinan este módulo, así que el mapa debe ser único por contexto
 *  JS, no por copia. `negotiate` lo puebla con el resultado de la
 *  sesión; `reset` retira solo las entradas de SU runtime (token) —
 *  un reset no invalida handles de otro mount vivo. */
function ambientRegistry(): Record<string, AmbientSlot> {
    const g = globalThis as {
        __elur_module_handles?: Record<string, AmbientSlot>;
    };
    return g.__elur_module_handles || (g.__elur_module_handles = {});
}

/** Resolución ambient del módulo (ADR-0099): la facade del paquete
 *  invoca `resolveModule("location")` y recibe el handle negociado
 *  por el mount vigente — la app no pesca `mount.modules[name]` a
 *  mano. `override` explícito gana siempre (tests, multi-mount).
 *  Nunca negociado (o sesión reseteada) → sentinel
 *  `{status:"unavailable", reason:"capability"}` — fail-loud, nunca
 *  null implícito ni handle rancio de otro epoch. */
export function resolveModule(
    name: string, override?: ModuleEntry | null,
): ModuleEntry {
    if (override) return override;
    const slot = ambientRegistry()[name];
    return slot
        ? slot.entry
        : { status: "unavailable", reason: "capability", name };
}

type ModuleWaiter = (entry: ModuleEntry) => void;

function moduleWaiters(): Record<string, ModuleWaiter[]> {
    const g = globalThis as { __elur_module_waiters?: Record<string, ModuleWaiter[]> };
    return g.__elur_module_waiters || (g.__elur_module_waiters = {});
}

/** ADR-0134 — handle del módulo en cuanto el mount vigente lo negocie
 *  (o su sentinel `unavailable`). Para servicios que arrancan solos
 *  (persistencia, ubicación) sin que la app coordine el orden: en SPA,
 *  hidratación y host embebido resuelve tras la negociación; en SSR
 *  (no hay negociación) no resuelve nunca — el servicio queda inerte. */
export function whenModule(name: string): Promise<ModuleEntry> {
    const slot = ambientRegistry()[name];
    if (slot) return Promise.resolve(slot.entry);
    return new Promise((resolve) => {
        const w = moduleWaiters();
        (w[name] || (w[name] = [])).push(resolve);
    });
}

/** Cola de defs auto-declarados por import (ADR-0100): el paquete
 *  ejecuta `declareModule(def)` a nivel de módulo — el import ES la
 *  declaración (equivalente al autolinking de RN). El mount la consume
 *  y negocia todo lo pendiente como `optional`; `services.modules.
 *  required` sigue existiendo como override explícito para
 *  abort-at-mount. globalThis por la misma razón que el ambient. */
function pendingModuleDefs(): NativeModuleDef[] {
    const g = globalThis as { __elur_module_defs?: NativeModuleDef[] };
    return g.__elur_module_defs || (g.__elur_module_defs = []);
}

/** Auto-declara un def para la próxima negociación de mount.
 *  Idempotente por `def.name`. Solo defs declarados antes del mount se
 *  negocian — un import post-mount queda sentinel hasta el próximo
 *  mount (fail-loud, no se negocia a media sesión). */
export function declareModule(def: NativeModuleDef): void {
    const p = pendingModuleDefs();
    for (const d of p) if (d.name === def.name) return;
    p.push(def);
}

/** Fusión de declaraciones para el mount (ADR-0100): `services.modules`
 *  explícito + defs auto-declarados por import. Un nombre ya declarado
 *  (required u optional) no se repite; el resto de pendientes entra
 *  como optional. null si no hay nada que negociar. */
export function mergeDeclaredModules(declared?: {
    required?: NativeModuleDef[];
    optional?: NativeModuleDef[];
}): { required?: NativeModuleDef[]; optional?: NativeModuleDef[] } | null {
    const pending = pendingModuleDefs();
    const required = declared?.required ?? [];
    const optional = (declared?.optional ?? []).slice();
    const seen: Record<string, boolean> = {};
    for (const d of required) seen[d.name] = true;
    for (const d of optional) seen[d.name] = true;
    for (const d of pending) {
        if (!seen[d.name]) { seen[d.name] = true; optional.push(d); }
    }
    if (!required.length && !optional.length) return null;
    return { required, optional };
}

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
    /** Traza del canal (ADR-0106): ring acotado call/result/event con
     *  latencias — siempre graba; live-mirror opt-in. */
    trace(): ModuleTrace;
    /** Cancela y rechaza todas las invocaciones pendientes, desuscribe
     *  del host (best-effort) y purga listeners. */
    reset(): void;
};

type PendingSlot = {
    resolve(v: unknown): void;
    reject(e: Error): void;
    module: string;
    command: string;
    /** ts del call — la traza computa la latencia en dispatchResult. */
    t0: number;
};

export function createModuleRuntime(bridge: CommandBridge): ModuleRuntime {
    const handles: Record<string, ModuleHandle> = {};
    const defs: Record<string, NativeModuleDef> = {};
    const pending: Record<number, PendingSlot> = {};
    const listeners: Record<string, Array<(data: unknown) => void>> = {};
    /** Handles vivos por módulo — `reset()` los invalida y pide la
     *  cortesía `release-all`; la garantía real de liberación es el
     *  purge por epoch del host (§7.4.3). */
    const liveObjects: HostObjectHandle[] = [];
    let nextCallId = 1;
    let hello: ModuleHello | null | undefined;   // undefined = no intentado
    // Identidad del runtime para el registro ambient (ADR-0099):
    // negotiate publica con él; reset retira solo sus entradas.
    const sessionToken = {};
    let ctlGate: Promise<unknown> | null = null;
    const modTrace = createModuleTrace();

    function invokeRaw(
        module: string, command: string, args?: Record<string, unknown>,
    ): Invocation {
        const callId = nextCallId++;
        const p = new Promise<unknown>((resolve, reject) => {
            pending[callId] = { resolve, reject, module, command, t0: Date.now() };
            modTrace.record({
                ts: Date.now(), dir: "call", callId, module, name: command,
                args: args === undefined ? undefined : traceSummarize(args),
            });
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
        // `permission.request` es comando estándar (§10.2): existe en
        // todo módulo con `permissions` aunque no figure en `commands`.
        if (command === PERMISSION_REQUEST) {
            return permissionInvoke(def, args && args.id);
        }
        if (!def.commands || !def.commands[command]) {
            const p = Promise.reject(
                moduleError("unknown_command", "[native] " + def.name + "." + command + " no declarado"),
            ) as Invocation;
            p.cancel = () => { };
            return p;
        }
        // ADR-0106 — transporte binario opt-in: negociado (host anuncia
        // "binaryCodec" en el hello) + def declara la capability y su
        // región ring. Si cualquier pieza falta o no cabe → JSON.
        if (def.binaryCodec && hello &&
            hello.primitives.indexOf("binaryCodec") >= 0) {
            return codecInvoke(def, command, args);
        }
        return invokeRaw(def.name, command, args);
    }

    /** Regiones codec del def creadas host-side (una por sesión): la
     *  JS→host es `<region>` y la host→JS es `<region>/out`. */
    const codecReady: Record<string, Promise<boolean>> = {};

    function ensureCodecRegions(def: NativeModuleDef): Promise<boolean> {
        const bc = def.binaryCodec!;
        const key = def.name + "/" + bc.region;
        let p = codecReady[key];
        if (!p) {
            const size = bc.byteLength ?? 65536;
            const create = (name: string) =>
                invokeRaw(MODULE_CTL, "cesm.create", {
                    name, byteLength: size, mode: "ring",
                }).then(() => true).catch(() => false);
            p = create(bc.region)
                .then((ok) => ok ? create(bc.region + "/out") : false)
                .catch(() => false);
            codecReady[key] = p;
        }
        return p;
    }

    function codecInvoke(
        def: NativeModuleDef, command: string, args?: Record<string, unknown>,
    ): Invocation {
        let inner: Invocation | null = null;
        let cancelled = false;
        let cancelEarly: (() => void) | null = null;
        // La cancelación no espera al setup de regiones: `early` rechaza
        // de inmediato; la cadena continúa pero `cancelled` corta antes
        // de emitir el invokeRaw — el comando nunca llega al wire.
        const early = new Promise<never>((_, rej) => {
            cancelEarly = () =>
                rej(moduleError("cancelled", "[native] invocación cancelada"));
        });
        const chain = ensureCodecRegions(def).then((ok) => {
            if (cancelled) {
                throw moduleError("cancelled", "[native] invocación cancelada");
            }
            if (ok) {
                const region = def.binaryCodec!.region;
                let ring: ReturnType<typeof attachSharedRing> = null;
                try { ring = attachSharedRing(region); } catch { ring = null; }
                const bytes = ring && encodeBin(args ?? {});
                if (ring && bytes && bytes.length <= ring.ringCapacity() &&
                    ring.ringWrite(bytes) === bytes.length) {
                    inner = invokeRaw(def.name, command, {
                        $bin: region, len: bytes.length,
                    });
                    return inner;
                }
            }
            inner = invokeRaw(def.name, command, args);
            return inner;
        });
        const p = Promise.race([early, chain]) as Invocation;
        p.cancel = () => {
            cancelled = true;
            if (inner) inner.cancel();
            else cancelEarly!();
        };
        return p;
    }

    /** `permission.request {id}` — el id debe estar declarado en
     *  `def.permissions`; id ausente/ajeno → `unknown_command` sin
     *  tocar el bridge (fail-loud como un comando no declarado). */
    function permissionInvoke(def: NativeModuleDef, id: unknown): Invocation {
        const perms = def.permissions;
        let declared = false;
        if (perms && typeof id === "string") {
            for (const p of perms) {
                if (p && p.id === id) { declared = true; break; }
            }
        }
        if (!declared) {
            const p = Promise.reject(moduleError(
                "unknown_command",
                "[native] " + def.name + "." + PERMISSION_REQUEST +
                ": id '" + String(id) + "' no declarado en permissions",
            )) as Invocation;
            p.cancel = () => { };
            return p;
        }
        return invokeRaw(def.name, PERMISSION_REQUEST, { id });
    }

    // ── Host objects por handle (ADR-0079 §7) ────────────────────────
    // La liberación local marca el handle antes de hablar con el host:
    // un invoke tras release() no debe ni viajar por el bridge.

    function deadObject(def: NativeModuleDef, object: string, method: string): Invocation {
        const p = Promise.reject(moduleError(
            "unavailable",
            "[native] " + def.name + "." + object + "." + method +
            " sobre handle liberado/expirado",
        )) as Invocation;
        p.cancel = () => { };
        return p;
    }

    function createObject(
        def: NativeModuleDef, object: string, args?: Record<string, unknown>,
    ): Promise<HostObjectHandle> {
        const decl = def.hostObjects && def.hostObjects[object];
        if (!decl) {
            return Promise.reject(moduleError(
                "unknown_command",
                "[native] " + def.name + "." + object + " no declarado en hostObjects"));
        }
        return invokeRaw(def.name, object + "/create", args).then((data) => {
            const r = data as { handleId?: unknown } | null;
            if (!r || typeof r.handleId !== "string" || !r.handleId) {
                throw moduleError(
                    "internal",
                    "[native] " + def.name + "." + object + "/create sin handleId — host fuera de spec");
            }
            const handleId = r.handleId;
            const props: Record<string, unknown> = {};
            for (const k in r) {
                if (k !== "handleId") props[k] = (r as Record<string, unknown>)[k];
            }
            const h: HostObjectHandle = {
                id: handleId,
                module: def.name,
                object,
                props,
                invoke(method, mArgs) {
                    // Vivo = seguir en liveObjects: reset() vacía la
                    // lista y mata todos los handles de golpe.
                    if (liveObjects.indexOf(h) < 0) {
                        return deadObject(def, object, method);
                    }
                    if (!decl.methods || !decl.methods[method]) {
                        return deadCommand(def, object, method);
                    }
                    const a: Record<string, unknown> = { handleId };
                    if (mArgs) for (const k in mArgs) a[k] = mArgs[k];
                    return invokeRaw(def.name, object + "/" + method, a);
                },
                release() {
                    const i = liveObjects.indexOf(h);
                    if (i < 0) {
                        // Idempotente (§7.4.2): liberar dos veces, o
                        // tras un release-all de sesión, no es error.
                        const p = Promise.resolve() as Invocation;
                        p.cancel = () => { };
                        return p;
                    }
                    liveObjects.splice(i, 1);
                    return invokeRaw(def.name, "release", { handleId });
                },
                on(event, cb) {
                    if (!decl.events || !decl.events[event]) {
                        throw moduleError(
                            "unknown_command",
                            "[native] " + def.name + "." + object + "." + event +
                            " no declarado en hostObjects.events");
                    }
                    return subscribeEvent(def.name, event, (data) => {
                        const d = data as { handleId?: unknown };
                        // Eventos del objeto llevan handleId en data; los
                        // marcadores CESM llegan resueltos — su región ya
                        // acota el dueño (§7.4.1, §16).
                        if (d && d.handleId !== undefined && d.handleId !== handleId) return;
                        cb(data);
                    });
                },
            };
            liveObjects.push(h);
            return h;
        });
    }

    function deadCommand(def: NativeModuleDef, object: string, method: string): Invocation {
        const p = Promise.reject(moduleError(
            "unknown_command",
            "[native] " + def.name + "." + object + "." + method + " no declarado",
        )) as Invocation;
        p.cancel = () => { };
        return p;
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
            // ABI del host declarado en el hello (ADR-0098): un host sin
            // moduleAbi (pre-v5) o con versión distinta no puede probar
            // la semántica del contrato — todo def cae a sentinel
            // `abi_mismatch`, igual de fail-loud que un required ausente.
            const abiMismatch = !!h && h.moduleAbi !== NATIVE_ABI_VERSION;
            for (const def of all) {
                defineNativeModule(def);   // def inválida = error de autoría
                const platformExcluded = !!(
                    def.platforms && h && h.platform &&
                    def.platforms.indexOf(h.platform) < 0
                );
                const present = !!h && !abiMismatch && !platformExcluded &&
                    h.modules.indexOf(def.name) >= 0;
                if (present) {
                    handles[def.name] = register(def);
                } else {
                    // required ausente (sin ctl, ABI ajeno, no registrado
                    // o plataforma excluida del def) → missing: fail-loud.
                    if (required.indexOf(def) >= 0) missing.push(def.name);
                    handles[def.name] = {
                        status: "unavailable",
                        reason: abiMismatch
                            ? "abi_mismatch"
                            : "capability",
                        name: def.name,
                    };
                }
            }
            // ADR-0099: publica el resultado al registro ambient —
            // handles vivos Y sentinels (la facade ve la misma
            // disponibilidad que mount.modules).
            const reg = ambientRegistry();
            const waiters = moduleWaiters();
            for (const k in handles) {
                reg[k] = { token: sessionToken, entry: handles[k] };
                const w = waiters[k];
                if (w) {
                    delete waiters[k];
                    for (const fn of w) fn(handles[k]);
                }
            }
            return { ok: missing.length === 0, missing, handles, hello: h };
        });
    }

    // Suscripción de evento (módulo u objeto — el canal es siempre
    // "modulo:evento"; los objetos filtran por handleId en su wrapper).
    function subscribeEvent(
        module: string, event: string, cb: (data: unknown) => void,
    ): () => void {
        const key = module + ":" + event;
        const list = listeners[key] || (listeners[key] = []);
        // El alta al host solo se emite en la transición 0→1:
        // un segundo listener local no re-suscribe, igual que la
        // baja solo sale cuando se vacía (gate del host §11.2.4).
        if (!list.length) {
            ctl("subscribe", {
                module,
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
                    module,
                    event,
                    sessionId: hello ? hello.sessionId : 0,
                });
            }
        };
    }

    function register(def: NativeModuleDef): ModuleHandle {
        defineNativeModule(def);
        defs[def.name] = def;
        const handle: ModuleHandle = {
            name: def.name,
            def,
            invoke: (command, args) => invoke(def, command, args),
            createObject: (object, args) => createObject(def, object, args),
            requestPermission: (id) =>
                permissionInvoke(def, id).then((d) => {
                    const r = d as { granted?: unknown } | null;
                    return !!(r && r.granted === true);
                }),
            on: (event, cb) => {
                if (!def.events || !def.events[event]) {
                    throw moduleError(
                        "unknown_command",
                        "[native] " + def.name + "." + event + " no declarado en events");
                }
                return subscribeEvent(def.name, event, cb);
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
        trace: () => modTrace,

        dispatchResult(callId, ok, payload) {
            const slot = pending[callId];
            if (!slot) return; // tardío tras cancel/reset — ignorado
            delete pending[callId];
            modTrace.record({
                ts: Date.now(), dir: ok ? "result" : "error", callId,
                module: slot.module, name: slot.command,
                ms: Date.now() - slot.t0,
                data: ok ? traceSummarize(payload) : undefined,
                code: ok ? undefined : (payload as { code?: string })?.code,
            });
            if (ok) {
                // ADR-0106 — reply binaria: {$bin:region,len} → leer el
                // ring y decodificar. Región ilegible = fail-loud.
                if (isBinMarker(payload)) {
                    try {
                        const ring = attachSharedRing(payload.$bin);
                        if (!ring) throw new Error("host sin CESM");
                        slot.resolve(decodeBin(ring.ringRead(payload.len)));
                    } catch (e) {
                        slot.reject(moduleError("internal",
                            "[bincodec] result ilegible: " +
                            (e instanceof Error ? e.message : String(e))));
                    }
                    return;
                }
                slot.resolve(payload);
            } else {
                const e = payload as { code?: string; msg?: string };
                slot.reject(moduleError(e?.code || "internal", e?.msg || "[native] fallo host"));
            }
        },

        dispatchEvent(evt) {
            if (!evt || typeof evt.module !== "string") return;
            modTrace.record({
                ts: Date.now(), dir: "event", module: evt.module,
                name: String(evt.event), data: traceSummarize(evt.data),
            });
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
            // Handles (§7.4.3): invalidación local inmediata + cortesía
            // release-all — la garantía real es el purge por epoch que
            // el host hace en handshake/onSessionEnd.
            liveObjects.length = 0;
            ctl("release-all", { sessionId: hello ? hello.sessionId : 0 });
            // Las regiones codec mueren con la sesión CESM — el cache de
            // "ya creadas" no puede cruzar el reset.
            for (const k in codecReady) delete codecReady[k];
            // ADR-0099: el epoch murió — retira del ambient solo las
            // entradas que este runtime publicó; otro mount vivo no
            // se ve afectado.
            const reg = ambientRegistry();
            for (const k in reg) {
                if (reg[k].token === sessionToken) delete reg[k];
            }
        },
    };
}
