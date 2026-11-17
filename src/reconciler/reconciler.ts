// src/reconciler/reconciler.ts
// ADR-0003: El Reconciler vive en la Capa 3. Módulo JS DOM-free que recorre
// el IR, suscribe los bindings a los signals y emite ops del Display List.
// Los backends son aplicadores puros de ops.
//
// ADR-0002: Transaction model — render pass (emit separado de flush) +
// update pass (batch para agrupar escrituras).
//
// Este módulo NO conoce el DOM ni Android. Solo emite ops via `emit()`.
// El backend decide qué hacer con cada op.

import {
    Owner,
    effect,
    runWithOwner,
    signal,
    untrack,
    type Signal,
} from "@elurjs/core/signals";
import { EVENT_DEFAULT_CLASS } from "../ir/events";
import { makeEnvelope } from "../events";
import {
    IR_VERSION,
    STATE_STYLE_KEYS,
    STRICT_FLEXBOX_KEYS,
    isPortableEvent,
    isPortableProp,
    isSignal,
    validateStyleValue,
    validateTextSpans,
    type Binding, type IRDocument, type IRNode, type ListItemFactory,
    type Style,
} from "../ir/schema";
import { isSemanticProp } from "../ir/semantics";
import { isApplePlatform, normalizeCombo } from "../ir/shortcut";
import { Platform } from "../platform";
import { isNodeRef, windowInsets } from "../runtime/environment";

/** ADR-0179: combo canónico de la prop `shortcut` (null si inválido). */
function shortcutComboOf(v: unknown): string | null {
    return typeof v === "string" ? normalizeCombo(v, isApplePlatform(Platform.OS)) : null;
}

/** Mezcla `extra` en un payload JSON-objeto de attach-event. */
function mergePayload(payload: string | undefined, extra: Record<string, unknown>): string {
    const base = payload !== undefined ? JSON.parse(payload) as Record<string, unknown> : {};
    return JSON.stringify({ ...base, ...extra });
}
import {
    type DisplayOp, type IdMap, type NativeListItem,
    allocId, createIdMap, toId,
} from "../transport/format";
import { isUiStyleKey, uiBindAdd, uiBindDrop } from "../animations/uiBindings";
import { uiScrollAdd, uiScrollDrop } from "../animations/scrollWorklets";
import { uiGestureAdd, uiGestureDrop } from "../animations/gestureWorklets";
import { uiBindWkAdd, uiBindWkDrop } from "../animations/bindWorklets";

// Tipos públicos

export interface ReconcilerOptions {
    ir: IRDocument;
    signals: Record<string, Signal<unknown>>;
    emit: (op: DisplayOp) => void;
    /** Funciones extractoras de keys para listas keyed */
    keyFns?: Record<string, (item: any) => string>;
    /** ADR-0037 — factories de `repeat()` por id: `list.renderItem`
     *  es `"f<N>"` en el IR serializable; aquí vive el closure. */
    factories?: Record<string, ListItemFactory>;
    /** Registry compartido de handlers — las listas con renderItem-factory
     *  (ADR-0014) mergean los handlers de cada fila aquí. */
    handlers?: Record<string, (e?: unknown) => void>;
    /** IdMap compartido (multi-pantalla: ScreenHost). Default: uno nuevo. */
    idMap?: IdMap;
    /** Prefijo de las claves string en el idMap — evita colisiones de ids
     *  user-authored entre pantallas que comparten el map. */
    idPrefix?: string;
    /** ADR-0034/R4.6 — modo estricto de vocabulario de estilos: las
     *  claves fuera de STRICT_FLEXBOX_KEYS se eliminan del update-style
     *  con warn (default false = pasan — contrato best-effort visual). */
    strictStyles?: boolean;
    /** ADR-0128 — el documento es la raíz de una pantalla: su nodo raíz
     *  recibe los defaults de llenado (`SCREEN_ROOT_DEFAULTS`) en las
     *  claves que el autor no fijó. ScreenHost y el SSR universal lo
     *  activan; fragmentos (loading de streaming) no. */
    screenRoot?: boolean;
    /** ADR-0086/R4.6 — modo estricto de props: una clave fuera de
     *  PROPS_CAPABILITY o marcada `no` en algún backend se elimina del
     *  update-props con warn. Props de platform-view exentas — su
     *  vocabulario lo define el módulo (ADR-0080). */
    strictProps?: boolean;
    /** ADR-0086/R4.6 — modo estricto de eventos: un attach-event fuera
     *  de EVENTS_CAPABILITY o marcado `no` en algún backend se descarta
     *  con warn — no se emite un handler que nunca disparará.
     *  Eventos de platform-view exentos (vocabulario del módulo). */
    strictEvents?: boolean;
    /** ADR-0054 — el host declara la cap "native-list": una `list` con
     *  filas template emite plantilla + datos a nivel item
     *  (set-list-template / set-list-items / list-splice / list-update /
     *  list-move) y el host posee ventana, recycle y bind. Sin la cap,
     *  o con filas factory, se usa el path JS (ventana + pool). */
    nativeList?: boolean;
    /** ADR-0123 — cap "skia": `canvas` con renderPolicy:"custom" pinta
     *  por el backend raster Skia. Sin ella degrada a views con warn. */
    skia?: boolean;
    /** ADR-0148 — mapa vivo del entry: id de autoría del scrolleable →
     *  `y` lógica. ScreenHost lo provee (RouteEntry.scrollPositions);
     *  presente, los scroll-view/list con `id` propio se auto-cablean a
     *  un tracker interno que persiste su posición, y al montar reciben
     *  la posición restaurada por update-props `scrollTop`. */
    scrollPositions?: Record<string, number>;
    /** ADR-0149 — caja del foco del entry: al crear, el `nodeId`
     *  sembrado es el restore (el reconciler emite `focused` en ese
     *  nodo y lo consume); en vida es el sink del tracker. */
    focusState?: { nodeId?: string };
}

export interface ReconcilerHandle {
    /** IdMap string → number, compartido con el backend */
    idMap: IdMap;
    /** Id numérico del nodo raíz renderizado (-1 si no hay root). */
    rootId: number;
    /** Detach un nodo de su padre (emit remove-child). No destruye. */
    detachFromParent: (nodeId: string) => void;
    /** Re-adjuntar un nodo a un padre en un índice (emit insert-child). */
    attachToParent: (nodeId: string, parentId: string, index: number) => void;
    /** Destruir un nodo (emit delete-node). Libera recursos del backend. */
    destroyNode: (nodeId: string) => void;
    /** Mover un nodo dentro de su padre a un nuevo índice (emit move-child). */
    moveNode: (nodeId: string, parentId: string, index: number) => void;
    /** Dispose de todos los effects (al destruir la pantalla/subárbol). */
    dispose: () => void;
    /**
     * Destroy CON emisión: delete-node postorder por cada nodo vivo del
     * subárbol + dispose completo de scopes. El backend libera el
     * elemento real de cada descendiente, no solo el root (V02).
     * Idempotente; usar cuando el modelo muere (no para detach).
     */
    destroy: () => void;
    /** Registra un cleanup en el scope raíz — muere con esta instancia
     *  (ScreenCtx.onCleanup lo cablea para effects/recursos de factory). */
    onDispose: (fn: () => void) => void;
    /** ADR-0149 — re-aplica `focused` al último nodo enfocado recordado
     *  en sesión (ScreenHost lo llama tras re-attach en pop-back — la
     *  vista conservada pierde el foco al desmontarse). No-op sin foco. */
    restoreFocus: () => void;
    /** Contadores de recursos vivos (R1.6) — nodos, listas, worklets,
     *  entradas de idMap, handlers con listeners adjuntos y effects
     *  aproximados activos. */
    metrics: () => {
        nodes: number;
        lists: number;
        worklets: number;
        idMapEntries: number;
        handlers: number;
        effects: number;
    };
}

// Contexto interno del reconciler

/**
 * CONTRATO R1.1 — Scope: unidad de propiedad de recursos.
 * Jerarquía app → pantalla → nodo/fila (el reconciler crea un scope por
 * nodo bajo el scope del padre; `rootScope` es el scope de la instancia).
 * Todo effect, handler, worklet, entrada de idMap y estado de lista se
 * registra en el scope del nodo que lo creó y muere con él.
 * `dispose()`: recursivo postorder, idempotente, se desliga del padre.
 * Un disposer que lanza NO aborta el resto — el cleanup es completo y
 * el primer error se relanza al final (aislamiento de errores, V03).
 * `addDispose` sobre un scope ya dispuesto ejecuta el dispose al
 * instante — un recurso no puede quedar registrado en un scope muerto.
 */
export class Scope {
    /** id del nodo dueño de este scope (undefined en rootScope virtual). */
    nodeId?: number;
    readonly owner: Owner;
    private parent?: Scope;
    private children: Set<Scope>;
    private disposes: Array<() => void>;
    private disposed: boolean;

    // Sin class fields — prohibidos en código embebido (AGENTS.md/Hermes).
    constructor(parent?: Scope, nodeId?: number) {
        this.nodeId = nodeId;
        this.parent = parent;
        this.owner = parent
            ? runWithOwner(parent.owner, () => new Owner())
            : new Owner();
        this.children = new Set();
        this.disposes = [];
        this.disposed = false;
        parent?.children.add(this);
    }

    run<T>(fn: () => T): T {
        return runWithOwner(this.owner, fn);
    }

    addDispose(fn: () => void): void {
        if (this.disposed) { fn(); return; }
        this.disposes.push(fn);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        let firstError: unknown;
        let hasError = false;
        const capture = (fn: () => void) => {
            try {
                fn();
            } catch (e) {
                if (!hasError) { hasError = true; firstError = e; }
            }
        };
        for (const c of [...this.children]) capture(() => c.dispose());
        this.children.clear();
        for (const d of this.disposes) capture(d);
        this.disposes.length = 0;
        capture(() => this.owner.dispose());
        this.parent?.children.delete(this);
        this.parent = undefined;
        if (hasError) throw firstError;
    }

    /** Recursos vivos registrados en el subárbol (métricas R1.6). */
    get liveDisposes(): number {
        let n = this.disposes.length;
        for (const c of this.children) n += c.liveDisposes;
        return n;
    }

    get childScopes(): ReadonlySet<Scope> { return this.children; }
}

interface ReconcilerContext {
    signals: Record<string, Signal<unknown>>;
    emit: (op: DisplayOp) => void;
    idMap: IdMap;
    /** scope virtual de la instancia — padre del scope del nodo raíz */
    rootScope: Scope;
    /** nodeId → scope del nodo (propiedad de recursos, R1.1) */
    nodeScope: Map<number, Scope>;
    /** childId → parentId, para detach sin pasar el parent */
    nodeParents: Map<number, number>;
    /** handler names que aportó un nodo al registry (filas factory) */
    nodeHandlers: Map<number, string[]>;
    /** id numérico → clave del idMap, para liberarla al destruir */
    nodeIrIds: Map<number, string>;
    /** keyFn handlers: extraen key de un item */
    keyFns: Record<string, (item: any) => string>;
    /** factories de repeat() por id (ADR-0037) */
    factories: Record<string, ListItemFactory>;
    /** registry compartido de handlers (list-factory mergea por fila) */
    handlers?: Record<string, (e?: unknown) => void>;
    /** prefijo de claves en idMap (ScreenHost: entryId) */
    idPrefix: string;
    /** Estado de listas: listId → keys actuales en orden */
    listState: Map<number, { keys: string[]; keyToId: Map<string, number> }>;
    /** Contador de IDs para items de listas */
    listItemCounter: number;
    /** Animaciones worklet vivas por nodo — cancelan en destroy/dispose. */
    workletAnims: Map<number, { cancel(): void }>;
    /** Pila de scroll-view ancestros durante el render (ADR-0033): una
     *  lista virtual sin binding `scroll` auto-cablea su feed al
     *  scroll-view más cercano. */
    scrollerStack: number[];
    /** ADR-0034 — modo estricto de estilos (ver ReconcilerOptions). */
    strictStyles: boolean;
    /** ADR-0128 (ver ReconcilerOptions.screenRoot). */
    screenRoot: boolean;
    /** ADR-0127 — estilo de texto heredable efectivo por nodo (valores o
     *  bindings). Mapa por id y no pila de recursión: las filas de lista
     *  se renderizan después y parten del estilo del nodo lista. */
    inheritedText: Map<number, Record<string, unknown>>;
    /** ADR-0086 — modo estricto de props y eventos (ver ReconcilerOptions). */
    strictProps: boolean;
    strictEvents: boolean;
    /** Disposers de los effects de binding por nodo (ADR-0033 pool
     *  estructural): reciclar una fila re-renderiza el IR del item nuevo
     *  sobre los ids vivos — antes hay que matar SOLO las suscripciones
     *  (las views y scopes sobreviven). Wrappers idempotentes: el teardown
     *  real del scope no los dispara dos veces. */
    bindDisposes: Map<number, Array<() => void>>;
    /** Remap activo durante un render reciclado: ids del subárbol
     *  aparcado en orden DFS — renderNode toma el id de la cola y omite
     *  create-node/insert-child/trackChild/scope (la estructura nativa
     *  ya existe; solo se re-emiten bindings y eventos). */
    remapIds: number[] | undefined;
    remapPos: number;
    /** ADR-0054 — cap "native-list" negociada por el host. */
    nativeList: boolean;
    /** ADR-0123 — cap "skia" negociada por el host. */
    skia: boolean;
    /** ADR-0054 — payload de entrega (JSON) que se estampa en cada
     *  attach-event emitido durante el render de una fila template:
     *  `{"key": "<itemKey>"}` — el host lo mergea en `data` del envelope
     *  para que el handler compartido identifique el item bindeado. */
    rowEventPayload: string | undefined;
    /** ADR-0148 — sink vivo de posiciones (ver ReconcilerOptions). */
    scrollPositions: Record<string, number> | undefined;
    /** ADR-0148 — tracker por scroller: feeds de listas virtuales
     *  descendientes + handler `scroll` de la app a reenviar. El host
     *  guarda UN handler por (id, evento) — el tracker es ese attach y
     *  todos los consumidores cuelgan del bucket. */
    scrollTrack: Map<number, {
        nodeId?: string;
        feeds: Array<Signal<{ y: number; vh: number; ty?: number }>>;
        listeners: Array<(p: {
            y: number; x: number; vh: number; vw: number; ch: number; cw: number; ty?: number;
        }) => void>;
        appFn: ((e?: unknown) => void) | undefined;
    }>;
    /** ADR-0149 — caja del foco recordado (ver ReconcilerOptions). */
    focusState: { nodeId?: string } | undefined;
    /** ADR-0149 — tracker por nodo enfocable nombrado: reenvío al
     *  handler `focus` de la app. Mismo motivo que scrollTrack. */
    focusTrack: Map<number, {
        nodeId: string;
        appFn: ((e?: unknown) => void) | undefined;
    }>;
    /** ADR-0149 — id numérico del último nodo enfocado (solo sesión). */
    focusedNum: number | undefined;
}

