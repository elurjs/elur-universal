// Backend nativo compartido — lado JS del aplicador (Capa 4) para todo
// host embebido (Android hoy; iOS/desktop nativo mañana — ADR-0101).
// DOM-free: recibe DisplayOps del reconciler y los empuja al host object
// `ElurBridge` que el runtime nativo (QuickJS-ng/Hermes) registra en
// globalThis. La mitad host (aplicación a Views/Widgets) vive en
// targets/<p> — p.ej. ElurRenderer.kt en Android. El archivo no lleva
// nada Android-específico: la divergencia por plataforma entra por los
// métodos opcionales del bridge (supportsNativeList?/supportsSkia?/…)
// o por archivo `X.<plat>.ts` si el contrato no alcanza.
//
// Contrato con el lado nativo (elurBridge.cpp):
//   JS → nativo:  ElurBridge.flush(json)        — Display List JSON por frame
//                 ElurBridge.flushBinary(bytes) — Display List binario (ABI v3)
//                 ElurBridge.flushOps(f, ops)   — P1-ENC: encode nativo + apply
//                 ElurBridge.requestFrame()     — frame source (Choreographer)
//                 ElurBridge.setTimer(id, ms) / clearTimer(id) — ADR-0134
//                 ElurBridge.openUrl(url)       — href externo (ADR-0133)
//                 ElurBridge.colorScheme()      — esquema del SO (ADR-0132)
//   nativo → JS:  __elurCallHandler(name)          — evento discreto
//                 __elurCallHandlerWithString(n,v) — evento con payload (input)
//                 __elurFlush()                    — pide flush pendiente
//                 __elur_commit_ack (payload=frame) — ack de commit aplicado
//                 __elur_frame                     — callback de frame
//                 __elur_timer (payload=id)        — disparo de timer
//                 __elur_scheme (payload=light|dark) — cambio de uiMode
//   CONTRATO R3.4: el bundle embebido solo puede consultar estos nombres —
//   el resto del host object no es API. Fuera de ElurBridge: Promise,
//   Date.now, JSON, parseInt, console.* (warn/error). setTimeout/
//   setInterval los instala este backend sobre setTimer (ADR-0134).
//   Nada de DOM/URL/fetch.
//                 → tick del WorkletRunner (ADR-0025 MainThreadRunner).
//
// R2.3/R2.4/R2.5 — outbound lane:
//   · commitId = `frame` (monotónico por host); el nativo confirma la
//     aplicación con __elur_commit_ack — pendingAcks mide el lag.
//   · surfaceEpoch vive en el host: los apply posteados tras destroy se
//     descartan allí (ElurRenderer.destroyed) — no viaja por el wire.
//   · Continuo = update-text/style/props por (op,id): latest-wins con
//     merge in-place dentro del batch del frame — nunca se descartan
//     estructurales ni discretos (la semántica no se puede dropear;
//     el desborde se cuenta en metrics.droppedContinuous).

import type { DisplayOp } from "../../transport/format";
import { DL_ABI_VERSION, encodeDisplayList } from "../../transport/format";
import { IR_VERSION } from "../../ir/schema";
import { NAV_STATE_VERSION } from "../../router/types";
import { parseEnvelope } from "../../events";
import { createMainThreadRunner, setWorkletRunner } from "../../animations/runner";
import { createUiThreadRunner, type UiWorkletBridge } from "../../animations/uiRunner";
import { createModuleRuntime, moduleError } from "../../native/module";
import type { ModuleRuntime } from "../../native/module";
import { setSystemColorScheme } from "../../style/theme";
import { setAppState } from "../../router/lifecycle";
import { Platform } from "../../platform";
import {
    disposeSharedRegions,
    resolveSharedMarker,
} from "../../native/sharedMemory";
import {
    ElurAbortController,
    ElurAbortSignal,
    ElurCustomEvent,
    ElurEvent,
    ElurEventTarget,
    ElurTextDecoder,
    ElurTextEncoder,
    ElurURL,
    ElurURLSearchParams,
    elurGetRandomValues,
    elurRandomUUID,
    elurStructuredClone,
    installWinterTCGlobals,
} from "../../runtime/wintertc-globals";

import {
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    universalFetch,
    setHttpBaseUrl,
    getHttpBaseUrl,
    setHttpAdapter,
    setHostHttpEntry,
    clearHostHttpEntry,
    httpModuleDef,
    resolveHttpUrl,
    installFetchGlobals,
} from "../../native/http";
import {
    clearNodeMeasureResolver,
    setNodeMeasureResolver,
    uiModuleDef,
    type NodeMeasureResolver,
} from "../../runtime/environment";

export {
    ElurAbortController,
    ElurAbortSignal,
    ElurCustomEvent,
    ElurEvent,
    ElurEventTarget,
    ElurTextDecoder,
    ElurTextEncoder,
    ElurURL,
    ElurURLSearchParams,
    elurGetRandomValues,
    elurRandomUUID,
    elurStructuredClone,
    installWinterTCGlobals,
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    universalFetch,
    setHttpBaseUrl,
    getHttpBaseUrl,
    setHttpAdapter,
    resolveHttpUrl,
    installFetchGlobals,
};

installWinterTCGlobals();
installFetchGlobals();