// Driver de worklets inyectado por animations/ (ADR-0025) — reconciler
// no puede importar Capa 6. El prop `animate={{worklet, timing}}` no
// cruza el wire: un Worklet no es JSON-serializable; el reconciler lo
// conduce localmente y lo ata al ciclo de vida del nodo.
export type WorkletDriverFn = (
    wk: unknown, timing?: unknown,
) => { cancel(): void; finished?: Promise<void> } | undefined;
let workletDriver: WorkletDriverFn | undefined;
export function setWorkletDriver(d: WorkletDriverFn | undefined): void {
    workletDriver = d;
}

const isWorkletAnimate = (v: unknown): v is { worklet: unknown; timing?: unknown } =>
    typeof v === "object" && v !== null &&
    typeof (v as { worklet?: unknown }).worklet === "object" &&
    (v as { worklet: { __isWorklet?: boolean } }).worklet.__isWorklet === true;

/** Scope del nodo — existe siempre tras renderNode (R1.1). */
function scopeOf(ctx: ReconcilerContext, nodeId: number): Scope {
    return ctx.nodeScope.get(nodeId) ?? ctx.rootScope;
}

/**
 * ADR-0148 — tracker de scroll por scroller nombrado: persiste la `y`
 * lógica en ctx.scrollPositions[nodeId] (snapshot la serializa por
 * entry), alimenta las señales `feed` de listas virtuales que cuelgan
 * de él y reenvía el envelope al handler `scroll` de la app. Un solo
 * attach por (id,"scroll") — el host retiene un único handler.
 */
function ensureScrollHub(
    ctx: ReconcilerContext,
    id: number,
    nodeId?: string,
    appScroll?: { handler: string },
) {
    let bucket = ctx.scrollTrack.get(id);
    const handlers = ctx.handlers;
    if (bucket) {
        if (nodeId !== undefined && bucket.nodeId === undefined) bucket.nodeId = nodeId;
        if (appScroll && handlers && !bucket.appFn) {
            bucket.appFn = handlers[appScroll.handler];
        }
        return bucket;
    }
    if (!handlers) return undefined;
    bucket = {
        nodeId,
        feeds: [],
        listeners: [],
        appFn: appScroll ? handlers[appScroll.handler] : undefined,
    };
    const hname = `__elur_sct:${id}`;
    handlers[hname] = (e?: unknown) => {
        const env = (typeof e === "string" ? JSON.parse(e) : e) as {
            data?: {
                y?: number; x?: number; vh?: number; vw?: number;
                ch?: number; cw?: number; ty?: number;
            };
        } | undefined;
        const p = (env && env.data) ?? (env as {
            y?: number; x?: number; vh?: number; vw?: number;
            ch?: number; cw?: number; ty?: number;
        } | undefined);
        const y = p?.y ?? 0;
        const x = p?.x ?? 0;
        const vh = p?.vh ?? 0;
        const vw = p?.vw ?? 0;
        const ch = p?.ch ?? 0;
        const cw = p?.cw ?? 0;
        if (bucket!.nodeId !== undefined && ctx.scrollPositions) {
            ctx.scrollPositions[bucket!.nodeId] = y;
        }
        for (const f of bucket!.feeds) {
            f.value = { y, vh, ty: p?.ty };
        }
        for (const l of bucket!.listeners) {
            l({ y, x, vh, vw, ch, cw, ty: p?.ty });
        }
        bucket!.appFn?.(env);
    };
    ctx.emit({
        op: "attach-event", id, event: "scroll",
        handler: hname, class: "continuous",
    });
    ctx.scrollTrack.set(id, bucket);
    addDispose(ctx, id, () => {
        ctx.emit({ op: "detach-event", id, event: "scroll" });
        delete handlers[hname];
        ctx.scrollTrack.delete(id);
    });
    return bucket;
}

function installScrollTracker(
    ctx: ReconcilerContext,
    id: number,
    nodeId: string,
    appScroll: { handler: string } | undefined,
): void {
    if (!ctx.scrollPositions) return;
    ensureScrollHub(ctx, id, nodeId, appScroll);
}

/**
 * ADR-0148 — restore: si el mapa vivo del entry guarda posición para
 * este scroller se emite `scrollTop` por update-props y la clave se
 * consume — un recreate posterior parte de 0 hasta el próximo scroll
 * real (el tracker la reescribirá desde el primer evento).
 */
function emitScrollRestore(
    ctx: ReconcilerContext, id: number, nodeId: string | undefined,
): void {
    const positions = ctx.scrollPositions;
    if (!positions || nodeId === undefined) return;
    const y = positions[nodeId];
    if (y === undefined) return;
    delete positions[nodeId];
    if (y !== 0) {
        ctx.emit({ op: "update-props", id, changedProps: { scrollTop: y } });
    }
}

/** ADR-0149 — tipos enfocables por defecto en ambas plataformas: el
 *  tracker solo se instala donde un `focus` real puede dispararse. */
const FOCUSABLE_TYPES = new Set(["button", "text-input", "switch", "slider"]);

/**
 * ADR-0149 — memoria del foco por entry: tracker interno sobre el
 * evento `focus` de nodos con `id` de autoría que pueden recibirlo.
 * El host retiene un solo handler por (id,"focus") — slot `first` del
 * par focus/blur de Android — así que el tracker posee el attach y
 * reenvía el envelope al handler de la app, igual que el de scroll.
 * El `id` de autoría viaja al snapshot; `focusedNum` guarda el id
 * numérico para re-enfocar tras detach/attach (pop-back, ADR-0075).
 */
function installFocusTracker(
    ctx: ReconcilerContext,
    id: number,
    nodeId: string,
    appFocus: { handler: string } | undefined,
): void {
    const handlers = ctx.handlers;
    const state = ctx.focusState;
    if (!handlers || !state) return;
    const bucket = {
        nodeId,
        appFn: appFocus ? handlers[appFocus.handler] : undefined,
    };
    const hname = `__elur_foc:${id}`;
    handlers[hname] = (e?: unknown) => {
        const env = typeof e === "string" ? JSON.parse(e) : e;
        state.nodeId = bucket.nodeId;
        ctx.focusedNum = id;
        bucket.appFn?.(env);
    };
    ctx.emit({ op: "attach-event", id, event: "focus", handler: hname });
    ctx.focusTrack.set(id, bucket);
    addDispose(ctx, id, () => {
        ctx.emit({ op: "detach-event", id, event: "focus" });
        delete handlers[hname];
        ctx.focusTrack.delete(id);
        if (ctx.focusedNum === id) ctx.focusedNum = undefined;
    });
}

/**
 * ADR-0149 — restore del foco persistido: si el slot del entry guarda
 * este `id` de autoría se emite `focused:true` por update-semantics
 * (el host mueve foco de entrada + foco a11y) y la clave se consume.
 */
function emitFocusRestore(
    ctx: ReconcilerContext, id: number, nodeId: string | undefined,
): void {
    const state = ctx.focusState;
    if (!state || nodeId === undefined || state.nodeId !== nodeId) return;
    state.nodeId = undefined;
    ctx.focusedNum = id;
    ctx.emit({ op: "update-semantics", id, semantics: { focused: true } });
}

/** Registra un dispose en el scope del nodo que lo creó (R1.1). */
function addDispose(ctx: ReconcilerContext, nodeId: number, d: () => void): void {
    scopeOf(ctx, nodeId).addDispose(d);
}

/** Registra el dispose de un effect de binding: va al scope del nodo
 *  (teardown normal) y además a `bindDisposes` — el pool estructural
 *  (ADR-0033) mata solo las suscripciones al reciclar la fila, sin
 *  destruir views. El wrapper es idempotente para el teardown posterior. */
function trackBinding(ctx: ReconcilerContext, nodeId: number, d: () => void): void {
    let done = false;
    const wrapped = () => { if (!done) { done = true; d(); } };
    addDispose(ctx, nodeId, wrapped);
    let arr = ctx.bindDisposes.get(nodeId);
    if (!arr) ctx.bindDisposes.set(nodeId, (arr = []));
    arr.push(wrapped);
}

/** Punto único de emisión de update-style (ADR-0034): en modo estricto
 *  las claves fuera de STRICT_FLEXBOX_KEYS se eliminan con warn — una
 *  por clave por instancia (el set actúa de dedupe). */
function emitStyle(
    ctx: ReconcilerContext, id: number, style: Record<string, unknown>,
): void {
    if (ctx.strictStyles) {
        for (const key of Object.keys(style)) {
            const badKey = !STRICT_FLEXBOX_KEYS.has(key);
            // V14: también el VALOR — una dimensión "12em" o un enum
            // fuera del set portátil renderizaría en web y se ignoraría
            // en Android silenciosamente.
            const badValue = !badKey && !validateStyleValue(key, style[key]);
            if (badKey || badValue) {
                if (typeof console !== "undefined" && console.warn) {
                    console.warn(
                        `[elur] strictStyles: ${badKey
                            ? `clave '${key}' fuera del vocabulario`
                            : `valor '${style[key]}' no portable para '${key}'`
                        } — eliminada (nodo ${id})`,
                    );
                }
                delete style[key];
            }
        }
        if (Object.keys(style).length === 0) return;
    }
    ctx.emit({ op: "update-style", id, style: style as Style });
}

/** ADR-0127 — claves tipográficas que heredan los descendientes con
 *  texto. Los backends no implementan cascada (ADR-0003): el reconciler
 *  las emite en cada nodo de `TEXT_BEARING` que no las fija. La fuente
 *  única vive en src/style/textInherit.ts — la comparte el downleveler
 *  10→9 de sdui, que hornea esta misma semántica. */
export { TEXT_INHERITED_KEYS, TEXT_BEARING, expandFlex }
    from "../style/textInherit";
import { TEXT_INHERITED_KEYS, TEXT_BEARING, expandFlex }
    from "../style/textInherit";

/** ADR-0128 — defaults de rol (el estilo del autor gana por clave). La
 *  raíz de pantalla llena el shell; un scroll-view encoge bajo su
 *  contenido (CSS resuelve `min-height:auto` a 0 en contenedores de
 *  scroll, Yoga no). */
const SCREEN_ROOT_DEFAULTS: Record<string, unknown> = {
    flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0,
};
const SCROLL_VIEW_DEFAULTS: Record<string, unknown> = { flexShrink: 1, minHeight: 0 };

/** Estilo efectivo del nodo: defaults de rol < herencia de texto <
 *  estilo propio (con `flex` expandido). Registra además el estilo
 *  heredable que verán sus descendientes. */
function resolveStyle(
    node: IRNode, parentId: number | undefined, id: number, ctx: ReconcilerContext,
): Record<string, unknown> | undefined {
    const own = node.style ? expandFlex(node.style as Record<string, unknown>) : undefined;
    let defaults: Record<string, unknown> | undefined;
    if (parentId === undefined && ctx.screenRoot) {
        // Con tamaño propio explícito solo queda el clamp (shrink +
        // min 0 — lo que permite que el scroll interno encoja como en
        // CSS); sin él la raíz llena el shell.
        defaults = own && ("height" in own || "flexGrow" in own || "flexBasis" in own)
            ? SCROLL_VIEW_DEFAULTS
            : SCREEN_ROOT_DEFAULTS;
    } else if (node.type === "scroll-view") {
        defaults = SCROLL_VIEW_DEFAULTS;
    }
    const parentInh = parentId !== undefined ? ctx.inheritedText.get(parentId) : undefined;
    let inh = parentInh;
    if (own) {
        for (const k of TEXT_INHERITED_KEYS) {
            if (k in own) {
                if (inh === parentInh) inh = { ...parentInh };
                inh![k] = own[k];
            }
        }
    }
    if (inh) ctx.inheritedText.set(id, inh);
    const fromParent = TEXT_BEARING.has(node.type) ? parentInh : undefined;
    if (!own && !defaults && !fromParent) return undefined;
    return { ...defaults, ...fromParent, ...own };
}

/** Avisos strict de layout (docs §3.1/§3.16): patrones que en L1
 *  (flexShrink:0 por defecto) desbordan donde CSS encogía — el autor los
 *  ve en web antes de descubrirlos en el dispositivo. */
function warnLayoutSmells(
    parent: IRNode, child: IRNode, parentStyle: Record<string, unknown> | undefined,
): void {
    if (typeof console === "undefined" || typeof console.warn !== "function") return;
    // `row` como tipo ya implica flex-direction:row en los backends —
    // un style que lo contradiga (`flexDirection:"column"`) gana.
    const isRow = parentStyle?.flexDirection
        ? parentStyle.flexDirection === "row"
        : parent.type === "row";
    if (!isRow) return;
    const cs = child.style
        ? expandFlex(child.style as Record<string, unknown>)
        : undefined;
    if (parentStyle?.flexWrap === "wrap" && cs && "flexBasis" in cs && !("flexShrink" in cs)) {
        console.warn(
            `[elur] strict: hijo de row+wrap con flexBasis=${cs.flexBasis} ` +
            "sin flexShrink — con L1 no encoge; en Android desborda " +
            "(declare flexShrink o use `flex`)"
        );
    }
    const txt = typeof child.text === "string" ? child.text : "";
    if (child.type === "text" && txt.length > 32 &&
        (!cs || !("flexShrink" in cs))) {
        console.warn(
            `[elur] strict: texto largo (${txt.length} chars) dentro de row ` +
            "sin flexShrink — con L1 desborda en vez de encoger"
        );
    }
}

/** Registra id como hijo de parentId (parent-link para detach). */
function trackChild(ctx: ReconcilerContext, parentId: number, id: number): void {
    ctx.nodeParents.set(id, parentId);
}

/**
 * Teardown por nodo, registrado en su propio scope: cancela worklets,
 * suelta handlers del registry, limpia bookkeeping y libera la clave
 * del idMap. El emit de delete-node NO va aquí — es decisión de
 * destroySubtree (dispose() del handle no emite ops).
 */
function teardownNode(id: number, ctx: ReconcilerContext): void {
    ctx.workletAnims.get(id)?.cancel();
    ctx.workletAnims.delete(id);
    ctx.inheritedText.delete(id);
    const hs = ctx.nodeHandlers.get(id);
    if (hs) {
        if (ctx.handlers) for (const h of hs) delete ctx.handlers[h];
        ctx.nodeHandlers.delete(id);
    }
    ctx.nodeParents.delete(id);
    ctx.listState.delete(id);
    ctx.bindDisposes.delete(id);
    const irKey = ctx.nodeIrIds.get(id);
    if (irKey !== undefined) {
        ctx.idMap.delete(irKey);
        ctx.nodeIrIds.delete(id);
    }
    ctx.nodeScope.delete(id);
}

/**
 * Destruye un subárbol en post-order: emit delete-node por cada nodo
 * (hijos primero) y dispone sus scopes — effects, handlers, worklets e
 * ids mueren con el nodo. El estado del modelo ya no existe para estos
 * nodos: esto es destroy, no detach (F01/ADR-0030).
 */
function destroySubtree(id: number, ctx: ReconcilerContext): void {
    const scope = ctx.nodeScope.get(id);
    if (!scope) return;
    for (const child of [...scope.childScopes]) {
        if (child.nodeId !== undefined) destroySubtree(child.nodeId, ctx);
    }
    ctx.emit({ op: "delete-node", id });
    scope.dispose();
}