// Tipo del host object nativo (lo provee el .cpp — no es código nuestro)
interface NativeBridge {
    flush(json: string): void;
    flushBinary?(bytes: ArrayBuffer): void;
    /** P1-ENC: encode en C++ + apply directo — evita el ArrayBuffer JS. */
    flushOps?(frame: number, ops: DisplayOp[]): void;
    /** ADR-0025: postea un frame callback nativo → __elur_frame. */
    requestFrame?(): void;
    /** ADR-0134: arma (o re-arma) el timer `id` → `__elur_timer` tras `ms`. */
    setTimer?(id: number, ms: number): void;
    clearTimer?(id: number): void;
    /** ADR-0133: abre una URL externa con la app del sistema. */
    openUrl?(url: string): void;
    /** ADR-0132: esquema del SO "light"|"dark" (Configuration.uiMode). */
    colorScheme?(): string;
    /** Docs §3.16: ms fijados por `-e now` (paridad geométrica) o ≤0. */
    debugNow?(): number;
    /**
     * ADR-0054: el host declara la cap "native-list" — entiende las ops
     * set-list-template / set-list-items / list-splice / list-update /
     * list-move y posee ventana+recycle+bind a nivel item. Sin el método
     * el reconciler usa el path JS (ventana + pool estructural).
     */
    supportsNativeList?(): boolean;
    /**
     * ADR-0123: el host declara la cap "skia" — `canvas` con
     * renderPolicy:"custom" pinta vía libelur-skia.so (raster CPU).
     * Sin el método, degrada a Platform Views con warn.
     */
    supportsSkia?(): boolean;
    /**
     * ADR-0194: cap "skia-tree" — el host puede pintar el árbol de
     * render completo vía `native/skia-tree` (surface "custom").
     * Sin el método, esa superficie degrada a Platform Views con warn.
     */
    supportsSkiaTree?(): boolean;
    /**
     * ADR-0194 — backend del carril Skia-árbol que el host usaría
     * ("raster" | "gl" | "vulkan"); "" = sin lib. Descriptor
     * declarativo, no gate — la selección de superficie es del host.
     */
    skiaBackend?(): string;
    /**
     * ADR-0043/0051/0076: invoca un comando de módulo nativo. El host
     * responde por `__elur_module_result` con
     * `{callId,ok,data|error}` — asíncrono, nunca bloquea el hilo JS.
     * module="__elur_module_ctl" es el canal de control reservado
     * (handshake/subscribe/unsubscribe) — el registry del host lo
     * atiende internamente.
     */
    callCommand?(callId: number, module: string, command: string, argsJson: string): void;
    /** Petición de cancelación cooperativa (el host puede ignorarla). */
    cancelCommand?(callId: number): void;
    /**
     * ADR-0191: canal de errores de producción JS→host. `kind` del
     * vocabulario cerrado ("session-overflow" | "session-close" |
     * "unhandled-rejection" | "js-stall" | "prev-exit" | "engine-init");
     * `json` lleva solo contadores/ids — nunca payloads de app (sin PII
     * por diseño). Opcional: sin el método la sesión corre igual, los
     * eventos solo quedan en [metrics-js].
     */
    reportError?(kind: string, json: string): void;
    /**
     * ADR-0087/R6.2 — cap "ui-worklet": segundo contexto QuickJS-ng en
     * el hilo de UI. Su presencia instala el UIThreadRunner; ausente
     * (host legacy) el MainThreadRunner queda como fallback declarado.
     * El contexto UI es QuickJS siempre — Hermes lo declara también
     * vía elurBridgeHermes (el spec viaja con `__src`, ADR-0088).
     * Resultados por el handler reservado "__elur_uiwk".
     */
    uiWorkletStart?(specJson: string): void;
    uiWorkletCancel?(id: string): void;
    /** Sync main→UI de un signal capturado por un worklet vivo. */
    uiWorkletSyncSignal?(name: string, v: number): void;
    /** Teardown de sesión del contexto UI (cancela todo lo vivo). */
    uiWorkletReset?(): void;
    /**
     * ADR-0188 — cap "worklet-quota": el host acota la CPU del runtime
     * por llamada a fn de worklet (interrupt handler en QuickJS). El
     * runner arma antes de invocar y desarma en finally; un bucle del
     * firmante corta por InternalError y el worklet se cancela. Ausente,
     * el runner corre sin cuota (web/hosts legacy — declarado, no
     * silencio: el contexto UI sí tiene cuota propia siempre).
     */
    workletArm?(polls?: number): void;
    workletDisarm?(): void;
    /**
     * Identidad del motor DECLARADA por el host al registrar el bridge
     * (ADR-0044): "quickjs-ng" | "hermes" | … El runtime nunca la
     * infiere del global (la heurística HermesInternal informaba
     * "quickjs" bajo cualquier engine sin el global — p.ej. Bun/JSC).
     */
    engine?: string;
    /**
     * Plataforma DECLARADA por el host (mismo patrón que `engine`):
     * "android" | "ios" | "linux" | "windows" | "desktop". Alimenta el
     * fallback de `Platform.OS` sin define (tests/dev) — en bundle el
     * define gana siempre. Ausente, el fallback legacy es "android".
     */
    platform?: string;
    /** ADR-0172: versión de la superficie que el host implementa —
     *  ≠ BRIDGE_ABI_VERSION → createEmbeddedHost lanza (fail-loud). */
    bridgeAbi?: number;
    /** ADR-0187 — topología de hilos declarada por el host:
     *  `"S"` = ejecutor `js` y `ui` son el mismo hilo; `"D"` = hilos
     *  distintos. Identidad declarada (patrón `engine`/`platform`),
     *  nunca inferida. */
    threadModel?: string;
}

declare const ElurBridge: NativeBridge;

/** Versión de la superficie del host object `ElurBridge` (ADR-0158):
 *  el conjunto de métodos + firmas + semántica de hilos, tabulado en
 *  hostAbi.ts (Apéndice I). Distinta de los contratos de datos que
 *  viajan sobre ella (IR, DL ABI, eventos): el host la declara en
 *  `ElurBridge.bridgeAbi` y createEmbeddedHost la compara — un host de
 *  otra versión falla en voz alta, no en el primer flush (ADR-0172). */
export const BRIDGE_ABI_VERSION = 1;

/**
 * Capacidades del host object declaradas por presencia de método —
 * nunca asumidas (ADR-0044). Un host sin flushBinary solo tiene el
 * carril JSON; sin requestFrame el batching cae al microtask.
 */
export interface HostCapabilities {
    flushJson: boolean;
    flushBinary: boolean;
    flushOps: boolean;
    requestFrame: boolean;
    /** ADR-0054 — ops de lista nativa (nivel item) soportadas. */
    nativeList: boolean;
    /** ADR-0087 — segundo contexto JS en el hilo UI para worklets. */
    uiWorklet: boolean;
    /** ADR-0123 — backend raster Skia para `canvas` renderPolicy:"custom". */
    skia: boolean;
    /** ADR-0194 — render-tree completo vía native/skia-tree (surface "custom"). */
    skiaTree: boolean;
    /** ADR-0188 — cuota CPU por llamada a worklet en el runtime principal. */
    workletQuota: boolean;
    /** ADR-0191 — canal de errores de producción JS→host. */
    reportError: boolean;
}