// Funciones compartidas (antes duplicadas en web.ts y elurApp.js)

/** Extrae todos los nombres de signals que aparecen en un Binding. */
export function collectReferencedSignals(binding: Binding): string[] {
    if (binding.kind === "signal" || binding.kind === "computed") {
        return binding.signal ? [binding.signal] : [];
    }
    if (binding.kind === "template") {
        return (binding.expressions ?? [])
            .map((e: any) => e?.signal)
            .filter(Boolean) as string[];
    }
    return [];
}

/** Resuelve un Binding a string usando el valor actual de los signals. */
export function resolveText(
    text: string | { binding: Binding; initial: string } | undefined,
    signals: Record<string, Signal<unknown>>,
): string {
    if (typeof text === "string") return text;
    if (text && typeof text === "object") {
        const binding = text.binding;
        if (binding.kind === "signal" || binding.kind === "computed") {
            const sig = binding.signal ? signals[binding.signal] : undefined;
            return String(sig?.value ?? "");
        }
        if (binding.kind === "template") {
            let result = "";
            const parts = binding.parts ?? [];
            const exprs = binding.expressions ?? [];
            for (let i = 0; i < parts.length; i++) {
                result += parts[i];
                if (i < exprs.length) {
                    const name = (exprs[i] as any)?.signal;
                    const sig = name ? signals[name] : undefined;
                    result += String(sig?.value ?? "");
                }
            }
            return result;
        }
        return text.initial ?? "";
    }
    return "";
}

// Keyed list diff — A.6.4

interface ListDiffOp {
    type: "create" | "move" | "remove" | "noop";
    key: string;
    item?: any;
    newIndex: number;
    /** Posición viva en el array del host al momento de aplicar la op
     *  (ADR-0054: list-splice/list-move la necesitan — recomputarla con
     *  indexOf por op sería O(n²) en reversas). -1 en create. */
    oldIndex: number;
    oldId?: number;
}

/**
 * Diff de keys minimal — LIS + colocación por ancla (F04).
 *
 * Las keys que NO necesitan moverse son las de la subsecuencia creciente
 * más larga (LIS) de posiciones antiguas en el orden nuevo — su orden
 * relativo ya es el final. El resto se coloca explícitamente antes de su
 * ancla (la key ya procesada a la derecha), procesando newKeys de
 * derecha a izquierda. Rotación de N items → 1 move; el algoritmo
 * anterior movía cada posición desalineada (rotación → N-1 moves).
 *
 * Las posiciones se simulan sobre `cur` para que cada índice emitido sea
 * válido en el momento en que el host aplique la op (las ops se aplican
 * en orden de emisión). Keys duplicadas = identidad ambigua → error.
 */
// Treap implícito para la simulación del array del host (V06): rank,
// insert y remove por posición en O(log n). El array + rebuildPos por op
// anterior era O(n) por movimiento — O(n²) en reversas/rotaciones. El
// recorrido in-order del treap = orden actual de los hijos en el host.
// Prioridades deterministas por contador — Math.random no forma parte de
// la superficie de APIs declarada para el runtime embebido (R3.4).

interface TreapNode {
    key: string;
    pri: number;
    size: number;
    l: TreapNode | undefined;
    r: TreapNode | undefined;
    p: TreapNode | undefined;
}

function treapSize(n: TreapNode | undefined): number { return n?.size ?? 0; }
function treapPull(n: TreapNode): void {
    n.size = 1 + treapSize(n.l) + treapSize(n.r);
}
function treapSetL(n: TreapNode, c: TreapNode | undefined): void {
    n.l = c; if (c) c.p = n;
}
function treapSetR(n: TreapNode, c: TreapNode | undefined): void {
    n.r = c; if (c) c.p = n;
}

/** Prioridad pseudoaleatoria determinista (SplitMix sobre contador). */
function makePriGen(): () => number {
    let s = 0;
    return () => {
        let x = (s += 0x9e3779b9) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x21f0aaad) >>> 0;
        x = Math.imul(x ^ (x >>> 15), 0x735a2d97) >>> 0;
        return (x ^ (x >>> 15)) >>> 0;
    };
}

/** Merge por prioridad; todo-a precede a todo-b en in-order. El root
 *  devuelto sale con p=undefined (los callers fijan el padre real). */
function treapMerge(a: TreapNode | undefined, b: TreapNode | undefined): TreapNode | undefined {
    let r: TreapNode | undefined;
    if (!a) r = b;
    else if (!b) r = a;
    else if (a.pri <= b.pri) {
        treapSetR(a, treapMerge(a.r, b));
        treapPull(a);
        r = a;
    } else {
        treapSetL(b, treapMerge(a, b.l));
        treapPull(b);
        r = b;
    }
    if (r) r.p = undefined;
    return r;
}

/** Split por tamaño: [primeros k en in-order, resto]. */
function treapSplit(
    n: TreapNode | undefined, k: number,
): [TreapNode | undefined, TreapNode | undefined] {
    if (!n) return [undefined, undefined];
    if (treapSize(n.l) >= k) {
        const [a, b] = treapSplit(n.l, k);
        treapSetL(n, b);
        treapPull(n);
        n.p = undefined;
        if (a) a.p = undefined;
        return [a, n];
    }
    const [a, b] = treapSplit(n.r, k - treapSize(n.l) - 1);
    treapSetR(n, a);
    treapPull(n);
    n.p = undefined;
    if (b) b.p = undefined;
    return [n, b];
}

/** Posición in-order del nodo (0-based) — O(log n) por punteros a padre. */
function treapRank(n: TreapNode): number {
    let r = treapSize(n.l);
    while (n.p) {
        if (n.p.r === n) r += treapSize(n.p.l) + 1;
        n = n.p;
    }
    return r;
}

/** Inserta el nodo en la posición in-order `idx`; devuelve la raíz. */
function treapInsert(
    root: TreapNode | undefined, n: TreapNode, idx: number,
): TreapNode | undefined {
    const [a, b] = treapSplit(root, idx);
    return treapMerge(treapMerge(a, n), b);
}

/** Quita el nodo del árbol (merge de sus hijos en su lugar); devuelve raíz.
 *  El nodo sale como hoja detachada: `size=1` es obligatorio — conservar el
 *  tamaño del subárbol viejo inflaba los pull de los ancestros al reinsertar
 *  y `treapRank` dejaba de representar el array real (U02). */
function treapRemove(n: TreapNode): TreapNode | undefined {
    const m = treapMerge(n.l, n.r);
    const p = n.p;
    n.l = n.r = n.p = undefined;
    n.size = 1;
    if (m) m.p = p;
    if (!p) return m;
    if (p.l === n) p.l = m; else p.r = m;
    let a: TreapNode = p;
    while (a.p) { treapPull(a); a = a.p; }
    treapPull(a);
    return a;
}

function diffKeyed(
    oldKeys: string[],
    newKeys: string[],
    items: any[],
): ListDiffOp[] {
    const ops: ListDiffOp[] = [];

    const newSet = new Set<string>();
    for (const k of newKeys) {
        if (!newSet.add(k)) {
            throw new Error(`[elur] duplicate key "${k}" in keyed list`);
        }
    }
    const oldPos = new Map<string, number>();
    oldKeys.forEach((k, i) => oldPos.set(k, i));

    // Removes primero: se resuelven por id, sin índice. El treap simula el
    // array del host = keys viejas que sobreviven, en su orden actual.
    let root: TreapNode | undefined;
    let size = 0;
    const nodeOf = new Map<string, TreapNode>();
    const nextPri = makePriGen();
    let removed = 0;
    for (const k of oldKeys) {
        if (newSet.has(k)) {
            const n: TreapNode = {
                key: k, pri: nextPri(), size: 1,
                l: undefined, r: undefined, p: undefined,
            };
            nodeOf.set(k, n);
            root = treapMerge(root, n);
            size++;
        } else {
            // Se emiten en orden ascendente de posición: el índice vivo
            // del k-ésimo remove es su posición vieja menos los removes
            // ya aplicados.
            ops.push({
                type: "remove", key: k, newIndex: -1,
                oldIndex: (oldPos.get(k) ?? 0) - removed++
            });
        }
    }

    // LIS sobre las posiciones antiguas de las keys nuevas presentes
    // (los creates tienen -1 y nunca son estables).
    const stable = new Set(lisIndices(newKeys.map((k) => oldPos.get(k) ?? -1)));

    for (let i = newKeys.length - 1; i >= 0; i--) {
        const key = newKeys[i];
        // Ancla = key ya colocada a la derecha (i+1). Su posición actual
        // es donde va el elemento procesado.
        const anchor = i + 1 < newKeys.length
            ? nodeOf.get(newKeys[i + 1])
            : undefined;
        const anchorRank = anchor ? treapRank(anchor) : size;
        const node = nodeOf.get(key);

        if (!node) {
            // Item nuevo — create + insert antes del ancla.
            const n: TreapNode = {
                key, pri: nextPri(), size: 1,
                l: undefined, r: undefined, p: undefined,
            };
            nodeOf.set(key, n);
            root = treapInsert(root, n, anchorRank);
            size++;
            ops.push({
                type: "create", key, item: items[i], newIndex: anchorRank,
                oldIndex: -1
            });
            continue;
        }

        // Ya justo antes del ancla (o último sin ancla) → posición
        // relativa correcta, ninguna op necesaria.
        if (treapRank(node) === anchorRank - 1) continue;
        // Estable (LIS): su orden relativo ya es el final — confiar.
        if (stable.has(i)) continue;

        // Move: extraer y reinsertar antes del ancla. El índice emitido
        // es el rank del ancla tras la extracción.
        const from = treapRank(node);
        root = treapRemove(node);
        size--;
        const target = anchor ? treapRank(anchor) : size;
        root = treapInsert(root, node, target);
        size++;
        ops.push({ type: "move", key, newIndex: target, oldIndex: from });
    }

    return ops;
}

/**
 * Índices de la subsecuencia estrictamente creciente más larga de
 * `seq` (las entradas -1 — items nuevos — se ignoran). Patience sort
 * con reconstrucción de padres. O(n log n).
 */
function lisIndices(seq: number[]): number[] {
    const tails: number[] = [];      // tails[l] = índice en seq del final del mejor LIS de largo l+1
    const prev = new Int32Array(seq.length).fill(-1);
    for (let i = 0; i < seq.length; i++) {
        const v = seq[i];
        if (v < 0) continue;
        // binary search: primer l con seq[tails[l]] >= v
        let lo = 0, hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (seq[tails[mid]] < v) lo = mid + 1; else hi = mid;
        }
        if (lo > 0) prev[i] = tails[lo - 1];
        tails[lo] = i;
    }
    const out: number[] = [];
    for (let i = tails.length - 1, cur = tails[tails.length - 1]; i >= 0; i--, cur = prev[cur]) {
        out[i] = cur;
    }
    return out;
}

/** Igualdad superficial de items para decidir refresh vs recreate en
 *  factory-mode (V05): campos por `===`; un campo Signal se compara por
 *  valor desenvuelto (el item nuevo puede traer un signal equivalente).
 *  ADR-0060: las lecturas son `peek()` — esta función corre dentro del
 *  effect estructural y un `.value` suscribiría el diff del array a cada
 *  signal de campo (un like re-diferenciaría la lista entera). */
/** Lectura sin suscripción compatible con `Computed` perezoso de core v4:
 *  `untrack(() => s.value)` evalúa/refresca el computed frío sin crear arista. */
function peekSignal<T>(s: Signal<T>): T {
    return untrack(() => s.value);
}

function sameShallowItem(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const ka = Object.keys(a as object);
    const kb = Object.keys(b as object);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
        const va = (a as Record<string, unknown>)[k];
        const vb = (b as Record<string, unknown>)[k];
        if (va === vb) continue;
        const ua = isSignal(va) ? peekSignal(va as Signal<unknown>) : va;
        const ub = isSignal(vb) ? peekSignal(vb as Signal<unknown>) : vb;
        if (ua !== ub) return false;
    }
    return true;
}

/** Copia los campos de un item nuevo a los signals de la fila (F04).
 *  Un signal en el item aporta su valor actual; la fila conserva SU
 *  signal — la suscripción viva del binding no se reemplaza. */
function refreshRowFields(
    fields: Record<string, Signal<unknown>> | undefined,
    newItem: unknown,
): void {
    if (!fields || !newItem || typeof newItem !== "object") return;
    for (const [field, sig] of Object.entries(fields)) {
        const v = (newItem as Record<string, unknown>)[field];
        sig.value = isSignal(v) ? v.value : v;
    }
}

/**
 * CONTRATO F04/R5.2 — keys duplicadas son error de programación: la
 * identidad keyed exige unicidad. Política determinista: gana la
 * PRIMERA ocurrencia, las siguientes se descartan del render y se
 * reportan vía `console.warn` una vez por pasada de diff (guarded —
 * en motores sin console no-op). Se valida en render inicial y en cada
 * update, sobre el array completo (no incremental) para que una key
 * reinsertada tras ser removida no cuente como duplicada.
 */
function dedupeKeys(items: any[], keys: string[]): { items: any[]; keys: string[] } {
    const seen = new Set<string>();
    const dups: string[] = [];
    const outItems: any[] = [];
    const outKeys: string[] = [];
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (seen.has(k)) {
            if (dups.indexOf(k) === -1) dups.push(k);
            continue;
        }
        seen.add(k);
        outItems.push(items[i]);
        outKeys.push(k);
    }
    if (dups.length && typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn(`[elur] keys duplicadas en lista keyed (primera ocurrencia gana): ${dups.join(", ")}`);
    }
    return { items: outItems, keys: outKeys };
}

/** Renderiza una lista keyed: render inicial + suscripción reactiva con diff. */
/**
 * Ventana virtual (ADR-0033): rango [start, end) de filas a materializar
 * dado el feed {y, vh} en unidades lógicas. Pura y DOM-free — cubierta
 * por unit + parity tests. Con vh=0 (viewport aún no reportado) la
 * ventana inicial es [0, overscan) — el primer reporte la expande.
 */
export function virtualWindow(
    count: number, y: number, vh: number, rowH: number, overscan: number,
): { start: number; end: number } {
    const start = Math.min(count, Math.max(0, Math.floor(y / rowH) - overscan));
    const end = Math.min(count, Math.max(start, Math.ceil((y + vh) / rowH) + overscan));
    return { start, end };
}

function renderList(node: IRNode, listId: number, ctx: ReconcilerContext) {
    const listDef = node.list!;
    const itemsBinding = listDef.items;
    const keyFnName = listDef.keyFn;
    // ADR-0037: renderItem puede ser id de factory — el closure vive en
    // options.factories (el IR solo lleva el id → serializable).
    const rt = listDef.renderItem;
    const renderItemTemplate =
        typeof rt === "string" ? ctx.factories[rt] : rt;
    if (!renderItemTemplate) {
        // Factory id sin closure registrado = bug de composición (el IR
        // llegó sin su registry). Fallar temprano — una lista vacía
        // silenciosa es más difícil de diagnosticar que el throw (V05).
        throw new Error(
            `[elur] list.renderItem '${String(rt)}' sin factory ` +
            `registrada (options.factories)`);
    }

    // Obtener el signal de items
    let itemsSignal: Signal<any[]> | undefined;
    if (itemsBinding.kind === "signal" || itemsBinding.kind === "computed") {
        itemsSignal = ctx.signals[itemsBinding.signal!] as Signal<any[]> | undefined;
    }
    if (!itemsSignal) return;

    const keyFn = ctx.keyFns[keyFnName] ?? ((item: any) => String(item.id ?? item.key ?? item));

    // ADR-0056 — dos ejes ortogonales. `renderPolicy` elige la superficie
    // (views del SO vs Skia); `list.materialization` elige el propietario
    // de la ventana (widget host vs ventana+pool JS). El widget host solo
    // existe sobre views con filas template: la variante Skia sería la cap
    // "canvas-list", aún inexistente — `custom`+`host` degrada igual que
    // `custom` solo. `materialization:"js"` sobre superficie `native` es
    // válido: vistas nativas materializadas por la ventana JS.
    const policy = node.renderPolicy ?? "auto";
    const materialization = listDef.materialization ?? "auto";
    const templateRows = typeof renderItemTemplate !== "function";
    // U06 (ADR-0061): la plantilla debe ser elegible para el perfil de
    // fila del host — bindings de entorno, tipos, eventos y layout que
    // el inflador nativo no expresa causan pérdida silenciosa de
    // features en JS→nativo. `ineligible` lleva el motivo.
    const ineligible = templateRows
        ? nativeListEligibility(renderItemTemplate, ctx.signals)
        : null;
    const hostOk = policy !== "custom" && templateRows
        && !ineligible && ctx.nativeList;
    if (materialization !== "js" && hostOk) {
        renderListNative(
            node, listId, renderItemTemplate, itemsSignal, keyFn,
            listDef.virtual, ctx,
        );
        return;
    }
    if (typeof console !== "undefined" && console.warn) {
        const reason = !ctx.nativeList
            ? "cap 'native-list' en el host"
            : !templateRows
                ? "filas template (factory no es serializable como datos)"
                : ineligible
                    ? `plantilla inelegible (${ineligible})`
                    : "cap 'canvas-list' (lista Skia inexistente en este host)";
        if (materialization === "host") {
            console.warn(
                `[elur] list.materialization='host' sin ${reason}` +
                " — fallback al path JS",
            );
        } else if (materialization === "auto" && ineligible
            && policy !== "custom") {
            // En 'auto' la ausencia de cap es rutinaria (silenciosa);
            // una plantilla inelegible es pérdida real de feature —
            // siempre con motivo (U06).
            console.warn(
                `[elur] lista nativa no usada: ${reason} — fallback al path JS`,
            );
        }
    }
    if (policy === "custom" && typeof console !== "undefined" && console.warn) {
        console.warn(
            "[elur] renderPolicy='custom' exige el renderer Skia (100 %), ausente" +
            " en este host — degradando al path JS (no es un modo equivalente)",
        );
    }

    // Pool LRU de filas removidas (ADR-0031/R1.5): solo en template-mode.
    // Una fila aparcada conserva scope (effects, handlers, estado local)
    // y su elemento backend — reaparecer la key la re-adjunta intacta.
    // Al desbordar poolSize se destruye la menos reciente (postorder).
    const poolSize = Math.max(0, listDef.poolSize ?? 0);
    const pool = new Map<string, {
        id: number;
        item: unknown;
        fields?: Record<string, Signal<unknown>>;
        struct?: RowStruct;
    }>();

    // Ventana virtual (ADR-0033): solo se materializan las filas del
    // rango [start, end) derivado del feed de scroll {y, vh} en unidades
    // lógicas. El reconciler emite la geometría de cada fila (absolute +
    // top = index*rowHeight) y el height total del contenedor lista.
    const virt = listDef.virtual;
    // ADR-0128: la lista no virtual no genera caja — sus filas participan
    // del flex del padre (gap, wrap, align) como si fueran hijas directas.
    // Excepción: una lista con props/eventos de eje propio (horizontal,
    // inverted, columns, paging, refreshing, offsets, scroll/refresh/
    // endReached) ES una caja/scroller — `contents` le quitaría el rect
    // y el host no tendría viewport propio (Linux swappea el fixed a
    // GtkScrolledWindow; el div web con overflow ya es caja).
    const listProps = node.props ?? {};
    const listEvents = node.events ?? {};
    const needsBox = listProps.horizontal !== undefined ||
        listProps.inverted !== undefined || listProps.columns !== undefined ||
        listProps.paging !== undefined || listProps.refreshing !== undefined ||
        listProps.scrollTop !== undefined || listProps.scrollLeft !== undefined ||
        listEvents.scroll !== undefined || listEvents.refresh !== undefined ||
        listEvents.endReached !== undefined;
    if (!virt && !needsBox && !(node.style && "display" in node.style)) {
        emitStyle(ctx, listId, { display: "contents" });
    }
    const rowH = virt ? Math.max(1, virt.rowHeight) : 0;
    const overscan = virt ? Math.max(0, virt.overscan ?? 4) : 0;
    let feedSig: Signal<{ y: number; vh: number; ty?: number }> | undefined;
    if (virt) {
        const sb = virt.scroll;
        if (sb && (sb.kind === "signal" || sb.kind === "computed")) {
            feedSig = ctx.signals[sb.signal] as
                Signal<{ y: number; vh: number; ty?: number }> | undefined;
            if (!feedSig && typeof console !== "undefined" && console.warn) {
                console.warn(
                    `[elur] list.virtual.scroll: signal '${sb.signal}' no resuelta — auto-wire`,
                );
            }
        }
        if (!feedSig) {
            // Auto-wire: feed interno alimentado por el evento "scroll"
            // del scroll-view ancestro (payload {y, vh} normalizado por
            // el backend; string JSON en el carril nativo).
            feedSig = signal({ y: 0, vh: 0 });
            const scrollerId = ctx.scrollerStack[ctx.scrollerStack.length - 1];
            if (scrollerId !== undefined && ctx.handlers) {
                const bucket = ensureScrollHub(ctx, scrollerId);
                if (bucket) {
                    const feed = feedSig;
                    bucket.feeds.push(feed);
                    addDispose(ctx, listId, () => {
                        const i = bucket.feeds.indexOf(feed);
                        if (i >= 0) bucket.feeds.splice(i, 1);
                    });
                }
            }
        }
    }
    // key → último top emitido; lista → último height emitido (evita
    // update-style redundantes en cada pasada del diff).
    const keyTop = new Map<string, number>();
    let lastHeight = -1;
    const emitWindowGeometry = (keys: string[], wStart: number, total: number) => {
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const top = (wStart + i) * rowH;
            if (keyTop.get(key) === top) continue;
            keyTop.set(key, top);
            const rid = keyToId.get(key);
            if (rid !== undefined) {
                emitStyle(ctx, rid, {
                    position: "absolute", top, left: 0,
                    right: 0, height: rowH,
                });
            }
        }
        const h = total * rowH;
        if (h !== lastHeight) {
            lastHeight = h;
            emitStyle(ctx, listId, { height: h });
        }
    };

    // Estado inicial de la lista (keys validadas — F04/R5.2). En modo
    // virtual el estado es la VISTA (slice de la ventana), no el array.
    const initialRaw = (itemsSignal.value as any[]) ?? [];
    let winStart0 = 0;
    let initialView = initialRaw;
    if (virt) {
        const f = feedSig!.value;
        const w = virtualWindow(initialRaw.length, f.y, f.vh, rowH, overscan);
        winStart0 = w.start;
        initialView = initialRaw.slice(w.start, w.end);
    }
    const initial = dedupeKeys(initialView, initialView.map(keyFn));
    const initialItems = initial.items;
    const initialKeys = initial.keys;
    const keyToId = new Map<string, number>();
    // key → {item, signals por campo} — para refrescar datos cuando la
    // key sobrevive con otro objeto (F04). Solo template-mode; las filas
    // factory cierran sobre su item en closures — misma key no refresca.
    const keyToItem = new Map<string, {
        item: unknown;
        fields?: Record<string, Signal<unknown>>;
        struct?: RowStruct;
    }>();

    const state = { keys: initialKeys, keyToId };
    ctx.listState.set(listId, state);

    // Render inicial: crear un nodo por cada item
    for (let i = 0; i < initialItems.length; i++) {
        const item = initialItems[i];
        const key = initialKeys[i];
        const itemTempId = ++ctx.listItemCounter;
        // renderListItem retorna el ID real asignado por toId()
        const rendered = renderListItem(renderItemTemplate, itemTempId, listId, i, item, ctx, undefined, key);
        keyToId.set(key, rendered.id);
        keyToItem.set(key, { item, fields: rendered.fields, struct: rendered.struct });
        trackChild(ctx, listId, rendered.id);
    }
    if (virt) emitWindowGeometry(initialKeys, winStart0, initialRaw.length);

    // Fling-prefetch (ADR-0033): en una ráfaga de scroll rápido, un
    // re-window por evento es trabajo garantizado-obsoleto — para cuando
    // las ops aplican, el viewport ya pasó de largo, y el backlog deja
    // la lista en blanco segundos. En su lugar se aplica UNA ventana cada
    // ~150ms hacia la posición PREDICHA (y + velocidad·lookahead) — las
    // filas se materializan delante del scroll físico, mismo truco que el
    // prefetch de RecyclerView por velocidad. Aplica al instante en el
    // primer evento con delta pequeño (settle), tras un hueco temporal
    // (salto aislado/programático) o al tocar un borde. El host re-reporta
    // la y final ~120ms tras el último movimiento (scroll-settle watchdog)
    // → el estado no puede quedar stale aunque el stream muera de golpe.
    // `lastMoveAt` solo cuenta eventos con movimiento — el run inicial
    // del effect (dy=0) no debe marcar "stream" al primer write real.
    // DOM-free: sin timers — el guard usa solo deltas y Date.now.
    let lastFeedY = feedSig?.value.y ?? 0;
    let lastMoveAt = 0;
    let lastApplyAt = 0;
    let velocity = 0;

    // Suscripción reactiva: cuando el signal cambia, hacer diff
    const dispose = effect(() => {
        const rawItems = (itemsSignal!.value as any[]) ?? [];
        let wStart = 0;
        let view = rawItems;
        if (virt) {
            const f = feedSig!.value;
            const nowMs = Date.now();
            const dy = f.y - lastFeedY;
            const ady = Math.abs(dy);
            const streaming = lastMoveAt !== 0 && nowMs - lastMoveAt < 120;
            if (ady > 1) {
                velocity = dy / Math.max(1, nowMs - lastMoveAt);
                lastMoveAt = nowMs;
            }
            lastFeedY = f.y;
            const maxY = Math.max(0, rawItems.length * rowH - f.vh);
            const atEdge = f.y <= 0 || f.y >= maxY - rowH;
            const jump = Math.max(f.vh * 0.4, rowH * 4);
            let targetY = f.y;
            let targetVh = f.vh;
            // Overscan adaptativo (R5.4): solo en ráfaga (fling con ty
            // o drag rápido continuo) — un salto aislado aplica la
            // ventana exacta con el overscan base. El extra cubre el
            // borde trasero y una reversa del gesto sin commit
            // intermedio: la mitad de las filas/100ms, acotado a +6.
            let ovBoost = 0;
            const ty = f.ty;
            if (
                ty !== undefined && ty >= 0 && !atEdge &&
                Math.abs(ty - f.y) > jump && nowMs - lastApplyAt >= 60
            ) {
                // Fling con destino EXACTO (ElurScrollView replica el
                // OverScroller del gesto): cubrir el path [y → ty+vh].
                // Si excede el presupuesto (4×vh) la ventana es una
                // alfombra rodante ANCLADA EN LA POSICIÓN ACTUAL — el
                // tramo sin materializar queda por delante del dedo pero
                // el borde visible nunca queda desnudo (anclar al destino
                // desmontaba la región que el usuario estaba viendo).
                const lo = Math.min(f.y, ty);
                const hi = Math.max(f.y + f.vh, ty + f.vh);
                // Presupuesto 2.5×vh (~29 filas/commit): un salto mayor
                // concentra tanto diff en un solo commit que el hilo JS se
                // bloquea más que lo que dura el propio fling.
                const maxSpan = f.vh * 2.5;
                if (hi - lo <= maxSpan) {
                    targetY = lo;
                    targetVh = hi - lo;
                } else if (ty > f.y) {
                    targetY = f.y;
                    targetVh = maxSpan;
                } else {
                    targetY = f.y + f.vh - maxSpan;
                    targetVh = maxSpan;
                }
                ovBoost = Math.min(
                    6, Math.round(Math.abs(velocity) * 50 / rowH));
            } else if (streaming && !atEdge && ady > jump) {
                // Drag rápido (sin fling → sin ty): aplicar como mucho una
                // ventana cada 100ms cubriendo el rango CONTINUO
                // viewport→predicho (lead por velocidad, cap 2.5×vh).
                if (nowMs - lastApplyAt < 100) return;
                const cap = f.vh * 2.5;
                const lead = Math.max(-cap, Math.min(cap, velocity * 120));
                targetY = Math.min(f.y, f.y + lead);
                targetVh = Math.abs(lead) + f.vh;
                ovBoost = Math.min(
                    6, Math.round(Math.abs(velocity) * 50 / rowH));
            }
            lastApplyAt = nowMs;
            const w = virtualWindow(
                rawItems.length, targetY, targetVh, rowH,
                overscan + ovBoost);
            wStart = w.start;
            view = rawItems.slice(w.start, w.end);
        }
        const deduped = dedupeKeys(view, view.map(keyFn));
        const newItems = deduped.items;
        const newKeys = deduped.keys;
        const oldKeys = state.keys;
        const oldSet = new Set(oldKeys);

        const diffOps = diffKeyed(oldKeys, newKeys, newItems);

        for (const op of diffOps) {
            if (op.type === "create") {
                const parked = pool.get(op.key);
                if (parked) {
                    // Reattach (R1.5): la key reaparece — re-adjuntar la
                    // instancia viva (scope, handlers y estado conservados)
                    // y refrescar sus campos desde el nuevo item.
                    pool.delete(op.key);
                    state.keyToId.set(op.key, parked.id);
                    keyToItem.set(op.key, { item: op.item, fields: parked.fields, struct: parked.struct });
                    ctx.emit({ op: "insert-child", parentId: listId, childId: parked.id, index: op.newIndex });
                    refreshRowFields(parked.fields, op.item);
                } else {
                    // Pool estructural (ADR-0033): la key no reaparece —
                    // se vende la fila aparcada más reciente con struct
                    // capturada y el item nuevo se renderiza SOBRE sus
                    // views (rebind: update-ops + nuevas suscripciones,
                    // cero inflación nativa). Es el mecanismo de FlashList
                    // adaptado al diff keyed: en un salto de ventana el
                    // costo por fila cae de ~8 creates+inflation a ~rebind.
                    let candKey: string | undefined;
                    let cand: { id: number; item: unknown; struct?: RowStruct } | undefined;
                    if (pool.size) {
                        const pk = Array.from(pool.keys());
                        for (let i = pk.length - 1; i >= 0; i--) {
                            const e = pool.get(pk[i])!;
                            if (e.struct) { candKey = pk[i]; cand = e; break; }
                        }
                    }
                    const itemTempId = ++ctx.listItemCounter;
                    const rendered = renderListItem(
                        renderItemTemplate, itemTempId, listId, op.newIndex,
                        op.item, ctx, cand?.struct, op.key);
                    if (cand && rendered.recycled) {
                        pool.delete(candKey!);
                        state.keyToId.set(op.key, cand.id);
                        keyToItem.set(op.key, {
                            item: op.item, fields: rendered.fields,
                            struct: cand.struct,
                        });
                    } else {
                        if (cand) {
                            // Estructura incompatible — la aparcada no sirve.
                            pool.delete(candKey!);
                            destroySubtree(cand.id, ctx);
                        }
                        state.keyToId.set(op.key, rendered.id);
                        keyToItem.set(op.key, {
                            item: op.item, fields: rendered.fields,
                            struct: rendered.struct,
                        });
                        trackChild(ctx, listId, rendered.id);
                    }
                }
            } else if (op.type === "remove") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "remove-child", parentId: listId, childId: itemId });
                    keyTop.delete(op.key);
                    const rec = keyToItem.get(op.key);
                    // Aparcar: template-mode conserva fields (rebind por
                    // nombre); cualquier fila con struct capturada es
                    // reutilizable estructuralmente para OTRO item (V05
                    // resuelto por el rebind: handlers y signals se
                    // re-renderizan contra el item nuevo, no queda
                    // closure vieja).
                    if (poolSize > 0 && rec && (rec.fields || rec.struct)) {
                        // Aparcar (detach ya emitido arriba). Reinsertar en
                        // el Map mantiene el orden LRU = último uso.
                        pool.set(op.key, { id: itemId, item: rec.item, fields: rec.fields, struct: rec.struct });
                        keyToItem.delete(op.key);
                        state.keyToId.delete(op.key);
                        if (pool.size > poolSize) {
                            const evictKey = pool.keys().next().value as string;
                            const evicted = pool.get(evictKey)!;
                            pool.delete(evictKey);
                            // Expulsada del pool → destroy completo (F01).
                            destroySubtree(evicted.id, ctx);
                        }
                    } else {
                        state.keyToId.delete(op.key);
                        keyToItem.delete(op.key);
                        // El item salió del modelo: destruir su subárbol —
                        // effects, handlers, worklets e ids (F01).
                        destroySubtree(itemId, ctx);
                    }
                }
            } else if (op.type === "move") {
                const itemId = state.keyToId.get(op.key);
                if (itemId !== undefined) {
                    ctx.emit({ op: "move-child", parentId: listId, childId: itemId, index: op.newIndex });
                }
            }
            // noop: no hacer nada
        }

        // Refresh por key (F04): misma key + objeto distinto → copiar los
        // valores nuevos a los signals de la fila — conserva identidad,
        // handlers y estado local (foco) sin recrear el subárbol.
        for (let i = 0; i < newKeys.length; i++) {
            const key = newKeys[i];
            if (!oldSet.has(key)) continue;            // recién creado/reattach
            const rec = keyToItem.get(key);
            const newItem = newItems[i];
            if (!rec || rec.item === newItem) continue;
            const prevItem = rec.item;
            rec.item = newItem;
            if (rec.fields) {
                refreshRowFields(rec.fields, newItem);
            } else if (!sameShallowItem(prevItem, newItem)) {
                // Factory-mode (V05): la fila cerró sobre el item viejo
                // en sus closures — no hay signals por campo que
                // refrescar. Objeto con contenido distinto = dominio
                // distinto: recrear la fila en su posición (delete
                // postorder + create + insert en i, ya colocada por el
                // diff). Contenido igual → conservar la fila intacta.
                const oldId = state.keyToId.get(key);
                if (oldId !== undefined) {
                    ctx.emit({ op: "remove-child", parentId: listId, childId: oldId });
                    destroySubtree(oldId, ctx);
                }
                const itemTempId = ++ctx.listItemCounter;
                const rendered = renderListItem(
                    renderItemTemplate, itemTempId, listId, i, newItem, ctx,
                    undefined, key);
                state.keyToId.set(key, rendered.id);
                keyToItem.set(key, { item: newItem, fields: rendered.fields, struct: rendered.struct });
                trackChild(ctx, listId, rendered.id);
                keyTop.delete(key);   // geometría virtual → reemitir
            }
        }

        if (virt) emitWindowGeometry(newKeys, wStart, rawItems.length);
        state.keys = newKeys;
    });
    addDispose(ctx, listId, dispose);
}