/**
 * Descriptor explícito del runtime embebido (ADR-0044): lo que el
 * host dice ser y lo que expone. `engine` viene del bridge (o del
 * opts del composition root); las caps se leen del bridge real.
 */
export interface RuntimeDescriptor {
    ir: number;
    dlAbi: number;
    nav: number;
    /** ADR-0158 — versión de la ABI de host ElurBridge del bundle. */
    bridgeAbi: number;
    /** ADR-0172 — la que declara el host (`null` = no declara). */
    hostBridgeAbi: number | null;
    engine: string;
    /** ADR-0101/0182 — plataforma del artefacto (define de build o
     *  detección por globals). Viaja en el handshake SDUI: el gateway
     *  baja el documento contra la columna de esta plataforma. */
    platform: string;
    /** ADR-0182 — versión del dialecto SDUI que el bundle baja por sí
     *  mismo; ausente = cliente IR plano. Lo declara el composition
     *  root (`opts.sdui`), nunca inferido — mismo patrón que `engine`. */
    sdui?: number;
    /** ADR-0187 — topología de hilos del host: `"S"` = el ejecutor `js`
     *  y el `ui` son el mismo hilo (perfil S — carril de reentrancia
     *  del TCK obligatorio); `"D"` = hilos distintos (perfil D —
     *  carril de orden/interleaving). Identidad declarada por el
     *  bridge (`ElurBridge.threadModel`), nunca inferida; ausente →
     *  "unknown". */
    threadModel?: string;
    /** ADR-0194 — backend del carril Skia-árbol que declara el host
     *  ("raster" | "gl" | "vulkan"); ausente = sin lib o sin
     *  declaración. No es un booleano de caps: es descriptor. */
    skiaBackend?: string;
    caps: HostCapabilities;
}

/**
 * V13 — ciclo de vida de la sesión JS (el análogo DOM-free de la
 * sesión nativa de JsThread). Transiciones:
 *
 *   init → active → suspended ⇄ active → closing → closed
 *
 * `init`: construido, globals aún no registrados.
 * `active`: recibe emit/dispatchEvent normalmente.
 * `suspended`: pausa el frame source (emit acumula sin programar
 *   flush; resume() lo programa) — para background del host.
 * `closing`/`closed`: emit y dispatchEvent son no-op contados en
 *   metrics.droppedAfterClose — trabajo tardío nunca toca el bridge
 *   ni re-enciende scheduling. close() además suelta globals y el
 *   worklet runner: una segunda sesión sobre el mismo globalThis no
 *   hereda handlers ni cbs de la anterior.
 */
export type SessionState =
    "init" | "active" | "suspended" | "closing" | "closed";

export interface EmbeddedHost {
    emit: (op: DisplayOp) => void;
    flush: () => void;
    /** ADR-0133 — URL externa → app del sistema (no-op sin la cap). */
    openUrl: (url: string) => void;
    /** ADR-0200 — activa/desactiva la intercepción nativa de Back/Escape cuando hay overlays/guards. */
    setBackIntercept: (active: boolean) => void;
    dispatchEvent: (handlerName: string, payload?: string) => void;
    /** Estado de sesión (V13) — ver SessionState. */
    state: () => SessionState;
    suspend: () => void;
    resume: () => void;
    /** Cierre idempotente: drop de pendientes, desinstala el runner y
     *  borra los globals __elur_* — nada sobrevive a la sesión. */
    close: () => void;
    /**
     * Métricas de sesión (R2.5 + R4.1): profundidad/coalescencia/acks del
     * lane outbound + tiempos del hilo JS (activo vs espera en cola),
     * ops/bytes reales post-coalesce, latencia de ack, eventos de sesión
     * (ring ≤64) y `screen` (contadores del reconciler vivo via
     * `opts.gauges` — nodos/effects/worklets/idMap). Snapshot puro —
     * el push lo hace flush()/close() por console.log("[metrics-js]").
     */
    metrics: () => {
        depth: number;
        maxDepth: number;
        commits: number;
        acked: number;
        pendingAcks: number;
        coalescedOps: number;
        droppedContinuous: number;
        emittedOps: number;
        /** Frames cuyo flush se difirió al próximo ack (backpressure). */
        deferredByAck: number;
        /** Ops/eventos llegados tras close() — se descartan, se cuentan. */
        droppedAfterClose: number;
        /** U09: desbordes de la cota dura — sesión pasó a closing. */
        overflowFailed: number;
        /** Payloads JSON inválidos en canales reservados del host
         *  (`__elur_module_*`, `__elur_uiwk`) — bug del host: se
         *  descartan con console.error; el TCK exige 0. */
        hostProtocolErrors: number;
        /** Ops que sí viajaron al host (post-coalesce). */
        opsSent: number;
        /** Bytes serializados en JS (carriles json/binario; flushOps
         *  codifica en C++ — no cuenta bytes aquí). */
        bytesSent: number;
        /** ms dentro de cbs de frame + flush — "JS activo" (R4.1). */
        jsActiveMs: number;
        /** ms primer emit → flush por commit — espera en cola JS (R4.1). */
        queueWaitMs: number;
        /** ms de encode JS (encodeDisplayList/JSON.stringify). */
        encodeMs: number;
        ackLatencyAvgMs: number;
        ackSamples: number;
        /** Ring de eventos de sesión (cola ≤64): suspend/resume/close/… */
        events: Array<{ t: number; ev: string }>;
        /** Invocaciones de handlers de app (dispatchEvent fuera de
         *  __elur_*) — volumen UI→JS real de la sesión (R4.1). */
        handlersInvoked: number;
        /** Contadores del reconciler vivo (opts.gauges) — {} sin wiring. */
        screen: Record<string, number>;
    };
    /**
     * R7.3 — descriptor del contrato que este runtime publica: el host
     * nativo lo consulta en diagnóstico (un mismatch de ABI ya falla
     * ruidoso en el decoder; esto lo hace VISIBLE antes del fallo).
     * `engine` lo declara el host (bridge.engine o opts) — "unknown"
     * cuando ninguno lo declara (ADR-0044).
     */
    versions: () => RuntimeDescriptor;
    /**
     * ADR-0043/0051: runtime de módulos nativos del SDK. `register(def)`
     * instala un plugin validado contra NATIVE_ABI_VERSION;
     * `invoke()` viaja por `ElurBridge.callCommand` y el resultado
     * vuelve por el handler reservado `__elur_module_result`.
     */
    modules: ModuleRuntime;
}