/** ADR-0060 (U05) — campos del item que la plantilla puede leer: signals
 *  referenciados por bindings de style/props/text (`{kind:"signal"|
 *  "computed", signal:F}` y expresiones de `kind:"template"`). Solo estos
 *  campos se serializan al host y solo sus signals se observan — un campo
 *  no ligado (p.ej. `id` usado por keyFn) nunca viaja ni suscribe. */
function collectTemplateFields(t: IRNode, out?: Set<string>): Set<string> {
    const acc = out ?? new Set<string>();
    const take = (v: unknown) => {
        if (v && typeof v === "object") {
            const k = (v as { kind?: string }).kind;
            const s = (v as { signal?: unknown }).signal;
            if ((k === "signal" || k === "computed") && typeof s === "string") {
                acc.add(s);
            }
        }
    };
    if (t.style) for (const v of Object.values(t.style)) take(v);
    if (t.props) for (const v of Object.values(t.props)) take(v);
    const tx = t.text;
    if (tx && typeof tx === "object" && "binding" in tx) {
        const b = (tx as { binding: Binding }).binding;
        if (b.kind === "template") {
            // Las expresiones son {signal} sin `kind` — siempre dinámicas.
            for (const e of b.expressions) acc.add(e.signal);
        } else {
            take(b);
        }
    }
    for (const c of t.children ?? []) collectTemplateFields(c, acc);
    return acc;
}

/** ADR-0060 — diff de campos requeridos entre dos versiones de un item:
 *  `fields` = valores nuevos/cambiados (signals desenvueltos por peek —
 *  lectura no rastreada), `removed` = campos requeridos presentes antes
 *  y ausentes ahora. `undefined` si nada relevante cambió. */
function diffTemplateFields(
    prev: unknown,
    next: unknown,
    required: Set<string>,
): { fields: Record<string, unknown>; removed: string[] } | undefined {
    const p = (prev && typeof prev === "object" ? prev : {}) as Record<string, unknown>;
    const n = (next && typeof next === "object" ? next : {}) as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    const removed: string[] = [];
    for (const f of required) {
        const hasN = f in n;
        const nv = hasN ? n[f] : undefined;
        const pv = p[f];
        const uv = isSignal(nv) ? peekSignal(nv as Signal<unknown>) : nv;
        const up = isSignal(pv) ? peekSignal(pv as Signal<unknown>) : pv;
        if (!hasN) {
            if (f in p) removed.push(f);
        } else if (uv !== up) {
            fields[f] = uv;
        }
    }
    return removed.length || Object.keys(fields).length ? { fields, removed } : undefined;
}

/** ADR-0061 (U06) — perfil de fila nativa: tipos que el inflador del
 *  host puede construir (los demás — list anidada, scroll-view, canvas,
 *  text-input, platform-view, desconocidos — perderían función o
 *  listeners en silencio). */
const NATIVE_ROW_TYPES: ReadonlySet<string> = new Set([
    "column", "row", "text", "image", "button", "switch", "slider",
]);

/** Keys estructurales de STRICT_FLEXBOX que el mini-flex NO expresa:
 *  min/max, direction/wrap, shrink/basis, gaps por eje, posición y
 *  zIndex — pasarían a ignorarse en silencio. El resto del vocabulario
 *  (color, fondo, fuente, bordes, opacity, transforms, display,
 *  overflow…) es visual: viaja por `applyRowStyles`, el mismo aplicador
 *  que update-style del path JS — igual resultado, no es inelegibilidad.
 *  (U14: la regla original rechazaba cualquier key fuera del mini-flex,
 *  lo que hacía inelegible toda fila realista con estilo visual — el
 *  carril "nativo" del A/B caía a JS sin que el intent lo delatara.) */
const NATIVE_ROW_UNSUPPORTED_KEYS: ReadonlySet<string> = new Set([
    "minWidth", "maxWidth", "minHeight", "maxHeight",
    "flexDirection", "flexWrap", "flexShrink", "flexBasis",
    "rowGap", "columnGap",
    "position", "top", "right", "bottom", "left", "zIndex",
]);

/** Keys de dimensión que el mini-flex expresa (LinearLayout + params):
 *  width/height, flexGrow→weight, gap, margins y paddings con override
 *  longhand (ADR-0066) — justify/align además por gravity/spacers.
 *  Solo números (px lógicos) o bindings son expresables; "%"/"auto"
 *  declarados inelegibles (U12). justify/align no entran aquí: sus
 *  valores son keywords válidas, no dimensiones. */
const NATIVE_ROW_DIM_KEYS: ReadonlySet<string> = new Set([
    "width", "height", "flexGrow", "gap",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
]);

/** ADR-0061 (U06) — elegibilidad de la plantilla para el path nativo.
 *  Devuelve el primer motivo de inelegibilidad, o `null`. Reglas:
 *  - tipo de nodo dentro del perfil de fila del host;
 *  - eventos cableables en fila: `press` universal, `change`→switch,
 *    `input`→slider (cualquier otro moriría en silencio);
 *  - bindings a signals de entorno (`ctx.signals`): el host solo
 *    recibe campos del item — un `theme` global funcionaría en JS y
 *    quedaría congelado en nativo;
 *  - keys de layout STRICT_FLEXBOX que el mini-flex no expresa. */
function nativeListEligibility(
    t: IRNode,
    env: Record<string, Signal<unknown>> | undefined,
): string | null {
    if (!NATIVE_ROW_TYPES.has(t.type)) {
        return `tipo '${t.type}' no soportado en fila nativa`;
    }
    if (t.events) {
        for (const name of Object.keys(t.events)) {
            const ok = name === "press"
                || (name === "change" && t.type === "switch")
                || (name === "input" && t.type === "slider");
            if (!ok) {
                return `evento '${name}' sobre '${t.type}' sin listener en fila nativa`;
            }
        }
    }
    const envBind = (v: unknown): string | null => {
        if (v && typeof v === "object") {
            const k = (v as { kind?: string }).kind;
            const s = (v as { signal?: unknown }).signal;
            if ((k === "signal" || k === "computed")
                && typeof s === "string" && env && s in env) {
                return `binding '${s}' es de entorno — el host solo ve campos del item`;
            }
        }
        return null;
    };
    if (t.style) {
        for (const [k, v] of Object.entries(t.style)) {
            if (NATIVE_ROW_UNSUPPORTED_KEYS.has(k)) {
                return `style '${k}' no expresable en el mini-flex de fila nativa`;
            }
            // U12: el mini-flex solo expresa dimensiones numéricas —
            // "50%"/"auto" en una dimensión llegarían como string y
            // caerían a un default silencioso. Se declara inelegible →
            // fallback JS con Yoga. justify/align SÍ son strings
            // legítimos (keywords), no dimensiones.
            if (NATIVE_ROW_DIM_KEYS.has(k)
                && v !== null && typeof v !== "number"
                && !(v && typeof v === "object"
                    && "kind" in (v as Record<string, unknown>))) {
                return `style '${k}' con valor no numérico — el mini-flex no expresa %/auto`;
            }
            const r = envBind(v);
            if (r) return r;
        }
    }
    if (t.props) {
        for (const v of Object.values(t.props)) {
            const r = envBind(v);
            if (r) return r;
        }
    }
    const tx = t.text;
    if (tx && typeof tx === "object" && "binding" in tx) {
        const b = (tx as { binding: Binding }).binding;
        if (b.kind === "template") {
            for (const e of b.expressions) {
                if (env && e.signal in env) {
                    return `binding '${e.signal}' es de entorno — el host solo ve campos del item`;
                }
            }
        } else {
            const r = envBind(b);
            if (r) return r;
        }
    }
    for (const c of t.children ?? []) {
        const r = nativeListEligibility(c, env);
        if (r) return r;
    }
    return null;
}

/** ADR-0054 — path nativo de `list`: el host (cap "native-list") posee
 *  ventana, recycle y bind; el reconciler emite la plantilla de fila una
 *  vez y luego solo datos a nivel item. Las mutaciones del array viajan
 *  como splice/move calculados por el MISMO diffKeyed que el path JS —
 *  semántica keyed idéntica en ambos backends.
 *  ADR-0060 (U05): los updates son PATCHES por key — un `effect` por item
 *  lee solo los campos que la plantilla bindea; el runtime deduplica por
 *  batch (N campos en una transacción → un solo `list-update` con todos
 *  los cambiados) y el patch nunca serializa campos intactos.
 *  `curKeys` es el estado espejo del array del adapter del host; las
 *  posiciones llegan en `op.oldIndex`/`newIndex` desde el treap de
 *  diffKeyed (válidas en el orden de emisión — sin indexOf por op). */
function renderListNative(
    node: IRNode,
    listId: number,
    template: IRNode,
    itemsSignal: Signal<any[]>,
    keyFn: (item: any) => string,
    virt: { rowHeight: number; overscan?: number; scroll?: Binding } | undefined,
    ctx: ReconcilerContext,
) {
    const rowH = virt ? Math.max(1, virt.rowHeight) : 0;
    ctx.emit({ op: "set-list-template", id: listId, template, rowHeight: rowH });
    // ADR-0148: el widget nativo ES el scroller — la posición persistida
    // llega tras la plantilla (el host resuelve posición+offset por
    // rowHeight; un restore sin template no tiene geometría).
    emitScrollRestore(ctx, listId, node.id);

    // El widget nativo ES el contenedor scrolleable — reporta el mismo
    // payload {y, vh, ty?} que el scroll-view del path JS. `data` llega
    // en el envelope (ADR-0047); se tolera también el objeto crudo.
    // ADR-0087 §scroll — scroll-worklet declarativo: el reconciler solo
    // registra el par (listId, worklet); el UIThreadRunner lo consume
    // como spec kind:"scroll" si el host tiene la cap. El dispose del
    // binding cubre el destroy del nodo (las lists no se reciclan).
    const fx = node.list?.scrollFx;
    if (fx) {
        uiScrollAdd(listId, fx as never);
        addDispose(ctx, listId, () => uiScrollDrop(listId));
    }
    // ADR-0087 §bind — row-worklet evaluado en el onBindViewHolder
    // nativo: mismo canal de registro que scrollFx; el runner lo emite
    // como spec kind:"bind".
    const rfx = node.list?.rowFx;
    if (rfx) {
        uiBindWkAdd(listId, rfx as never);
        addDispose(ctx, listId, () => uiBindWkDrop(listId));
    }

    const sb = virt?.scroll;
    if (sb && (sb.kind === "signal" || sb.kind === "computed") && ctx.handlers) {
        const target = ctx.signals[sb.signal] as
            Signal<{ y: number; vh: number; ty?: number }> | undefined;
        if (target) {
            const bucket = ctx.scrollTrack.get(listId);
            if (bucket) {
                // ADR-0148: el tracker del nodo lista ya posee el attach
                // — la signal se alimenta desde el bucket compartido.
                bucket.feeds.push(target);
                addDispose(ctx, listId, () => {
                    const i = bucket.feeds.indexOf(target);
                    if (i >= 0) bucket.feeds.splice(i, 1);
                });
            } else {
                // El nodo lista ES la scroller en modo nativo: si la app
                // también ligó `events.scroll` al nodo, el attach interno lo
                // sobrescribe en el host (un solo handler por id+evento) —
                // el handler interno reenvía el mismo envelope a la app.
                const appScroll = node.events?.["scroll"];
                const appFn = appScroll ? ctx.handlers[appScroll.handler] : undefined;
                const hname = `__elur_vscroll:${listId}`;
                ctx.handlers[hname] = (e?: unknown) => {
                    const env = (typeof e === "string" ? JSON.parse(e) : e) as
                        { data?: { y?: number; vh?: number; ty?: number } } | undefined;
                    const d = (env && env.data) ??
                        (env as { y?: number; vh?: number; ty?: number } | undefined);
                    target.value = { y: d?.y ?? 0, vh: d?.vh ?? 0, ty: d?.ty };
                    appFn?.(env);
                };
                ctx.emit({
                    op: "attach-event", id: listId, event: "scroll",
                    handler: hname, class: "continuous",
                });
                addDispose(ctx, listId, () => {
                    ctx.emit({ op: "detach-event", id: listId, event: "scroll" });
                    if (ctx.handlers) delete ctx.handlers[hname];
                });
            }
        }
    }

    // Solo los campos que la plantilla puede leer viajan al host y se
    // observan — un campo no ligado no se serializa ni suscribe (U05).
    const required = collectTemplateFields(template);
    const toItem = (item: any, key: string): NativeListItem => {
        const fields: Record<string, unknown> = {};
        if (item && typeof item === "object") {
            for (const fk of required) {
                const fv = (item as Record<string, unknown>)[fk];
                // peek, no .value: toItem corre dentro del effect de items
                // — un .value suscribiría el diff completo a cada signal
                // de campo (un like re-diferenciaría el array entero).
                if (fv !== undefined) {
                    fields[fk] = isSignal(fv) ? peekSignal(fv as Signal<unknown>) : fv;
                }
            }
        }
        return { key, fields };
    };

    const itemsByKey = new Map<string, any>();
    const fieldSubs = new Map<string, Array<() => void>>();
    // ADR-0060: UN effect por key sobre los signals requeridos. El
    // runtime deduplica suscripciones por batch — N campos escritos en
    // una transacción producen UN `list-update` con el patch exacto.
    // `last` recuerda lo enviado: el patch lleva solo lo que cambió.
    const subFields = (key: string, item: any) => {
        const deps: Array<[string, Signal<unknown>]> = [];
        if (item && typeof item === "object") {
            for (const f of required) {
                const v = (item as Record<string, unknown>)[f];
                if (isSignal(v)) deps.push([f, v as Signal<unknown>]);
            }
        }
        if (!deps.length) return;
        const last = new Map<string, unknown>();
        for (const [f, s] of deps) last.set(f, peekSignal(s));
        let first = true;
        const dispose = effect(() => {
            const patch: Record<string, unknown> = {};
            for (const [f, s] of deps) {
                const v = s.value;   // lectura rastreada — suscribe
                if (!Object.is(v, last.get(f))) {
                    patch[f] = v;
                    last.set(f, v);
                }
            }
            if (first) { first = false; return; }
            if (Object.keys(patch).length) {
                ctx.emit({ op: "list-update", id: listId, key, fields: patch });
            }
        });
        fieldSubs.set(key, [dispose]);
    };
    const unsubFields = (key: string) => {
        const ds = fieldSubs.get(key);
        if (ds) { for (const d of ds) d(); fieldSubs.delete(key); }
    };

    const initRaw = (itemsSignal.value as any[]) ?? [];
    const init = dedupeKeys(initRaw, initRaw.map(keyFn));
    // Espejo del array del host para el diff — solo keys; las posiciones
    // de cada op llegan en oldIndex/newIndex (calculadas por el treap de
    // diffKeyed), así no hay indexOf lineal por mutación.
    let curKeys: string[] = [];
    for (let i = 0; i < init.keys.length; i++) {
        curKeys.push(init.keys[i]);
        itemsByKey.set(init.keys[i], init.items[i]);
        subFields(init.keys[i], init.items[i]);
    }
    ctx.emit({
        op: "set-list-items", id: listId,
        items: init.items.map((it, i) => toItem(it, init.keys[i])),
    });

    const dispose = effect(() => {
        const rawItems = (itemsSignal.value as any[]) ?? [];
        const deduped = dedupeKeys(rawItems, rawItems.map(keyFn));
        const prevItems = new Map(itemsByKey);
        const diffOps = diffKeyed(curKeys, deduped.keys, deduped.items);
        for (const op of diffOps) {
            if (op.type === "remove") {
                ctx.emit({
                    op: "list-splice", id: listId,
                    index: op.oldIndex, removeCount: 1,
                });
                itemsByKey.delete(op.key);
                unsubFields(op.key);
            } else if (op.type === "create") {
                itemsByKey.set(op.key, op.item);
                subFields(op.key, op.item);
                ctx.emit({
                    op: "list-splice", id: listId,
                    index: op.newIndex, removeCount: 0,
                    items: [toItem(op.item, op.key)],
                });
            } else if (op.type === "move") {
                ctx.emit({
                    op: "list-move", id: listId, from: op.oldIndex, to: op.newIndex,
                });
            }
        }
        // El array del host ya quedó transformado por las ops — el espejo
        // del próximo diff es deduped.keys (sin splice por op = O(n²)).
        curKeys = deduped.keys;
        // Refresh por key (F04): misma key con objeto distinto → patch
        // list-update de sus fields (ADR-0060: solo cambiados + removed
        // explícito); los subs se rearman por si el item nuevo trae
        // otros signals.
        for (let i = 0; i < deduped.keys.length; i++) {
            const key = deduped.keys[i];
            const prev = prevItems.get(key);
            const next = deduped.items[i];
            if (prev === undefined || prev === next) continue;
            itemsByKey.set(key, next);
            unsubFields(key);
            subFields(key, next);
            const patch = diffTemplateFields(prev, next, required);
            if (patch) {
                ctx.emit({
                    op: "list-update", id: listId, key,
                    fields: patch.fields, removed: patch.removed,
                });
            }
        }
    });
    addDispose(ctx, listId, dispose);
    addDispose(ctx, listId, () => {
        for (const key of [...fieldSubs.keys()]) unsubFields(key);
    });
}

/** Estructura capturada de una fila: ids nativos + firma por nodo en
 *  orden DFS. El pool estructural (ADR-0033) la usa para reciclar el
 *  subárbol de views de una fila detachada sobre un item distinto — el
 *  patrón de reciclaje por tipo de FlashList/RecyclerView adaptado al
 *  modelo keyed: las views no se recrean, solo se re-bindean signals y
 *  handlers.
 *  ADR-0057 (U03): la firma incluye TODAS las claves que el render aplica
 *  sobre la view — style, props, eventos y presencia de text. Reciclar
 *  exige firmas idénticas por posición: todo estado declarado se
 *  re-emite en el rebind y nada declarado puede quedar stale. Filas con
 *  la misma forma de tipos pero keys aplicadas distintas (A con
 *  `press`/`bg`, B sin ellos) no son compatibles: se destruyen, no se
 *  reciclan. El estado efímero (foco, selección, checked, scroll,
 *  animaciones) lo limpia la op `reset-node` emitida por nodo. */
type RowStruct = { ids: number[]; sigs: string[] };

/** Firma de un nodo para compatibilidad de reciclaje: tipo + keys que el
 *  render APLICA realmente. Un binding `{kind:"signal"}` cuyo signal no
 *  resuelve en `signals` no emite nada — no cuenta como aplicada (dos
 *  items con campos distintos producen firmas distintas aunque el IR
 *  del template sea el mismo). */
function rowNodeSig(node: IRNode, signals: Record<string, unknown>): string {
    const pick = (obj: Record<string, unknown> | undefined): string => {
        if (!obj) return "";
        const keys: string[] = [];
        for (const k of Object.keys(obj)) {
            const v = obj[k] as { kind?: string; signal?: string } | null;
            if (v && typeof v === "object" && v.kind === "signal") {
                if (v.signal && signals[v.signal] !== undefined) keys.push(k);
            } else {
                keys.push(k);
            }
        }
        return keys.sort().join(",");
    };
    return node.type +
        "|s:" + pick(node.style as Record<string, unknown> | undefined) +
        "|p:" + pick(node.props) +
        "|e:" + (node.events ? Object.keys(node.events).sort().join(",") : "") +
        (node.text !== undefined ? "|t" : "");
}

/** Firmas del subárbol IR en orden DFS preorder — mismo orden que los
 *  create-node emitidos por renderNode. Una `list` o `platform-view`
 *  dentro de la fila la hace no reciclable (devuelve false): la primera
 *  posee su propio estado de ventana y la segunda es un widget opaco. */
function collectRowSigs(
    node: IRNode, signals: Record<string, unknown>, out: string[],
): boolean {
    if (node.type === "list" || node.type === "platform-view") return false;
    out.push(rowNodeSig(node, signals));
    if (node.children) {
        for (const c of node.children) {
            if (!collectRowSigs(c, signals, out)) return false;
        }
    }
    return true;
}

/** Renderiza un item de lista. Dos modos (ADR-0014):
 *  - IRNode template: merge de itemSignals (campos → signals por nombre).
 *  - factory(item) → UIResult: cada fila renderiza su propio ui`` — sus
 *    signals se mergean al scope y sus handlers al registry compartido,
 *    así un @press de la fila cierra sobre el item real.
 *  Retorna el ID real del nodo raíz del item y, en template-mode, los
 *  signals por campo — el diff los usa para refrescar datos cuando la
 *  key sobrevive con otro objeto (F04).
 *  Con `recycle` (ADR-0033): si el IR del item nuevo tiene exactamente
 *  la misma estructura de tipos que la fila aparcada, el render se hace
 *  sobre sus ids vivos (remap — sin create-node/insert ni scopes nuevos)
 *  tras disponer sus effects de binding viejos; el resultado es un
 *  rebind, no una recreación. Estructura distinta → render normal y
 *  `recycled=false` para que el llamador destruya la aparcada. */
function renderListItem(
    template: IRNode | ListItemFactory,
    itemTempId: number,
    parentId: number,
    index: number,
    item: any,
    ctx: ReconcilerContext,
    recycle?: RowStruct,
    itemKey?: string,
): {
    id: number;
    fields?: Record<string, Signal<unknown>>;
    struct?: RowStruct;
    recycled: boolean;
} {
    const savedSignals = ctx.signals;
    const savedKeyFns = ctx.keyFns;
    const savedFactories = ctx.factories;

    let root: IRNode;
    let factoryHandlers: string[] | undefined;
    let itemFields: Record<string, Signal<unknown>> | undefined;
    let rowOwner: Owner | undefined;
    if (typeof template === "function") {
        rowOwner = new Owner();
        const result = runWithOwner(rowOwner, () => template(item));
        ctx.signals = { ...ctx.signals, ...result.signals };
        // Registries por fila con save/restore (como ctx.signals): un
        // repeat() anidado dentro de la fila resuelve SUS factories y
        // keyFns aquí, sin contaminar el scope de las demás filas (V05).
        if (result.keyFns) ctx.keyFns = { ...ctx.keyFns, ...result.keyFns };
        if (result.factories) ctx.factories = { ...ctx.factories, ...result.factories };
        if (ctx.handlers) {
            factoryHandlers = Object.keys(result.handlers);
            Object.assign(ctx.handlers, result.handlers);
        }
        root = result.document.root;
    } else {
        // itemSignals: campos del item → signals REALES por nombre (F04 —
        // antes eran {value} falsos: no eran reactivos y no se podían
        // refrescar). Un signal del propio item pasa directo — sus
        // updates por campo fluyen a la fila.
        itemFields = {};
        if (item && typeof item === "object") {
            for (const [key, value] of Object.entries(item)) {
                itemFields[key] = isSignal(value)
                    ? (value as Signal<unknown>)
                    : signal(value);
            }
        }
        ctx.signals = { ...ctx.signals, ...itemFields };
        root = template;
    }

    // Decisión de reciclaje (ADR-0057): la fila aparcada sirve solo si
    // la firma por nodo — tipo + keys que el render aplica — coincide
    // EXACTAMENTE. Todo lo declarado se re-emite en el rebind, así nada
    // puede quedar stale. Misma forma de tipos con keys distintas (A con
    // press/bg → B sin ellos) no es compatible: destroy, no recycle.
    // Una list/platform-view dentro de la fila la hace no reciclable.
    const newSigs: string[] = [];
    const shapeOk = collectRowSigs(root, ctx.signals, newSigs);
    let remapIds: number[] | undefined;
    if (recycle && shapeOk && newSigs.length === recycle.sigs.length) {
        let same = true;
        for (let i = 0; i < newSigs.length; i++) {
            if (newSigs[i] !== recycle.sigs[i]) { same = false; break; }
        }
        if (same) remapIds = recycle.ids;
    }

    let struct: RowStruct | undefined;
    let actualId: number;
    const rootWithId: IRNode = { ...root, id: root.id ?? `item-${itemTempId}` };
    // ADR-0054: en template-mode los attach-event de la fila llevan la key
    // del item — el handler compartido la recibe en `data` del envelope.
    // Las filas factory cierran sobre el item en sus closures — sin stamp.
    const prevPayload = ctx.rowEventPayload;
    if (typeof template !== "function") {
        ctx.rowEventPayload = JSON.stringify({ key: itemKey ?? "" });
    }
    try {
        if (remapIds) {
            // Rebind: matar las suscripciones viejas (las views sobreviven),
            // luego re-renderizar sobre los mismos ids.
            for (const nid of remapIds) {
                const ds = ctx.bindDisposes.get(nid);
                if (ds) {
                    for (const d of ds) d();
                    ctx.bindDisposes.delete(nid);
                }
                const wa = ctx.workletAnims.get(nid);
                if (wa) { wa.cancel(); ctx.workletAnims.delete(nid); }
            }
            // ADR-0057 (U03): el estado efímero es por item, no por
            // holder — reset-node limpia foco/selección/checked/scroll/
            // animaciones antes de re-emitir los bindings del item nuevo.
            for (const nid of remapIds) ctx.emit({ op: "reset-node", id: nid });
            ctx.remapIds = remapIds;
            ctx.remapPos = 0;
            try {
                actualId = renderNode(rootWithId, parentId, index, ctx);
            } finally {
                ctx.remapIds = undefined;
                ctx.remapPos = 0;
            }
            // El único attach estructural: la raíz de la fila vuelve a la lista.
            ctx.emit({ op: "insert-child", parentId, childId: actualId, index });
            // Los handler names viejos del registry mueren — apuntaban a
            // closures del item anterior.
            const old = ctx.nodeHandlers.get(actualId);
            if (old && ctx.handlers) for (const n of old) delete ctx.handlers[n];
            struct = recycle;
        } else {
            // Captura de estructura para el pool: ids nativos en orden
            // DFS de create + firmas del IR (mismo orden preorder).
            const ids: number[] = [];
            const origEmit = ctx.emit;
            ctx.emit = (op) => {
                if (op.op === "create-node") ids.push(op.id);
                origEmit(op);
            };
            try {
                actualId = renderNode(rootWithId, parentId, index, ctx);
            } finally {
                ctx.emit = origEmit;
            }
            if (shapeOk && ids.length === newSigs.length && ids.length > 0) {
                struct = { ids, sigs: newSigs };
            }
        }
    } finally {
        ctx.rowEventPayload = prevPayload;
    }
    if (factoryHandlers?.length) ctx.nodeHandlers.set(actualId, factoryHandlers);
    if (rowOwner) {
        const ro = rowOwner;
        trackBinding(ctx, actualId, () => ro.dispose());
    }
    ctx.signals = savedSignals;
    ctx.keyFns = savedKeyFns;
    ctx.factories = savedFactories;
    return { id: actualId, fields: itemFields, struct, recycled: remapIds !== undefined };
}