/** Cota dura del lane outbound (U09): emit() nunca publica por cuenta —
 *  el único punto de admisión es flush() en la frontera de frame o ack.
 *  Un productor que excede la cota con el consumidor detenido falla
 *  explícito (sesión closing): ni cola ilimitada ni descarte del estado
 *  final ni lotes estructurales publicados a medias por un número
 *  mágico. */
const HARD_PENDING = 65536;
/** Commits en vuelo sin ack tolerados (V04): por encima el lane difiere
 *  el flush al próximo ack — el runnable queue del host no crece sin
 *  límite. Solo aplica si el host demostró soportar acks. */
const MAX_IN_FLIGHT = 4;

/** Ops coalescibles por (op,id): valores continuos — style/props/text.
 *  Structural y eventos discretos quedan fuera por diseño. */
function mergeableKey(op: DisplayOp): string | undefined {
    const id = (op as { id?: number }).id;
    if (id === undefined) return undefined;
    switch (op.op) {
        case "update-text":
        case "update-style":
        case "update-props":
        case "update-platform-view-props":
            return `${op.op}:${id}`;
        case "list-update": {
            // U09: dos patches al mismo item en un frame se fusionan —
            // fields latest-wins por campo, removed ∪ menos reañadidos.
            const key = (op as { key?: string }).key;
            return key === undefined ? undefined : `${op.op}:${id}:${key}`;
        }
        default:
            return undefined;
    }
}

/** Merge in-place de una op continua nueva sobre la ya pendiente (R2.4):
 *  text reemplaza; style/props mergean por clave — nada se pierde. */
function mergeInto(prev: DisplayOp, next: DisplayOp): void {
    if (next.op === "update-text") {
        (prev as { value?: unknown }).value = (next as { value?: unknown }).value;
    } else if (next.op === "update-style") {
        const p = prev as { style?: Record<string, unknown> };
        p.style = Object.assign(p.style ?? {}, (next as { style?: object }).style);
    } else if (next.op === "list-update") {
        // Semántica de patch secuencial: fields del nuevo ganan por
        // campo; un campo re-añadido por el patch nuevo sale de removed.
        const p = prev as { fields?: Record<string, unknown>; removed?: string[] };
        const n = next as { fields?: Record<string, unknown>; removed?: string[] };
        p.fields = Object.assign(p.fields ?? {}, n.fields);
        if (n.removed?.length || p.removed?.length) {
            const rem = new Set(p.removed ?? []);
            for (const r of n.removed ?? []) rem.add(r);
            for (const f of Object.keys(n.fields ?? {})) rem.delete(f);
            p.removed = [...rem];
        }
    } else {
        const p = prev as { changedProps?: Record<string, unknown> };
        p.changedProps = Object.assign(
            p.changedProps ?? {}, (next as { changedProps?: object }).changedProps,
        );
    }
}

export { createTextInputProtocol } from "../textInputProtocol";

/**
 * Crea el host embebido: batching por frame + dispatch de handlers.
 * `handlers` es el registro de la app (nombre → función JS).
 * `opts.engine` declara el motor cuando el host object no lo expone
 * (tests, bridge legacy) — tiene prioridad sobre `bridge.engine`.
 */