// Render — walk del IR → emite ops del Display List

function renderNode(
    node: IRNode,
    parentId: number | undefined,
    index: number,
    ctx: ReconcilerContext,
): number {
    // Nodos sin id de autor: la key se deriva de un id reservado del
    // contador monotónico del mapa — nunca del size (R1.4, tras un
    // destroy el size decrece y la key colisionaría con una viva).
    // Con remap activo (pool estructural, ADR-0033) el id sale de la
    // cola del subárbol aparcado: ni create, ni scope, ni trackChild —
    // la view nativa ya existe; solo se re-emiten bindings y eventos.
    const remap = ctx.remapIds;
    let id: number;
    let irKey: string;
    if (remap) {
        id = remap[ctx.remapPos++];
        irKey = ctx.nodeIrIds.get(id) ?? `auto-${id}`;
    } else if (node.id) {
        irKey = ctx.idPrefix + node.id;
        id = toId(ctx.idMap, irKey);
    } else {
        id = allocId(ctx.idMap);
        irKey = `auto-${id}`;
        ctx.idMap.set(irKey, id);
    }
    if (!remap) ctx.nodeIrIds.set(id, irKey);

    // Scope del nodo (R1.1): hijo del scope del padre — el padre ya tiene
    // scope porque los hijos se renderizan tras esta línea en el padre.
    // Su teardown libera recursos por nodo al disponer (postorder).
    // En remap el scope ya vive (la fila aparcada conserva su ciclo).
    if (!remap) {
        const nodeScope = new Scope(
            parentId !== undefined ? scopeOf(ctx, parentId) : ctx.rootScope,
            id,
        );
        ctx.nodeScope.set(id, nodeScope);
        nodeScope.addDispose(() => teardownNode(id, ctx));
    }

    // platform-view resuelve módulo nativo por factory — op dedicada (ABI 14).
    // Selectores: los campos canónicos del schema son node.module/node.view
    // (F12 — un IR manual con ellos producía selectores vacíos porque solo
    // se leían de props). props.module/view queda como fallback: es donde
    // los deposita la interpolación de atributos de ui``.
    const isPlatformView = node.type === "platform-view";
    if (isPlatformView) {
        const { module: propModule, view: propView, ...rest } =
            (node.props ?? {}) as Record<string, unknown>;
        const module = node.module ?? propModule;
        const view = node.view ?? propView;
        // solo estáticos no-binding al create; el resto llega por update-*-props
        const statics = Object.fromEntries(
            Object.entries(rest).filter(([, v]) => !(v && typeof v === "object" && "kind" in v)),
        );
        if (!remap) ctx.emit({
            op: "create-platform-view", id,
            module: String(module ?? ""),
            view: String(view ?? ""),
            props: statics,
        });
    } else if (!remap) {
        // ADR-0129: un nodo con `list` se reporta como type "list" — sus
        // hijas las gestiona el diff keyed (display:contents si no es
        // virtual, absolutas si lo es), así que el tipo propio de layout
        // no se usa y el marcador es lo que distingue filas de lista
        // (content-visibility en web/SSR, contenedor sin clip en host).
        ctx.emit({ op: "create-node", id, type: node.list ? "list" : node.type });
    }

    // Track parent para detach e hijos para destroy en cascada
    if (parentId !== undefined && !remap) {
        trackChild(ctx, parentId, id);
    }

    // Estilo — valores con binding {kind:"signal"} → update-style
    // reactivo parcial por clave (mismo mecanismo que props, §ADR-0023
    // extiende la semántica: cualquier StyleKey puede ser reactiva).
    const nodeStyle = resolveStyle(node, parentId, id, ctx);
    if (nodeStyle) {
        const staticStyle: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(nodeStyle)) {
            const b = value as { kind?: string; signal?: string } | null;
            if (b && typeof b === "object" && b.kind === "signal" && b.signal) {
                const sig = ctx.signals[b.signal];
                if (sig) {
                    staticStyle[key] = sig.value;
                    const styleKey = key;
                    const nodeId = id;
                    // `ctx.signals` se restaura al scope padre al terminar el
                    // item de lista — el effect usa `sig` capturado, no el mapa.
                    const dispose = effect(() => {
                        sig.value; // suscribirse
                        emitStyle(ctx, nodeId, { [styleKey]: sig.value });
                    });
                    trackBinding(ctx, id, dispose);
                    // ADR-0087: clave compositor ligada a signal → elegible
                    // para writes del UIThreadRunner (directo a la View).
                    if (isUiStyleKey(key)) {
                        uiBindAdd(b.signal, nodeId, key);
                        const sigName = b.signal;
                        trackBinding(ctx, nodeId, () => {
                            uiBindDrop(sigName, nodeId, styleKey);
                        });
                    }
                }
            } else {
                staticStyle[key] = value;
            }
        }
        if (Object.keys(staticStyle).length > 0) {
            emitStyle(ctx, id, staticStyle);
        }
    }

    // ADR-0087 §gestures — drag-worklet declarativo sobre este nodo:
    // el reconciler solo registra el par (nodeId, worklet); el
    // UIThreadRunner lo consume como spec kind:"drag" si el host
    // tiene la cap uiWorklet. El dispose del scope cubre el destroy.
    // Va DESPUÉS del bloque de estilo: emitFeed recolecta los binds
    // compositor de las signals del worklet en el momento del registro
    // (emit síncrono vía uiGestureOnChange) — las del propio nodo solo
    // existen una vez procesado node.style.
    if (node.dragFx) {
        const dfx = node.dragFx;
        uiGestureAdd(id, dfx as never);
        addDispose(ctx, id, () => uiGestureDrop(id));
    }

    // Props (placeholder, value, etc.) — soporte para text-input y otros
    if (node.props) {
        const staticProps: Record<string, unknown> = {};
        // ADR-0108: claves del vocabulario semántico (src/ir/semantics.ts)
        // viajan por update-semantics, no por update-props — el backend
        // materializa a11y sin cribar el saco de props arbitrarias.
        const staticSemantics: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node.props)) {
            // module/view son selectores de factory, no props del view
            if (isPlatformView && (key === "module" || key === "view")) continue;
            // ADR-0179: `shortcut` viaja normalizado en el payload del
            // attach-event `shortcut` — no es estado del view.
            if (key === "shortcut") continue;
            if (key === "ref" && isNodeRef(value)) {
                const refObj = value;
                const nodeId = id;
                refObj._bind({ numericId: nodeId, emit: ctx.emit });
                addDispose(ctx, nodeId, () => refObj._bind(null));
                continue;
            }
            if (key === "safeArea" && value) {
                const edges = Array.isArray(value)
                    ? new Set(value.map(String))
                    : new Set(["top", "right", "bottom", "left"]);
                const nodeId = id;
                const disposeSafe = effect(() => {
                    const ins = windowInsets.value;
                    const patch: Record<string, unknown> = {};
                    if (edges.has("top")) patch.paddingTop = ins.top;
                    if (edges.has("right")) patch.paddingRight = ins.right;
                    if (edges.has("bottom")) patch.paddingBottom = ins.bottom;
                    if (edges.has("left")) patch.paddingLeft = ins.left;
                    emitStyle(ctx, nodeId, patch);
                });
                trackBinding(ctx, id, disposeSafe);
                continue;
            }
            if (key === "keyboardAvoiding" && value) {
                const nodeId = id;
                const disposeKb = effect(() => {
                    const ime = windowInsets.value.imeBottom;
                    emitStyle(ctx, nodeId, { paddingBottom: ime });
                });
                trackBinding(ctx, id, disposeKb);
                continue;
            }
            const semantic = !isPlatformView && isSemanticProp(key);
            const bucket = semantic ? staticSemantics : staticProps;
            // ADR-0086/R4.6: una prop fuera del vocabulario portátil o
            // no soportada en algún backend se elimina con warn — web la
            // aplicaría por passthrough DOM y Android la ignoraría en
            // silencio. Platform-views exentas: su vocabulario lo define
            // el módulo (ADR-0080), no la matriz portátil.
            if (ctx.strictProps && !isPlatformView && !isPortableProp(key) && !semantic) {
                if (typeof console !== "undefined" && console.warn) {
                    console.warn(
                        `[elur] strictProps: prop '${key}' no portable — eliminada (nodo ${id})`,
                    );
                }
                continue;
            }
            // ADR-0131: stateStyle admite solo claves visuales — en
            // strictStyles las de layout se eliminan con warn (un estado
            // nunca puede provocar re-layout, ni siquiera por bug).
            if (key === "stateStyle" && value && typeof value === "object" &&
                ctx.strictStyles) {
                const spec = value as Record<string, Record<string, unknown>>;
                for (const st of Object.keys(spec)) {
                    const sub = spec[st];
                    if (!sub || typeof sub !== "object") continue;
                    for (const sk of Object.keys(sub)) {
                        if (!STATE_STYLE_KEYS.has(sk)) {
                            if (typeof console !== "undefined" && console.warn) {
                                console.warn(
                                    `[elur] strictStyles: stateStyle.${st}.${sk} ` +
                                    `no es clave visual — eliminada (nodo ${id})`,
                                );
                            }
                            delete sub[sk];
                        }
                    }
                }
            }
            // Si es un binding, resolver al valor actual
            if (value && typeof value === "object" && "kind" in value) {
                const binding = value as any;
                if (binding.kind === "signal") {
                    const sig = ctx.signals[binding.signal];
                    if (sig) {
                        bucket[key] = sig.value;
                        // Suscripción reactiva — `sig` capturado (no el mapa:
                        // tras renderListItem el scope vuelve al padre).
                        const propKey = key;
                        const nodeId = id;
                        const dispose = effect(() => {
                            sig.value; // suscribirse
                            ctx.emit(isPlatformView
                                ? { op: "update-platform-view-props", id: nodeId, changedProps: { [propKey]: sig.value } }
                                : semantic
                                    ? { op: "update-semantics", id: nodeId, semantics: { [propKey]: sig.value } }
                                    : { op: "update-props", id: nodeId, changedProps: { [propKey]: sig.value } });
                        });
                        trackBinding(ctx, id, dispose);
                    }
                }
            } else if (key === "animate" && isWorkletAnimate(value)) {
                // ADR-0025: {worklet, timing} se conduce local con el
                // runner instalado; nunca se emite por update-props.
                const handle = workletDriver?.(value.worklet, value.timing);
                if (handle) {
                    // finished rechaza en cancel — el reconciler posee el
                    // handle, nadie más observa la promesa.
                    handle.finished?.catch(() => { });
                    ctx.workletAnims.set(id, handle);
                }
            } else if (key === "spans") {
                // ADR-0147: estructura de rangos validada aquí (orden,
                // anidación, claves de estilo). Los backends clampean al
                // texto vigente — puede ser binding más corto que los
                // rangos. null/[] = retirada explícita de la prop.
                const clean = validateTextSpans(value);
                if (clean) {
                    bucket[key] = clean;
                } else if (value == null ||
                    (Array.isArray(value) && value.length === 0)) {
                    bucket[key] = null;
                } else if (typeof console !== "undefined" && console.warn) {
                    console.warn(
                        `[elur] spans inválidos — prop descartada (nodo ${id})`,
                    );
                }
            } else {
                bucket[key] = value;
            }
        }
        if (Object.keys(staticProps).length > 0) {
            ctx.emit(isPlatformView
                ? { op: "update-platform-view-props", id, changedProps: staticProps }
                : { op: "update-props", id, changedProps: staticProps });
        }
        if (Object.keys(staticSemantics).length > 0) {
            ctx.emit({ op: "update-semantics", id, semantics: staticSemantics });
        }
        if (
            !isPlatformView &&
            (node.type === "scroll-view" || (node.type === "list" && !ctx.nativeList)) &&
            node.style?.flexDirection === undefined &&
            (node.props?.horizontal !== undefined || node.props?.inverted !== undefined)
        ) {
            const valOf = (raw: unknown): boolean => {
                if (raw && typeof raw === "object" && "kind" in raw) {
                    const b = raw as { kind: string; signal?: string };
                    if (b.kind === "signal" && b.signal) {
                        return Boolean(ctx.signals[b.signal]?.value);
                    }
                }
                return Boolean(raw);
            };
            const nodeId = id;
            const disposeAxis = effect(() => {
                const h = valOf(node.props?.horizontal);
                const inv = valOf(node.props?.inverted);
                emitStyle(ctx, nodeId, {
                    flexDirection: h
                        ? (inv ? "row-reverse" : "row")
                        : (inv ? "column-reverse" : "column"),
                });
            });
            trackBinding(ctx, id, disposeAxis);
        }
    }

    // ADR-0123 — `renderPolicy` declarado en un `canvas` viaja como prop
    // para que el host elija superficie (views | Skia raster). "custom"
    // sin cap `skia` degrada con warn — el prop no viaja y el host queda
    // en su impl views por defecto.
    if (!isPlatformView && node.type === "canvas" && node.renderPolicy !== undefined) {
        if (node.renderPolicy === "custom" && !ctx.skia) {
            if (typeof console !== "undefined" && console.warn) {
                console.warn(
                    "[elur] canvas renderPolicy='custom' sin cap skia — " +
                    "degrada a Platform Views",
                );
            }
        } else {
            ctx.emit({ op: "update-props", id, changedProps: { renderPolicy: node.renderPolicy } });
        }
    }

    // Texto: estático o reactivo
    if (typeof node.text === "string") {
        ctx.emit({ op: "update-text", id, value: node.text });
    } else if (node.text && typeof node.text === "object") {
        // Valor inicial (render pass)
        const initial = resolveText(node.text, ctx.signals);
        ctx.emit({ op: "update-text", id, value: initial });

        // Suscripción reactiva (update pass)
        // ADR-0002: el effect ejecuta síncrono y emite, pero NO flushea.
        // El flush es responsabilidad del llamador al final del walk.
        // `scope` captura el mapa activo al renderizar — en items de lista
        // `ctx.signals` vuelve al scope padre al terminar renderListItem y
        // el effect no encontraría las signals del item.
        //
        // UN solo effect por nodo de texto (F04): con M bindings se
        // creaban M effects y cada uno re-emitía el texto COMPLETO — un
        // batch() que cambiaba 2 signals producía 2 update-text idénticas.
        // El effect se suscribe a todas las signals referenciadas (batch
        // lo corre una vez por flush) y solo emite si el valor resuelto
        // cambió respecto al último emitido.
        const scope = ctx.signals;
        const referenced = collectReferencedSignals(node.text.binding);
        if (referenced.length > 0) {
            let last = initial;
            const dispose = effect(() => {
                for (const name of referenced) scope[name]?.value; // suscribirse
                const v = resolveText(node.text, scope);
                if (v !== last) {
                    last = v;
                    ctx.emit({ op: "update-text", id, value: v });
                }
            });
            trackBinding(ctx, id, dispose);
        }
    }

    // ADR-0148 — restore/tracking de scroll: scrolleable nombrado con
    // sink de posiciones → tracker interno (posee el attach "scroll";
    // el host guarda un solo handler por evento — el loop de abajo lo
    // salta y el tracker reenvía el envelope al handler de la app).
    // En remap (pool de filas) no hay scope nuevo — se omite.
    const isScrollable = node.type === "scroll-view" || node.type === "list";
    const trackedScroll = !remap && isScrollable && !!node.id &&
        !!ctx.scrollPositions && !!ctx.handlers;
    if (trackedScroll) {
        installScrollTracker(ctx, id, node.id!, node.events?.["scroll"]);
    }
    const endReachedBinding = !remap && isScrollable ? node.events?.["endReached"] : undefined;
    if (endReachedBinding && ctx.handlers) {
        const endFn = ctx.handlers[endReachedBinding.handler];
        if (typeof endFn === "function") {
            const readProp = (raw: unknown): unknown => {
                if (raw && typeof raw === "object" && "kind" in raw) {
                    const b = raw as { kind: string; signal?: string };
                    if (b.kind === "signal" && b.signal) {
                        return ctx.signals[b.signal]?.peek();
                    }
                }
                return raw;
            };
            const targetScrollerId =
                node.type === "list" && !ctx.nativeList && ctx.scrollerStack.length > 0
                    ? ctx.scrollerStack[ctx.scrollerStack.length - 1]
                    : id;
            const hub = ensureScrollHub(
                ctx,
                targetScrollerId,
                targetScrollerId === id ? node.id : undefined,
                targetScrollerId === id ? node.events?.["scroll"] : undefined,
            );
            if (hub) {
                let lastFiredContent = -1;
                const onScrollMetric = (p: {
                    y: number; x: number; vh: number; vw: number; ch: number; cw: number;
                }) => {
                    const horiz = Boolean(readProp(node.props?.["horizontal"]));
                    const rawThr = Number(readProp(node.props?.["endReachedThreshold"]) ?? 0.8);
                    const thr = Number.isFinite(rawThr) && rawThr > 0 ? Math.min(1, rawThr) : 0.8;
                    const pos = horiz ? p.x : p.y;
                    const view = horiz ? p.vw : p.vh;
                    const content = horiz ? p.cw : p.ch;
                    if (content <= 0 || view <= 0) return;
                    const reached = pos + view >= content * thr;
                    if (reached) {
                        if (lastFiredContent !== content) {
                            lastFiredContent = content;
                            const dist = Math.max(0, content - (pos + view));
                            endFn(makeEnvelope("endReached", "user", {
                                y: pos, ch: content, distanceFromEnd: dist,
                            }, Date.now()));
                        }
                    } else {
                        lastFiredContent = -1;
                    }
                };
                hub.listeners.push(onScrollMetric);
                addDispose(ctx, id, () => {
                    const idx = hub.listeners.indexOf(onScrollMetric);
                    if (idx >= 0) hub.listeners.splice(idx, 1);
                });
            }
        }
    }

    // ADR-0149 — memoria del foco: solo nodos nombrados que pueden
    // recibirlo (interactivos, focusable/focused declarado, o handler
    // de la app). El tracker posee el attach "focus" — el loop de
    // abajo lo salta y el bucket reenvía el envelope.
    const trackedFocus = !remap && !!node.id && !!ctx.focusState &&
        !!ctx.handlers && (
            FOCUSABLE_TYPES.has(node.type) ||
            node.props?.["focusable"] !== undefined ||
            node.props?.["focused"] !== undefined ||
            node.events?.["focus"] !== undefined ||
            node.events?.["blur"] !== undefined
        );
    if (trackedFocus) {
        installFocusTracker(ctx, id, node.id!, node.events?.["focus"]);
    }

    // ADR-0149: restore del foco persistido — el nodo ya existe;
    // update-semantics post-create lo re-enfoca en el host.
    if (!remap) emitFocusRestore(ctx, id, node.id);

    // Eventos — ADR-0034: `class` viaja en la op (discrete/continuous) —
    // el host decide coalescing por clase, no por nombre de evento.
    if (node.events) {
        for (const [eventName, binding] of Object.entries(node.events)) {
            // ADR-0148: el tracker posee el attach "scroll" del nodo —
            // emitir también el de la app lo pisaría en el host.
            if (eventName === "scroll" && ctx.scrollTrack.has(id)) continue;
            // ADR-0149: mismo motivo para "focus" — el tracker lo posee.
            if (eventName === "focus" && ctx.focusTrack.has(id)) continue;
            // ADR-0086/R4.6: un attach-event fuera del vocabulario o no
            // soportado en algún backend se descarta con warn — emitirlo
            // registraría un handler que nunca dispara. Platform-views
            // exentas (eventos definidos por el módulo, ADR-0080 §13).
            if (ctx.strictEvents && !isPlatformView && !isPortableEvent(eventName)) {
                if (typeof console !== "undefined" && console.warn) {
                    console.warn(
                        `[elur] strictEvents: evento '${eventName}' no portable — attach descartado (nodo ${id})`,
                    );
                }
                continue;
            }
            // ADR-0054: dentro de una fila template, el attach lleva el
            // contexto del item — el host lo mergea en data del envelope
            // al despachar (la misma key viaja al handler).
            let payload = ctx.rowEventPayload;
            // ADR-0179: el combo de `shortcut` viaja canónico en el
            // payload — el host compara strings, no parsea combos. Solo
            // valor estático: un combo reactivo re-registraría atajos
            // globales por frame.
            if (eventName === "shortcut") {
                const combo = shortcutComboOf(node.props?.shortcut);
                if (combo === null) {
                    if (typeof console !== "undefined" && console.warn) {
                        console.warn(
                            `[elur] @shortcut sin prop shortcut válida — attach descartado (nodo ${id})`,
                        );
                    }
                    continue;
                }
                payload = mergePayload(payload, { combo });
            }
            ctx.emit({
                op: "attach-event", id, event: eventName,
                handler: binding.handler,
                class: binding.class ??
                    (EVENT_DEFAULT_CLASS as Record<string, "discrete" | "continuous">)[eventName] ??
                    "discrete",
                ...(payload !== undefined ? { payload } : {}),
            });
        }
    }

    // scroll-view entra a la pila de scrolleables (ADR-0033) mientras se
    // renderizan sus descendientes — una lista virtual lo consume para
    // auto-cablear su feed de scroll.
    const isScroller = node.type === "scroll-view";
    // ADR-0148: restore de la posición persistida (scrollTop post-create
    // — el backend la aplica tras el primer layout).
    if (isScroller && !remap) emitScrollRestore(ctx, id, node.id);
    if (isScroller) ctx.scrollerStack.push(id);

    // Lista keyed (A.6.4) — diff por key, no re-render de todo.
    // Una fila con lista anidada no es reciclable estructuralmente
    // (la suscripción interna pertenece al item viejo): el flag del
    // pool la excluye antes de llegar aquí — el guard es defensa.
    if (node.list && !remap) {
        renderList(node, id, ctx);
    }

    // Hijos (solo si no es lista — las listas manejan sus hijos via diff)
    if (node.children && !node.list) {
        for (let i = 0; i < node.children.length; i++) {
            warnLayoutSmells(node, node.children[i], nodeStyle);
            renderNode(node.children[i], id, i, ctx);
        }
    }

    if (isScroller) ctx.scrollerStack.pop();

    // insert-child al final (como en elurApp.js). En remap la jerarquía
    // interna ya está montada — el único insert lo emite el llamador
    // para la raíz de la fila.
    if (parentId !== undefined && !remap) {
        ctx.emit({ op: "insert-child", parentId, childId: id, index });
    }

    return id;
}