export function createEmbeddedHost(
    handlers: Record<string, (e?: unknown) => void>,
    opts?: {
        engine?: string;
        /** ADR-0182 — el bundle incluye la capa SDUI con esta versión
         *  del dialecto; se publica en `versions().sdui` para el
         *  handshake del gateway. Ausente = cliente IR plano. */
        sdui?: number;
        /**
         * R4.1 — fuente de contadores del mundo vivo (reconciler de la
         * pantalla/instancia): se invoca en cada snapshot y se publica
         * bajo `metrics().screen`. mountEmbeddedApp la cablea; ausente
         * = {} (un host sin app encima no inventa ceros).
         */
        gauges?: () => Record<string, number>;
    },
): EmbeddedHost {
    // ADR-0172: superficie declarada por el host ≠ la del bundle →
    // fail-loud antes de registrar nada. Ausente = host previo a la
    // declaración (se acepta; el TCK de sesión la exige).
    const declaredAbi = typeof ElurBridge !== "undefined"
        ? ElurBridge.bridgeAbi : undefined;
    if (typeof declaredAbi === "number" && declaredAbi !== BRIDGE_ABI_VERSION) {
        throw new Error(
            `[elur] ElurBridge.bridgeAbi=${declaredAbi} ≠ BRIDGE_ABI_VERSION ` +
            `${BRIDGE_ABI_VERSION} del bundle — host y bundle de superficies distintas`);
    }
    let pending: DisplayOp[] = [];
    let frame = 0;
    let flushScheduled = false;
    // Callbacks de frame pendientes (worklet runner) — el nativo despacha
    // "__elur_frame" una vez por requestFrame; se re-suscriben por frame.
    let frameCbs: Array<(now: number) => void> = [];
    // ADR-0087: runner UI instalado si el host declara la cap — el
    // handler "__elur_uiwk" entrega sus resultados; close() lo dispone.
    let uiRunner: ReturnType<typeof createUiThreadRunner> | undefined;

    // ADR-0134 — timers sobre el host: setTimeout/setInterval globales
    // armados con ElurBridge.setTimer. En `suspended` los disparos se
    // aparcan y salen una vez en resume(); close() los cancela todos.
    const timers = new Map<number, { fn: () => void; every: number }>();
    const parkedTimers: number[] = [];
    let timerSeq = 1;
    const nativeTimers = typeof ElurBridge !== "undefined" && !!ElurBridge.setTimer;
    const fireTimer = (id: number) => {
        const t = timers.get(id);
        if (!t) return;
        if (t.every >= 0) ElurBridge.setTimer!(id, t.every);
        else timers.delete(id);
        try { t.fn(); } catch (e) { console.error("[elur] timer:", e); }
    };
    if (nativeTimers) {
        const g = globalThis as Record<string, unknown>;
        const add = (fn: unknown, ms: unknown, every: boolean, args: unknown[]) => {
            const id = timerSeq++;
            const delay = Math.max(every ? 1 : 0, Number(ms) | 0);
            timers.set(id, {
                fn: () => { if (typeof fn === "function") fn(...args); },
                every: every ? delay : -1,
            });
            ElurBridge.setTimer!(id, delay);
            return id;
        };
        const clear = (id: unknown) => {
            if (timers.delete(Number(id))) ElurBridge.clearTimer?.(Number(id));
        };
        g.setTimeout = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, false, args);
        g.setInterval = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, true, args);
        g.clearTimeout = clear;
        g.clearInterval = clear;
    }
    installWinterTCGlobals();

    // ADR-0132: esquema inicial del SO — los cambios llegan por el
    // evento "__elur_scheme" (MainActivity.onConfigurationChanged, uiMode).
    try {
        const cs = typeof ElurBridge !== "undefined" && ElurBridge.colorScheme?.();
        if (cs === "dark" || cs === "light") setSystemColorScheme(cs);
    } catch { /* bridge sin la cap — queda el default */ }

    // R2.4/R2.5 — estado del lane outbound
    const pendingKeys = new Map<string, number>(); // mergeableKey → índice
    // V04 — barrera de coalescing: una op continua solo puede fusionarse
    // con otra pendiente si NO hay ops no-coalescibles entre medias (un
    // attach-event entre dos update-props del mismo nodo separa las
    // fusiones — mergear a través reordenaría props antes del attach).
    let barrier = 0;
    let lastAcked = 0;                             // commitId confirmado por el host
    let ackSeen = false;                           // el host soporta acks (R2.3)
    let coalescedOps = 0;
    let droppedContinuous = 0;
    let emittedOps = 0;
    let maxDepth = 0;
    let deferredByAck = 0;                         // frames diferidos por stall
    let droppedAfterClose = 0;                     // trabajo tardío tras close
    let overflowFailed = 0;                        // desbordes HARD_PENDING → closing
    let hostProtocolErrors = 0;                    // JSON inválido en canal reservado
    let sessionState: SessionState = "init";

    /** Payload JSON de un canal reservado. Inválido = bug del host: no
     *  hay a quién entregarlo, pero nunca se descarta en silencio. */
    const parseHostJson = (name: string, payload: unknown): unknown => {
        try {
            return JSON.parse(String(payload));
        } catch {
            hostProtocolErrors++;
            console.error(
                `[elur] ${name}: payload JSON inválido del host — descartado`);
            return undefined;
        }
    };

    // R4.1 — instrumentación: contadores de tiempo/trabajo + ring de
    // eventos de sesión. Nada por frame a logcat: el snapshot sale cada
    // METRICS_EVERY commits y al close() vía console.log (canal que el
    // host ya mapea a logcat — sin JNI nuevo).
    let jsActiveMs = 0;                            // cbs de frame + flush
    let queueWaitMs = 0;                           // primer emit → flush
    let encodeMs = 0;                              // encodeDisplayList/JSON
    let opsSent = 0;                               // ops post-coalesce enviadas
    let bytesSent = 0;                             // bytes serializados en JS
    let ackLatencyMs = 0;                          // suma send→ack
    let ackSamples = 0;
    let handlersInvoked = 0;                       // handlers de app (no __elur_*)
    let firstEmitAt = 0;                           // ts del primer emit del commit
    const sentAt = new Map<number, number>();      // frame→ts de envío (ack latency)
    const events: Array<{ t: number; ev: string }> = [];
    const EVENTS_RING = 64;
    const METRICS_EVERY = 1024;                    // commits entre líneas [metrics-js]

    const pushEvent = (ev: string) => {
        events.push({ t: Date.now(), ev });
        if (events.length > EVENTS_RING) events.shift();
    };
    const reportMetrics = () => {
        if (typeof console === "undefined" || !console.log) return;
        console.log("[metrics-js] " + JSON.stringify(host.metrics()));
    };

    const bridge = (): NativeBridge | undefined =>
        (globalThis as { ElurBridge?: NativeBridge }).ElurBridge;

    // ADR-0191 — reporte al host: best-effort (un bridge que lance no
    // puede romper la sesión; el error ya quedó en console.error).
    const reportErr = (kind: string, detail: Record<string, unknown>) => {
        try {
            bridge()?.reportError?.(kind, JSON.stringify(detail));
        } catch { /* reporting nunca propaga */ }
    };

    // Frame source: con requestFrame nativo postea un callback de
    // Choreographer (__elur_frame); sin él (bridge legacy o test) cae
    // al microtask. Un solo frame en vuelo — flushScheduled lo garantiza.
    const scheduleFrame = () => {
        if (flushScheduled) return;
        flushScheduled = true;
        const b = bridge();
        if (b?.requestFrame) {
            b.requestFrame();
        } else {
            Promise.resolve().then(() => {
                flushScheduled = false;
                host.flush();
            });
        }
    };

    // ADR-0043/0051/0076: SDK de módulos — el bridge es opcional; sin
    // callCommand las invocaciones rechazan `unavailable` canónico en
    // vez de morir silenciosas.
    const modules = createModuleRuntime({
        callCommand(callId, module, command, argsJson) {
            const b = bridge();
            if (!b?.callCommand) {
                throw moduleError(
                    "unavailable",
                    "[native] host sin callCommand — módulo " + module + " no invocable",
                );
            }
            b.callCommand(callId, module, command, argsJson);
        },
        cancelCommand(callId) {
            bridge()?.cancelCommand?.(callId);
        },
    });
    const hasModuleBridge = typeof bridge()?.callCommand === "function";
    const builtinHttpHandle = hasModuleBridge ? modules.register(httpModuleDef) : null;
    if (builtinHttpHandle) setHostHttpEntry(builtinHttpHandle);
    const builtinUiHandle = hasModuleBridge ? modules.register(uiModuleDef) : null;
    const nativeMeasureResolver: NodeMeasureResolver | null = builtinUiHandle
        ? async (numericId: number) => {
            if (sessionState === "closing" || sessionState === "closed") {
                return { x: 0, y: 0, width: 0, height: 0 };
            }
            if (pending.length > 0) host.flush();
            try {
                const r = (await builtinUiHandle.invoke("measureInWindow", { id: numericId })) as {
                    x?: unknown; y?: unknown; width?: unknown; height?: unknown;
                } | null;
                const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
                return {
                    x: num(r?.x),
                    y: num(r?.y),
                    width: num(r?.width),
                    height: num(r?.height),
                };
            } catch {
                return { x: 0, y: 0, width: 0, height: 0 };
            }
        }
        : null;
    if (nativeMeasureResolver) setNodeMeasureResolver(nativeMeasureResolver);

    const host: EmbeddedHost = {
        emit(op) {
            // V13: trabajo tardío tras el cierre — se cuenta, nunca
            // toca el bridge ni re-enciende el scheduling.
            if (sessionState === "closing" || sessionState === "closed") {
                droppedAfterClose++;
                return;
            }
            // Latest-wins por (op,id) en continuas (R2.4): merge in-place
            // — orden conservado, la op pendiente absorbe el valor nuevo.
            const key = mergeableKey(op);
            if (key !== undefined) {
                const at = pendingKeys.get(key);
                if (at !== undefined && at >= barrier) {
                    mergeInto(pending[at], op);
                    coalescedOps++;
                } else {
                    // Tras una barrera la misma clave es una op NUEVA —
                    // apunta el mapa a la copia posterior.
                    pendingKeys.set(key, pending.length);
                    pending.push(op);
                }
            } else {
                pending.push(op);
                barrier = pending.length;  // esta op es barrera de merge
            }
            // R4.1: el primer emit del batch marca el inicio de la
            // espera en cola JS (emit → frontera de frame).
            if (pending.length === 1) firstEmitAt = Date.now();
            emittedOps++;
            if (pending.length > maxDepth) maxDepth = pending.length;
            // U09: emit nunca publica por cuenta — el commit anticipado
            // por overflow partía lotes estructurales a mitad y eludía
            // MAX_IN_FLIGHT (consumidor detenido seguía recibiendo
            // commits). La cota dura falla explícito: sesión closing.
            if (pending.length >= HARD_PENDING) {
                overflowFailed++;
                pushEvent("overflow");
                pending = [];
                pendingKeys.clear();
                barrier = 0;
                flushScheduled = false;
                sessionState = "closing";
                console.error(
                    "[elur] outbound lane overflow — sesión cerrada " +
                    "(productor excedió la cota con consumidor detenido)",
                );
                // ADR-0191: la transición a closing es evento de
                // producción — el host la necesita aunque el operador
                // no esté mirando logcat.
                reportErr("session-overflow", {
                    commits: frame, opsSent, acked: lastAcked,
                });
                return;
            }
            // CONTRATO F02: el commit ocurre en la frontera de frame —
            // requestFrame postea un callback de Choreographer (__elur_frame)
            // y todas las ops acumuladas viajan en UN flush por frame.
            // Suspended: acumula sin programar — resume() rearma el frame
            // (U11: la sesión en background no consume vsyncs).
            if (sessionState !== "suspended") scheduleFrame();
        },
        flush() {
            if (pending.length === 0) return;
            // U09: único punto de admisión — frame cb, pull nativo,
            // resume y ack convergen aquí. Con MAX_IN_FLIGHT commits sin
            // confirmar se difiere al próximo ack (créditos desde ready);
            // el consumer detenido deja de recibir commits y la cola se
            // acota por HARD_PENDING en emit().
            if (ackSeen && frame - lastAcked >= MAX_IN_FLIGHT) {
                deferredByAck++;
                return;
            }
            frame++;
            const ops = pending;
            pending = [];
            pendingKeys.clear();
            barrier = 0;
            const b = bridge();
            // R4.1: t0 marca el fin de la espera en cola (emit→flush) y
            // el inicio del tiempo JS activo de este commit.
            const t0 = Date.now();
            queueWaitMs += firstEmitAt > 0 ? t0 - firstEmitAt : 0;
            firstEmitAt = 0;
            opsSent += ops.length;
            // Binario ABI v2 default (ADR-0008/0015). P1-ENC: si el bridge
            // expone flushOps, encode+apply en C++ sin ArrayBuffer intermedio.
            if (b?.flushOps) {
                b.flushOps(frame, ops);
            } else if (b?.flushBinary) {
                const e0 = Date.now();
                const buf = encodeDisplayList({ frame, ops });
                encodeMs += Date.now() - e0;
                bytesSent += buf.byteLength;
                b.flushBinary(buf);
            } else {
                const e0 = Date.now();
                const json = JSON.stringify({ frame, ops });
                encodeMs += Date.now() - e0;
                bytesSent += json.length;
                b?.flush(json);
            }
            jsActiveMs += Date.now() - t0;
            sentAt.set(frame, t0);
            // sentAt acotado: un host sin acks dejaría el mapa crecer —
            // se purga el más viejo (los acks llegan en orden, así que
            // una entrada sin ack > MAX_IN_FLIGHT es perdida real).
            if (sentAt.size > 64) {
                const first = sentAt.keys().next().value;
                if (first !== undefined) sentAt.delete(first);
            }
            // R4.1: push cadenciado — 1 línea cada METRICS_EVERY commits
            // (~17s a 60fps), no por frame.
            if (frame % METRICS_EVERY === 0) reportMetrics();
        },
        dispatchEvent(handlerName, payload) {
            // V13: controles de sesión reservados — el host los invoca
            // desde el ciclo de vida nativo (onPause/onResume/onDestroy).
            if (handlerName === "__elur_suspend") { host.suspend(); return; }
            if (handlerName === "__elur_resume") { host.resume(); return; }
            if (handlerName === "__elur_close") { host.close(); return; }
            if (sessionState === "closing" || sessionState === "closed") {
                droppedAfterClose++;
                return;
            }
            // ADR-0043/0051: respuestas y eventos de módulos nativos —
            // nombres reservados, nunca alcanzan `handlers` de la app.
            if (handlerName === "__elur_module_result") {
                const r = parseHostJson(handlerName, payload) as {
                    callId?: number; ok?: boolean; data?: unknown; error?: unknown;
                } | undefined;
                if (r && typeof r.callId === "number") {
                    modules.dispatchResult(
                        r.callId,
                        r.ok === true,
                        r.ok === true ? r.data : r.error,
                    );
                }
                return;
            }
            if (handlerName === "__elur_module_event") {
                // Solo el parse se contiene — una violación de
                // marcador/epoch dentro de dispatchEvent lanza fail-loud
                // (ADR-0076 §11.3).
                const e = parseHostJson(handlerName, payload) as {
                    module?: string; event?: string;
                    sessionId?: number; data?: unknown;
                } | undefined;
                if (!e) return;
                if (typeof e.module === "string" && typeof e.event === "string") {
                    modules.dispatchEvent({
                        module: e.module,
                        event: e.event,
                        sessionId: e.sessionId,
                        data: e.data,
                    });
                }
                return;
            }
            // R2.3: ack de commit aplicado por el host (main thread).
            if (handlerName === "__elur_commit_ack") {
                const n = parseInt(String(payload), 10);
                if (n > lastAcked) { lastAcked = n; ackSeen = true; }
                // R4.1: send→ack — mide el tramo post-flush (cola main +
                // apply host) separado del tiempo JS. Purga ≤n: los acks
                // son acumulativos (un ack de frame N confirma ≤N).
                const sent = sentAt.get(n);
                if (sent !== undefined) {
                    ackLatencyMs += Date.now() - sent;
                    ackSamples++;
                }
                for (const k of sentAt.keys()) {
                    if (k <= n) sentAt.delete(k); else break;
                }
                // Stall resuelto: si había ops diferidas por backpressure,
                // el ack libera el siguiente commit (V04).
                if (pending.length > 0) host.flush();
                return;
            }
            // ADR-0087: resultados del contexto UI (done/cancelled con
            // finals) — el guard de slot descarta ids de otras sesiones.
            if (handlerName === "__elur_uiwk") {
                const r = parseHostJson(handlerName, payload);
                if (r !== undefined) {
                    uiRunner?.onResult(r as Parameters<
                        NonNullable<typeof uiRunner>["onResult"]
                    >[0]);
                }
                return;
            }
            if (handlerName === "__elur_scheme") {
                // ADR-0132: cambio de uiMode — la app reacciona vía
                // systemColorScheme/createTheme, sin recrear la sesión.
                if (payload === "dark" || payload === "light") setSystemColorScheme(payload);
                return;
            }
            if (handlerName === "__elur_timer") {
                const id = Number(payload);
                if (sessionState === "suspended") { parkedTimers.push(id); return; }
                fireTimer(id);
                if (pending.length > 0) host.flush();
                return;
            }
            if (handlerName === "__elur_frame") {
                flushScheduled = false;
                // U11 — suspend real: el frame se consume pero no ejecuta
                // cbs ni flush — frameCbs y pending quedan para resume()
                // y el frame source se detiene (nada re-pide vsyncs).
                if (sessionState === "suspended") return;
                // Los cbs (worklet ticks) emiten sus ops ANTES del commit:
                // viajan en el mismo flush — una llamada nativa por frame.
                flushScheduled = true;
                const cbs = frameCbs;
                frameCbs = [];
                const now = Date.now();
                for (const cb of cbs) cb(now);
                flushScheduled = false;
                // R4.1: el trabajo de los cbs (worklets/animaciones) es
                // JS activo del frame — se suma aparte del flush.
                jsActiveMs += Date.now() - now;
                // V04/U09: la admisión vive en flush() — el stall de
                // acks difiere aquí; un host sin acks nunca difiere.
                host.flush();
                return;
            }
            const fn = handlers[handlerName];
            if (fn) {
                // ADR-0047: los eventos de app llegan como envelope JSON
                // {v,event,origin,ts,data} — el handler recibe el envelope
                // tipado, igual que en web. Payloads sin sobre (handlers
                // __elur_* de plataforma, bridge legacy) pasan en crudo.
                const env = payload !== undefined ? parseEnvelope(payload) : null;
                // ADR-0055: data {"$cesm":name,"keys":[...]} = canal
                // continuo por región — se resuelve a su objeto de datos.
                if (env && typeof env === "object" && "data" in env) {
                    (env as { data: unknown }).data =
                        resolveSharedMarker((env as { data: unknown }).data);
                }
                handlersInvoked++;
                fn(env ?? payload);
            }
        },
        state: () => sessionState,
        openUrl: (url: string) => {
            if (typeof ElurBridge !== "undefined") ElurBridge.openUrl?.(url);
        },
        setBackIntercept: (active: boolean) => {
            if (!builtinUiHandle || sessionState === "closing" || sessionState === "closed") return;
            void builtinUiHandle.invoke("setBackIntercept", { active: Boolean(active) }).catch(() => { });
        },
        suspend() {
            if (sessionState === "active") {
                sessionState = "suspended";
                setAppState("background");
                pushEvent("suspend");
            }
        },
        resume() {
            if (sessionState !== "suspended") return;
            sessionState = "active";
            setAppState("active");
            pushEvent("resume");
            for (const id of parkedTimers.splice(0)) fireTimer(id);
            // U11: re-arma el frame source — los cbs aparcados y las ops
            // acumuladas en suspensión salen por la frontera de frame
            // normal (misma admisión, no un bypass).
            if (pending.length > 0 || frameCbs.length > 0) scheduleFrame();
        },
        close() {
            if (sessionState === "closing" || sessionState === "closed") return;
            sessionState = "closing";
            pushEvent("close");
            // ADR-0191: un close con contadores sucios (overflow,
            // trabajo tardío, JSON host inválido) se reporta — el close
            // limpio normal no genera registro de error.
            if (overflowFailed > 0 || droppedAfterClose > 0 ||
                hostProtocolErrors > 0) {
                reportErr("session-close", {
                    commits: frame, overflowFailed, droppedAfterClose,
                    hostProtocolErrors,
                });
            }
            // R4.1: exportación al terminar — snapshot final a logcat
            // antes de desarmar la sesión.
            reportMetrics();
            pending = [];
            pendingKeys.clear();
            barrier = 0;
            flushScheduled = false;
            frameCbs = [];
            for (const id of timers.keys()) ElurBridge.clearTimer?.(id);
            timers.clear();
            parkedTimers.length = 0;
            // ADR-0087: el contexto UI de worklets es de ESTA sesión —
            // reset nativo + rechazo de pending (ninguna promesa queda
            // colgada; un "done" tardío se descarta por el guard).
            uiRunner?.dispose();
            uiRunner = undefined;
            // El runner y los globals son de ESTA sesión — sin limpiarlos
            // una segunda sesión (mismo globalThis) heredaría handlers y
            // callbacks del muerto.
            setWorkletRunner(undefined);
            // ADR-0055: las proyecciones CESM mueren con la sesión —
            // suelta los shared_ptr del lado JS.
            disposeSharedRegions();
            // Las invocaciones pendientes rechazan session_reset —
            // ninguna promesa de módulo queda colgada tras el cierre
            // (V13); los listeners se desuscriben best-effort (ADR-0076).
            if (builtinHttpHandle) clearHostHttpEntry(builtinHttpHandle);
            if (nativeMeasureResolver) clearNodeMeasureResolver(nativeMeasureResolver);
            modules.reset();
            const g = globalThis as Record<string, unknown>;
            delete g.__elurCallHandler;
            delete g.__elurCallHandlerWithString;
            delete g.__elurFlush;
            sessionState = "closed";
        },
        // R2.5/R4.1 — snapshot puro; el push lo hace flush()/close().
        metrics: () => ({
            depth: pending.length,
            maxDepth,
            commits: frame,
            acked: lastAcked,
            pendingAcks: frame - lastAcked,
            coalescedOps,
            droppedContinuous,
            emittedOps,
            deferredByAck,
            droppedAfterClose,
            overflowFailed,
            hostProtocolErrors,
            opsSent,
            bytesSent,
            jsActiveMs,
            queueWaitMs,
            encodeMs,
            ackLatencyAvgMs: ackSamples > 0
                ? Math.round((ackLatencyMs / ackSamples) * 1000) / 1000
                : 0,
            ackSamples,
            // Cola del ring — la historia completa queda en el proceso,
            // el snapshot exporta el tramo reciente.
            events: events.slice(-16),
            handlersInvoked,
            screen: opts?.gauges ? opts.gauges() : {},
        }),
        versions: () => {
            const b = bridge();
            return {
                ir: IR_VERSION,
                dlAbi: DL_ABI_VERSION,
                nav: NAV_STATE_VERSION,
                // ADR-0044: identidad declarada, nunca inferida —
                // "unknown" es una respuesta honesta cuando el host
                // no declara (heurística ausente ≠ quickjs).
                engine: opts?.engine ?? b?.engine ?? "unknown",
                platform: Platform.OS,
                ...(opts?.sdui !== undefined ? { sdui: opts.sdui } : {}),
                bridgeAbi: BRIDGE_ABI_VERSION,
                hostBridgeAbi: typeof b?.bridgeAbi === "number" ? b.bridgeAbi : null,
                // ADR-0187 — topología de hilos declarada por el
                // host; "unknown" honesto si no la declara.
                threadModel: typeof b?.threadModel === "string"
                    ? b.threadModel : "unknown",
                // ADR-0194 — descriptor del backend Skia-árbol; ""
                // del host se normaliza a ausente.
                skiaBackend: typeof b?.skiaBackend === "function"
                    ? b.skiaBackend() || undefined : undefined,
                caps: {
                    flushJson: typeof b?.flush === "function",
                    flushBinary: typeof b?.flushBinary === "function",
                    flushOps: typeof b?.flushOps === "function",
                    requestFrame: typeof b?.requestFrame === "function",
                    nativeList: typeof b?.supportsNativeList === "function" &&
                        b.supportsNativeList() === true,
                    uiWorklet: typeof b?.uiWorkletStart === "function",
                    skia: typeof b?.supportsSkia === "function" &&
                        b.supportsSkia() === true,
                    skiaTree: typeof b?.supportsSkiaTree === "function" &&
                        b.supportsSkiaTree() === true,
                    workletQuota: typeof b?.workletArm === "function" &&
                        typeof b?.workletDisarm === "function",
                    reportError: typeof b?.reportError === "function",
                },
            };
        },
        modules,
    };

    // R7.3: publicación en diagnóstico — una línea al boot, visible en
    // logcat junto a las versiones que el host declara de su lado.
    if (typeof console !== "undefined" && console.log) {
        const v = host.versions();
        const caps = Object.keys(v.caps)
            .filter((k) => v.caps[k as keyof HostCapabilities])
            .join(",");
        console.log(
            `[elur] runtime: ir=${v.ir} dlAbi=${v.dlAbi} nav=${v.nav} ` +
            `bridgeAbi=${v.bridgeAbi} engine=${v.engine} ` +
            `platform=${v.platform} sdui=${v.sdui ?? "none"} ` +
            `caps=${caps || "none"} hostBridgeAbi=${v.hostBridgeAbi ?? "none"}`,
        );
    }

    // MainThreadRunner con frame source nativa: ElurBridge.requestFrame()
    // → Choreographer one-shot → __elur_frame. Suspendida, el cb se aparca
    // sin pedir vsync — resume() rearma la cadena (U11). Si el bridge no
    // lo expone (runtime viejo), el runner queda sin instalar y
    // animate() no-opea.
    const b0 = bridge();
    if (b0?.requestFrame) {
        // ADR-0188: cuota CPU por llamada a wk.fn si el host la declara
        // (interrupt handler — Linux); hosts sin la cap corren sin tope.
        const quota = typeof b0.workletArm === "function" &&
            typeof b0.workletDisarm === "function"
            ? { arm: () => b0.workletArm!(), disarm: () => b0.workletDisarm!() }
            : undefined;
        const main = createMainThreadRunner((cb) => {
            frameCbs.push(cb);
            if (sessionState !== "suspended") b0.requestFrame!();
        }, quota);
        // ADR-0087: cap "ui-worklet" — el host (QuickJS-ng) declara el
        // segundo contexto del hilo UI; el runner decide por worklet la
        // elegibilidad (signal capturada + bind compositor) y delega el
        // resto al MainThreadRunner — fallback declarado, nunca silencio.
        if (typeof b0.uiWorkletStart === "function") {
            uiRunner = createUiThreadRunner(b0 as UiWorkletBridge, main);
            setWorkletRunner(uiRunner);
        } else {
            setWorkletRunner(main);
        }
    }

    // Puntos de entrada que el nativo invoca
    (globalThis as Record<string, unknown>).__elurCallHandler = (name: string) =>
        host.dispatchEvent(name);
    (globalThis as Record<string, unknown>).__elurCallHandlerWithString = (
        name: string, value: string,
    ) => host.dispatchEvent(name, value);
    (globalThis as Record<string, unknown>).__elurFlush = () => host.flush();

    // init → active: globals registrados y runner instalado — la sesión
    // ya puede recibir emit/dispatchEvent.
    sessionState = "active";

    return host;
}