// Entry point

export function createReconciler(options: ReconcilerOptions): ReconcilerHandle {
    // Contrato A.4: irVersion siempre presente e == IR_VERSION. Un IR de
    // otra versión es ininterpretable — rechazo explícito, no best-effort.
    if (options.ir?.irVersion !== IR_VERSION) {
        throw new Error(
            `[elur] irVersion=${String(options.ir?.irVersion)} no soportada ` +
            `(runtime IR_VERSION=${IR_VERSION})`,
        );
    }
    const ctx: ReconcilerContext = {
        signals: options.signals,
        emit: options.emit,
        idMap: options.idMap ?? createIdMap(),
        rootScope: new Scope(),
        nodeScope: new Map(),
        nodeParents: new Map(),
        nodeHandlers: new Map(),
        nodeIrIds: new Map(),
        keyFns: options.keyFns ?? {},
        factories: options.factories ?? {},
        handlers: options.handlers,
        idPrefix: options.idPrefix ?? "",
        listState: new Map(),
        listItemCounter: 1000, // IDs de items empiezan en 1000 para no chocar con IDs del IR
        workletAnims: new Map(),
        scrollerStack: [],
        strictStyles: options.strictStyles ?? false,
        screenRoot: options.screenRoot === true,
        inheritedText: new Map(),
        strictProps: options.strictProps ?? false,
        strictEvents: options.strictEvents ?? false,
        bindDisposes: new Map(),
        remapIds: undefined,
        remapPos: 0,
        nativeList: options.nativeList === true,
        skia: options.skia === true,
        rowEventPayload: undefined,
        scrollPositions: options.scrollPositions,
        scrollTrack: new Map(),
        focusState: options.focusState,
        focusTrack: new Map(),
        focusedNum: undefined,
    };

    // Render pass: walk del IR. Los effects se registran y emiten,
    // pero NO flushean. El llamador llama flush() al final.
    // U10 — rollback si el walk lanza: un render parcial dejaba
    // suscripciones vivas (emitiendo ops tras el fallo), handlers de
    // filas factory en el registry y views huérfanas en el backend.
    // Se emite delete-node postorder por lo creado y se dispone el
    // scope raíz — el estado vuelve al baseline de antes de la llamada.
    let rootId = -1;
    try {
        rootId = options.ir.root
            ? renderNode(options.ir.root, undefined, 0, ctx)
            : -1;
    } catch (e) {
        for (const child of [...ctx.rootScope.childScopes]) {
            if (child.nodeId !== undefined) destroySubtree(child.nodeId, ctx);
        }
        ctx.rootScope.dispose();
        ctx.nodeScope.clear();
        ctx.nodeParents.clear();
        ctx.nodeHandlers.clear();
        ctx.nodeIrIds.clear();
        ctx.listState.clear();
        ctx.bindDisposes.clear();
        ctx.workletAnims.clear();
        throw e;
    }

    return {
        idMap: ctx.idMap,
        rootId,

        dispose: () => {
            // Dispose del scope raíz — cascada por el árbol de scopes
            // (R1.1): cada nodo libera effects, worklets, handlers e ids.
            // No emite ops: es teardown del reconciler, no del modelo.
            ctx.rootScope.dispose();
            ctx.nodeScope.clear();
            ctx.nodeParents.clear();
            ctx.nodeHandlers.clear();
            ctx.nodeIrIds.clear();
            ctx.listState.clear();
        },

        destroy: () => {
            // Teardown con emisión (V02): delete-node postorder por cada
            // nodo vivo — el aplicador suelta el elemento real de cada
            // descendiente. destroySubtree disposes los scopes por nodo;
            // rootScope (onDispose/cleanups fuera de nodo) se disposes
            // después — no cuelga del árbol de nodos.
            if (rootId >= 0) destroySubtree(rootId, ctx);
            ctx.rootScope.dispose();
            ctx.nodeScope.clear();
            ctx.nodeParents.clear();
            ctx.nodeHandlers.clear();
            ctx.nodeIrIds.clear();
            ctx.listState.clear();
        },

        onDispose: (fn) => ctx.rootScope.addDispose(fn),

        /** ADR-0149 — re-enfoque tras detach/attach (pop-back): la
         *  vista conservada pierde el foco al desmontarse; se re-aplica
         *  `focused` sobre el último nodo enfocado recordado en sesión.
         *  No-op si nunca hubo foco trackeado. */
        restoreFocus: () => {
            const n = ctx.focusedNum;
            if (n !== undefined) {
                ctx.emit({ op: "update-semantics", id: n, semantics: { focused: true } });
            }
        },

        /** Métricas vivas del reconciler (R1.6) — para tests e invariantes. */
        metrics: () => ({
            nodes: ctx.nodeScope.size,
            lists: ctx.listState.size,
            worklets: ctx.workletAnims.size,
            idMapEntries: ctx.idMap.size,
            handlers: ctx.nodeHandlers.size,
            // Disposes vivos menos los teardowns por nodo ≈ effects activos.
            effects: Math.max(0, ctx.rootScope.liveDisposes - ctx.nodeScope.size),
        }),

        detachFromParent: (nodeId: string) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            if (id === undefined) return;
            const parentId = ctx.nodeParents.get(id);
            if (parentId !== undefined) {
                ctx.emit({ op: "remove-child", parentId, childId: id });
            }
        },

        attachToParent: (nodeId: string, parentId: string, index: number) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            const pid = ctx.idMap.get(ctx.idPrefix + parentId);
            if (id !== undefined && pid !== undefined) {
                ctx.emit({ op: "insert-child", parentId: pid, childId: id, index });
            }
        },

        destroyNode: (nodeId: string) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            if (id !== undefined) {
                destroySubtree(id, ctx);
            }
        },

        moveNode: (nodeId: string, parentId: string, index: number) => {
            const id = ctx.idMap.get(ctx.idPrefix + nodeId);
            const pid = ctx.idMap.get(ctx.idPrefix + parentId);
            if (id !== undefined && pid !== undefined) {
                ctx.emit({ op: "move-child", parentId: pid, childId: id, index });
            }
        },
    };
}
