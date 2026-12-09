// src/backends/web.ts
// ADR-0003: Backend web = aplicador puro de ops. El walker del IR vive
// en el reconciler compartido (src/reconciler/reconciler.ts).
//
// Este archivo implementa SOLO:
// - mapType: IR node type → HTML tag
// - mapEvent: universal event → DOM event
// - applyStyle: Style → CSS
// - applyDisplayOp: DisplayOp → DOM mutation
//
// Toda la lógica de walk, bindings reactivos y transaction model
// vive en el reconciler.

import { type Signal } from "@elurjs/core/signals";
import {
    composeTransformCss, TRANSFORM_STYLE_KEYS,
    spanTree, validateTextSpans,
    type TextSpan, type TextSpanNode,
} from "../../ir/schema";
import { liveRegionValue } from "../../ir/semantics";
import {
    clearNodeElementResolver, refreshNodeRefs, setNodeElementResolver,
} from "../../runtime/environment";
import { createTextInputProtocol, type TextInputProtocol } from "../textInputProtocol";
import type { IRDocument, ListItemFactory, Style } from "../../ir/schema";
import { type DisplayOp, type IdMap, type TransitionSpec } from "../../transport/format";
import {
    registerTransition as coreRegisterTransition,
    type TransitionDef,
    type TransitionProps,
} from "../../router/transitions";
import { makeEnvelope, type EventDataMap, type EventName } from "../../events";
import { comboOfKey, firesWhileEditing } from "../../ir/shortcut";
import { createDisplayListBatcher } from "./batcher";
import { applyStateStyles, injectBaseCss } from "./base-css";
import {
    setSystemColorScheme,
    systemColorScheme,
    setThemeCookieSink,
    setThemeCookieSource,
} from "../../style/theme";
import { createReconciler } from "../../reconciler/reconciler";

// Tipos públicos

export interface RenderOptions {
    container: HTMLElement;
    ir: IRDocument;
    signals?: Record<string, Signal<unknown>>;
    handlers?: Record<string, (e?: unknown) => void>;
    /** Funciones extractoras de keys para listas keyed */
    keyFns?: Record<string, (item: any) => string>;
    /** ADR-0037 — factories de repeat() por id (IR serializable). */
    factories?: Record<string, ListItemFactory>;
}

// Props CSS que no llevan "px"

const UNITLESS_CSS = new Set([
    "flexGrow", "flexShrink", "opacity", "fontWeight",
    "lineHeight", "zIndex", "order", "zoom", "aspectRatio",
    "gridColumn", "gridRow",
    "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd",
]);

// Entry point — usa el reconciler compartido

export function renderIR(options: RenderOptions) {
    const { container, ir } = options;
    container.innerHTML = "";

    // Mapa de id numérico (Display List) → elemento DOM real
    const elementMap = new Map<number, HTMLElement>();
    // ADR-0202 — NodeRef.measureInWindow: el reconciler es DOM-free;
    // el backend resuelve el elemento real por id.
    const resolveElement = (id: number): HTMLElement | undefined =>
        elementMap.get(id);
    setNodeElementResolver(resolveElement);

    // Ref diferido: el idMap se llena durante el walk del reconciler,
    // pero el batcher lo lee en flush (rAF), cuando ya está completo.
    let idMapRef: IdMap | undefined;

    const listeners: ListenerRegistry = new Map();

    // Registry de handlers COMPARTIDO con el reconciler (V05): las filas
    // factory mergean sus handlers aquí — el dispatch debe resolver el
    // nombre en el momento del evento, no una foto del mount.
    const handlerRegistry = (options.handlers ?? {}) as
        Record<string, (e?: unknown) => void>;

    // Batcher: recibe ops del reconciler y las aplica al DOM
    const ctx: DomApplyCtx = {
        elementMap,
        handlers: handlerRegistry as Record<string, (e?: unknown) => void>,
        container,
        listeners,
    };
    const batcher = createDisplayListBatcher((op) => applyDomOp(op, ctx));

    // Reconciler compartido — emite ops al batcher
    const reconciler = createReconciler({
        ir,
        signals: options.signals ?? {},
        emit: (op) => batcher.emit(op),
        handlers: handlerRegistry,
        keyFns: options.keyFns ?? {},
        factories: options.factories,
    });

    // Ahora el idMap está completo — el ctx del aplicador lo usa para
    // data-elur-name (mapa inverso construido una vez, no por nodo).
    idMapRef = reconciler.idMap;
    ctx.idMap = idMapRef;

    // El root (id=1) no tiene padre en el IR → el reconciler no emite
    // insert-child para él. El backend web inserta el root en el container.
    // Usamos parentId=0 como sentinel: applyDisplayOp sabe que parentId=0
    // significa "insertar en el container real".
    batcher.emit({
        op: "insert-child",
        parentId: 0, // sentinel: container es el padre
        childId: 1,
        index: 0,
    });

    // Flush síncrono: aplicar todas las ops inmediatamente, sin esperar al rAF.
    // Esto evita que ops de renders anteriores se mezclen con las nuevas.
    batcher.flushSync();
    refreshNodeRefs();

    return {
        unmount: () => {
            // V02: dispose del reconciler ANTES de matar el batcher — los
            // disposes pueden emitir detach-event que el batcher vivo
            // aplica; después no quedan effects que emitan sobre un
            // backend destruido.
            reconciler.dispose();
            batcher.destroy();
            clearNodeElementResolver(resolveElement);
            // U10: innerHTML solo retira el DOM — un elemento detachado
            // retenido por referencia seguía despachando (el listener es
            // una closure que captura el handler). Quitar los listeners
            // DOM explícitamente antes de vaciar los índices.
            for (const [id, perNode] of listeners) {
                const el = elementMap.get(id);
                if (el) for (const entry of perNode.values()) releaseListener(el, entry);
            }
            container.innerHTML = "";
            // ADR-0131: dispose no emite delete-node — las reglas de la
            // hoja de estados se retiran aquí por id, o quedarían
            // huérfanas entre mounts del mismo documento.
            for (const id of elementMap.keys()) {
                applyStateStyles(container.ownerDocument, id, null);
            }
            listeners.clear();
            elementMap.clear();
        },
        batcher,
        elementMap,
        idMap: reconciler.idMap,
        reconciler,
    };
}

/**
 * Aplicador de bajo nivel: recibe ops continuas (p.ej. del ScreenHost con
 * router) y las aplica al DOM via batcher. `handlers` es un registry
 * compartido — el host puede mergear handlers de nuevas pantallas después.
 */
/**
 * Ambiente web del tema (ADR-0132/0141): matchMedia → signal de esquema
 * del SO + sink/source de cookie para createTheme({cookie}). Lo llama
 * tanto `createWebApplier` como la hidratación — el path SSR+hydrate no
 * pasa por createWebApplier y sin esta llamada el esquema del SO jamás
 * se leía (carril `dark` de la matriz de paridad lo expuso).
 */
export function installWebThemeEnvironment(doc: Document): void {
    // data-elur-scheme = esquema RESUELTO (lo escribe el SSR para el CSS
    // anti-flash). Con elección explícita (cookie no nula) el override
    // manda; con "system" sigue al SO. Sin esta escritura el attr queda
    // congelado en lo que el SSR pintó.
    let override: "light" | "dark" | null = null;
    const syncAttr = () => doc.documentElement.setAttribute(
        "data-elur-scheme", override ?? systemColorScheme.value);
    const mq = doc.defaultView
        ?.matchMedia?.("(prefers-color-scheme: dark)");
    if (mq) {
        setSystemColorScheme(mq.matches ? "dark" : "light");
        syncAttr();
        mq.addEventListener?.("change", (e: MediaQueryListEvent) => {
            setSystemColorScheme(e.matches ? "dark" : "light");
            syncAttr();
        });
    }
    setThemeCookieSink((name, schemeV) => {
        override = schemeV;
        syncAttr();
        doc.cookie = schemeV === null
            ? `${name}=; Path=/; Max-Age=0; SameSite=Lax`
            : `${name}=${schemeV}; Path=/; Max-Age=31536000; SameSite=Lax`;
    });
    setThemeCookieSource((name) => {
        const m = doc.cookie.match(
            new RegExp(`(?:^|;\\s*)${name}=(light|dark)(?:;|$)`));
        return m ? (m[1] as "light" | "dark") : null;
    });
}

export function createWebApplier(
    container: HTMLElement,
    handlers: Record<string, (e?: unknown) => void>,
) {
    const elementMap = new Map<number, HTMLElement>();
    const listeners: ListenerRegistry = new Map();
    const resolveElement = (id: number): HTMLElement | undefined =>
        elementMap.get(id);
    setNodeElementResolver(resolveElement);
    injectBaseCss(container.ownerDocument);
    container.setAttribute("data-elur-root", "");
    installWebThemeEnvironment(container.ownerDocument);
    const ctx: DomApplyCtx = { elementMap, handlers: handlers as Record<string, (e?: unknown) => void>, container, listeners };
    const batcher = createDisplayListBatcher((op) => applyDomOp(op, ctx));
    return {
        emit: (op: DisplayOp) => batcher.emit(op),
        flush: () => {
            batcher.flushSync();
            refreshNodeRefs();
        },
        elementMap,
        destroy: () => {
            batcher.destroy();
            // U10: teardown explícito — los listeners DOM son closures
            // vivas sobre elementos detachados; un elemento retenido
            // seguiría despachando tras el destroy.
            for (const [id, perNode] of listeners) {
                const el = elementMap.get(id);
                if (el) for (const entry of perNode.values()) releaseListener(el, entry);
            }
            listeners.clear();
            elementMap.clear();
            clearNodeElementResolver(resolveElement);
        },
    };
}

// Mapeos (específicos del backend web)

function mapType(type: string): string {
    const map: Record<string, string> = {
        column: "div",
        row: "div",
        text: "span",
        button: "button",
        image: "img",
        "text-input": "input",
        "scroll-view": "div",
        switch: "input",
        slider: "input",
        list: "div",
        canvas: "canvas",
        shell: "div",
        "platform-view": "div", // placeholder; el backend real lo resuelve por módulo
    };
    return map[type] ?? "div";
}

// Registry de platform-views en web: module:view → { create, apply }.
// El contrato de props lo define el módulo; `apply` lo mapea al DOM.
// "web:webview" = iframe (espejo del WebView nativo de Android): url → src.
interface PlatformViewDef {
    create: () => HTMLElement;
    apply?: (el: HTMLElement, props: Record<string, unknown>) => void;
}
const platformViews = new Map<string, PlatformViewDef>();
platformViews.set("web:webview", {
    create: () => {
        const f = document.createElement("iframe");
        f.style.border = "none";
        return f;
    },
    apply: (el, props) => {
        for (const [k, v] of Object.entries(props)) {
            (el as any)[k === "url" ? "src" : k] = v;
        }
    },
});

export function registerPlatformView(
    module: string, view: string, def: PlatformViewDef,
) {
    platformViews.set(`${module}:${view}`, def);
}

const pvDefsById = new Map<number, PlatformViewDef>();

// Transiciones de navegación (Phase 1.5 · WAAPI). Se anima la pantalla
// entrante/revelada: cuando la op nav llega, la saliente ya está
// detached → parallax de dos pantallas exige deferred-detach (diseño
// en ADR-0013). `custom` busca en el registry por nombre.
const customTransitions = new Map<string, (el: HTMLElement, navOp: string, dur?: number) => void>();
// shell element → última pantalla detachada este frame (remove-child).
// La op nav-* la consume para el parallax saliente (ADR-0013).
const detachedScreens = new Map<HTMLElement, HTMLElement>();

/** Registra el hijo detachado de un shell para el parallax (ADR-0013). */
export function trackDetachedScreen(shellEl: HTMLElement, child: HTMLElement): void {
    detachedScreens.set(shellEl, child);
}

/** Registra una transición custom: descriptor declarativo (ADR-0165 —
 * va al registry compartido DOM-free y viaja a nativo) o función WAAPI
 * directa (solo web — registry local). */
export function registerTransition(
    name: string,
    fn: (el: HTMLElement, navOp: string, dur?: number) => void,
): void;
export function registerTransition(name: string, def: TransitionDef): void;
export function registerTransition(
    name: string,
    fnOrDef:
        | TransitionDef
        | ((el: HTMLElement, navOp: string, dur?: number) => void),
): void {
    if (typeof fnOrDef === "function") customTransitions.set(name, fnOrDef);
    else coreRegisterTransition(name, fnOrDef);
}

/** Swipe-back interactivo (ADR-0013): edge-drag desde el borde izquierdo
 * del shell conduce las DOS pantallas — la previa montada por
 * hooks.begin() (popPreview del screen-host: ops de preview, sin commit
 * de router) y la top. Al soltar: progress ≥33% o flick rápido →
 * settle animado + commit() (router.back con transition none); si no →
 * vuelta a posición + cancel() (re-detach de la previa).
 * Los transforms del gesto son inline (el gesto es input, no estado —
 * igual que el scroll); el commit intercambia el stack real. */
export interface SwipeBackHooks {
    begin(): { prevId: number; topId: number } | null;
    commit(): void;
    cancel(): void;
}

const SWIPE_EDGE_PX = 24;
const SWIPE_COMMIT_RATIO = 0.33;
const SWIPE_FLICK_PX_MS = 0.3;

export function attachSwipeBack(
    shell: HTMLElement,
    hooks: SwipeBackHooks,
    elementMap: Map<number, HTMLElement>,
): void {
    let prev: HTMLElement | null = null;
    let top: HTMLElement | null = null;
    let active = false;
    let startX = 0;
    let lastX = 0;
    let lastT = 0;

    shell.addEventListener("pointerdown", (e) => {
        const pe = e as PointerEvent;
        if (active || pe.clientX > SWIPE_EDGE_PX || pe.isPrimary === false) return;
        const ids = hooks.begin();
        if (!ids) return;
        prev = elementMap.get(ids.prevId) ?? null;
        top = elementMap.get(ids.topId) ?? null;
        if (!prev || !top) { hooks.cancel(); return; }
        active = true;
        startX = lastX = pe.clientX;
        lastT = pe.timeStamp;
        try { shell.setPointerCapture(pe.pointerId); } catch { /* jsdom */ }
        prev.style.transform = "translateX(-30%)";
    });

    shell.addEventListener("pointermove", (e) => {
        const pe = e as PointerEvent;
        if (!active || !prev || !top) return;
        const w = shell.clientWidth || shell.getBoundingClientRect().width || 1;
        const dx = Math.max(0, pe.clientX - startX);
        const t = Math.min(dx / w, 1);
        lastX = pe.clientX;
        lastT = pe.timeStamp;
        top.style.transform = `translateX(${dx}px)`;
        prev.style.transform = `translateX(${-30 + 30 * t}%)`;
    });

    const finish = (e: Event, isCancel: boolean) => {
        const pe = e as PointerEvent;
        if (!active || !prev || !top) return;
        active = false;
        const w = shell.clientWidth || shell.getBoundingClientRect().width || 1;
        const dx = Math.max(0, (pe.clientX ?? lastX) - startX);
        const t = Math.min(dx / w, 1);
        const dt = Math.max(pe.timeStamp - lastT, 1);
        const vx = Math.abs(pe.clientX - lastX) / dt;
        const doCommit = !isCancel && (t >= SWIPE_COMMIT_RATIO || vx >= SWIPE_FLICK_PX_MS);
        const p = prev, tp = top;
        prev = null; top = null;

        const done = () => {
            p.style.transform = "";
            if (doCommit) {
                // top muere por delete-node al commitear — limpiar su
                // transform aquí la haría reaparecer un frame a x=0.
                hooks.commit();
            } else {
                tp.style.transform = "";
                hooks.cancel();
            }
        };
        if (typeof tp.animate === "function") {
            const rest = doCommit ? w : 0;
            const a = tp.animate(
                [{ transform: `translateX(${dx}px)` }, { transform: `translateX(${rest}px)` }],
                { duration: 180, easing: "ease-out" },
            );
            p.animate(
                [{ transform: p.style.transform }, { transform: doCommit ? "translateX(0%)" : "translateX(-30%)" }],
                { duration: 180, easing: "ease-out" },
            );
            a.finished.catch(() => { }).then(done);
        } else {
            done();
        }
    };
    shell.addEventListener("pointerup", (e) => finish(e, false));
    shell.addEventListener("pointercancel", (e) => finish(e, true));
}

/** Aplica la transición de una op nav-* a la pantalla entrante
 * (último hijo del shell) y, si el frame detachó la saliente, parallax
 * de dos pantallas (ADR-0013): el saliente se re-inserta como overlay
 * absoluto, se desplaza y se retira al terminar. kind:"none" → no-op. */
export function applyNavTransition(
    op: { op: string; shellId: string; transition?: TransitionSpec },
    elementMap: Map<number, HTMLElement>,
): void {
    if (op.transition?.kind === "none") return;
    const shellEl = [...elementMap.values()].find(
        (e) => e.getAttribute("data-elur-type") === "shell",
    );
    const screen = shellEl?.lastElementChild as HTMLElement | null;
    if (!shellEl || !screen || typeof screen.animate !== "function") return;
    if (op.transition?.kind === "custom") {
        const fn = customTransitions.get(op.transition.name);
        if (fn) { fn(screen, op.op, op.transition.duration); return; }
        // ADR-0165: descriptor declarativo adjunto por el screen-host.
        if (op.transition.def) {
            applyDefTransition(op, screen, shellEl);
            return;
        }
    }
    const dur = op.transition?.kind === "custom"
        ? (op.transition.duration ?? 250)
        : 250;
    const easing = "cubic-bezier(.32,.72,0,1)";

    // Saliente: consumir el detach de este frame (puede no existir —
    // p.ej. primera pantalla). Re-insert como overlay: position absolute
    // + inset 0 la pone encima de la entrante sin tocar layout.
    const outgoing = detachedScreens.get(shellEl);
    detachedScreens.delete(shellEl);
    const canParallax = outgoing && outgoing.parentNode === null && outgoing !== screen;

    if (op.op === "nav-push") {
        // La entrante va ENCIMA (lectura iOS del push): sin position ni
        // zIndex el overlay absoluto del saliente la taparía aunque
        // venga antes en DOM — ese era el "salto" de la transición.
        screen.style.position = "relative";
        screen.style.zIndex = "2";
        const anim = screen.animate(
            [{ transform: "translateX(100%)", opacity: 0.98 }, { transform: "translateX(0)", opacity: 1 }],
            { duration: dur, easing },
        );
        Promise.resolve(anim?.finished).catch(() => { }).then(() => {
            anim?.cancel();
            screen.style.position = "";
            screen.style.zIndex = "";
        });
        if (canParallax) {
            slideOutgoing(shellEl, outgoing, "-30%", dur, easing, "0");
        }
    } else if (op.op === "nav-pop") {
        // La entrante (debajo) se revela desde la izquierda; la saliente
        // (overlay encima) sale por la derecha — lectura iOS del gesto back.
        screen.animate(
            [{ transform: "translateX(-30%)" }, { transform: "translateX(0)" }],
            { duration: dur, easing },
        );
        if (canParallax) {
            slideOutgoing(shellEl, outgoing, "100%", dur, easing, "2");
        }
    } else {
        screen.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
    }
}

// ADR-0165 — descriptor declarativo → keyframes WAAPI. Props cerradas
// {x,y,scale,opacity}; x/y numéricos son px, "±N%" pasa literal a CSS
// (el % de translate es del propio elemento — las pantallas ocupan el
// shell completo, coincide con el % del shell del contrato).
function navKf(p: TransitionProps | undefined): Keyframe {
    const kf: Keyframe = {};
    const tf: string[] = [];
    if (p) {
        if (p.x !== undefined)
            tf.push(`translateX(${typeof p.x === "number" ? `${p.x}px` : p.x})`);
        if (p.y !== undefined)
            tf.push(`translateY(${typeof p.y === "number" ? `${p.y}px` : p.y})`);
        if (p.scale !== undefined) tf.push(`scale(${p.scale})`);
        if (p.opacity !== undefined) kf.opacity = String(p.opacity);
    }
    if (tf.length) kf.transform = tf.join(" ");
    return kf;
}

function navEasingCss(e: string | undefined): string {
    // spring ≈ sobreimpulso suave — aproximación documentada (ADR-0165);
    // el resto pasa literal (nombres WAAPI + cubic-bezier(a,b,c,d)).
    if (e === "spring") return "cubic-bezier(.34,1.56,.64,1)";
    return e ?? "cubic-bezier(.32,.72,0,1)";
}

/** Transición declarativa (ADR-0165): incoming se anima sobre `screen`;
 * outgoing re-inserta como overlay con sus keyframes. Capas ausentes
 * del def quedan quietas (la saliente se consume pero no se anima). */
function applyDefTransition(
    op: { op: string; transition?: TransitionSpec },
    screen: HTMLElement,
    shellEl: HTMLElement,
): void {
    const def = op.transition?.kind === "custom" ? op.transition.def : undefined;
    if (!def) return;
    // spec.duration (hint por-navegación) gana al default del def.
    const dur = op.transition?.kind === "custom" && op.transition.duration !== undefined
        ? op.transition.duration
        : (def.duration ?? 250);
    const easing = navEasingCss(def.easing);
    const outgoing = detachedScreens.get(shellEl);
    detachedScreens.delete(shellEl);
    const canParallax = !!outgoing && outgoing.parentNode === null && outgoing !== screen;
    if (def.incoming) {
        if (op.op !== "nav-pop") {
            screen.style.position = "relative";
            screen.style.zIndex = "2";
        }
        const anim = screen.animate(
            [navKf(def.incoming.from), navKf(def.incoming.to)],
            { duration: dur, easing },
        );
        Promise.resolve(anim?.finished).catch(() => { }).then(() => {
            anim?.cancel();
            screen.style.position = "";
            screen.style.zIndex = "";
        });
    }
    if (def.outgoing && canParallax && outgoing) {
        shellEl.appendChild(outgoing);
        outgoing.style.position = "absolute";
        outgoing.style.inset = "0";
        outgoing.style.zIndex = op.op === "nav-pop" ? "2" : "0";
        outgoing.style.pointerEvents = "none";
        const anim = outgoing.animate(
            [navKf(def.outgoing.from), navKf(def.outgoing.to)],
            { duration: dur, easing },
        );
        anim.finished.catch(() => { }).then(() => {
            anim.cancel();
            outgoing.remove();
            outgoing.style.position = "";
            outgoing.style.inset = "";
            outgoing.style.zIndex = "";
            outgoing.style.pointerEvents = "";
            outgoing.style.transform = "";
            outgoing.style.opacity = "";
        });
    }
}

/** Overlay temporal del saliente durante la transición: absolute +
 * translateX hacia `to`; al terminar se retira del DOM y se restauran
 * los estilos inline (el nodo sigue vivo en elementMap para reattach). */
function slideOutgoing(
    shellEl: HTMLElement,
    outgoing: HTMLElement,
    to: string,
    dur: number,
    easing: string,
    z: string,
): void {
    shellEl.appendChild(outgoing);
    outgoing.style.position = "absolute";
    outgoing.style.inset = "0";
    outgoing.style.zIndex = z;
    outgoing.style.pointerEvents = "none";
    // Sin fill:forwards — el fill persistiría sobre el elemento incluso
    // tras limpiar style.transform, y al re-attachar esta pantalla
    // quedaría corrida (bug: pop dejaba la entrante a -30%). La limpieza
    // corre en el mismo microtask que finished → sin flash visual.
    const anim = outgoing.animate(
        [{ transform: "translateX(0)" }, { transform: `translateX(${to})` }],
        { duration: dur, easing },
    );
    anim.finished.catch(() => { }).then(() => {
        anim.cancel(); // libera el efecto de animación sobre el elemento
        outgoing.remove();
        outgoing.style.position = "";
        outgoing.style.inset = "";
        outgoing.style.zIndex = "";
        outgoing.style.pointerEvents = "";
        outgoing.style.transform = "";
    });
}

function mapEvent(event: string): string {
    // Vocabulario universal (Capa 0) → evento DOM real (Capa 4 web)
    const map: Record<string, string> = {
        press: "click",
        hover: "mouseenter",
        focus: "focus",
        blur: "blur",
        input: "input",
        contextMenu: "contextmenu",
        select: "select",
        key: "keydown",     // ADR-0159 — tecla física
        contextmenu: "contextmenu", // alias en minúsculas (ADR-0159)
        // ADR-0152: acción a11y — sin evento DOM nativo; CustomEvent
        // `elur:action` (detail.action = id) es el canal programático.
        action: "elur:action",
        endReached: "elur:endreached",
    };
    return map[event] ?? event;
}

function attachRefresh(el: HTMLElement, emit: (d: object) => void): () => void {
    let startY: number | null = null;
    let armed = false;
    const onTouchStart = (ev: TouchEvent) => {
        if (el.scrollTop <= 0 && ev.touches.length === 1) {
            startY = ev.touches[0].clientY;
            armed = false;
        } else {
            startY = null;
            armed = false;
        }
    };
    const onTouchMove = (ev: TouchEvent) => {
        if (startY === null || ev.touches.length !== 1) return;
        if (el.scrollTop > 0) {
            startY = null;
            armed = false;
            return;
        }
        const dy = ev.touches[0].clientY - startY;
        armed = dy >= 56;
    };
    const onTouchEnd = () => {
        if (armed) emit({});
        startY = null;
        armed = false;
    };
    const onCustom = () => emit({});
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    el.addEventListener("elur:refresh", onCustom);
    return () => {
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("touchcancel", onTouchEnd);
        el.removeEventListener("elur:refresh", onCustom);
    };
}

// ADR-0109 — guarda de composición IME por elemento (web). El protocolo
// (textInputProtocol.ts) decide deferral; aquí se materializa: listeners
// composition* mantienen el estado y drenan la escritura programática
// diferida al `end`. `__elurComp` marca hooks ya instalados.
interface WebComp {
    proto: TextInputProtocol;
    /** Handler de app si el evento `composition` está attachado. */
    handler?: (phase: "start" | "update" | "end", text: string) => void;
}

function ensureComp(el: HTMLElement): WebComp {
    let c = (el as any).__elurComp as WebComp | undefined;
    if (c) return c;
    const proto = createTextInputProtocol();
    const comp: WebComp = { proto };
    const fire = (phase: "start" | "update" | "end", e: Event) => {
        const pending = proto.onPhase(phase, (e as CompositionEvent).data ?? "");
        comp.handler?.(phase, (e as CompositionEvent).data ?? "");
        if (pending !== undefined) {
            // Escritura programática diferida — aplica tras el commit.
            const input = el as HTMLInputElement;
            input.value = pending;
            const sel = (el as any).__elurCompSel as
                | { start?: number; end?: number } | undefined;
            if (sel && typeof sel.start === "number") {
                input.setSelectionRange(sel.start, sel.end ?? sel.start);
            }
            (el as any).__elurCompSel = undefined;
        }
    };
    el.addEventListener("compositionstart", (e) => fire("start", e));
    el.addEventListener("compositionupdate", (e) => fire("update", e));
    el.addEventListener("compositionend", (e) => fire("end", e));
    (el as any).__elurComp = comp;
    return comp;
}

/**
 * ADR-0204 — estado de carga/fallback de un <img>. El listener de
 * error interno corre en captura: decide si el fallback va a intentar
 * recuperar la imagen ANTES de que el listener de app (burbuja) vea el
 * evento. Así `error` solo se despacha si no hay fallback o si el
 * fallback también falló.
 */
interface WebImageState {
    primary: string;
    fallback: string | null;
    usingFallback: boolean;
    suppressError: boolean;
}

function imageState(el: HTMLImageElement): WebImageState {
    const tagged = el as unknown as { __elurImage?: WebImageState };
    if (tagged.__elurImage) return tagged.__elurImage;
    const st: WebImageState = {
        primary: el.getAttribute("src") ?? "",
        fallback: null,
        usingFallback: false,
        suppressError: false,
    };
    tagged.__elurImage = st;
    // Captura: el fallback reacciona antes del listener de app.
    el.addEventListener("error", () => {
        if (!st.fallback || st.usingFallback ||
            st.fallback === el.getAttribute("src")) {
            st.suppressError = false;
            return;
        }
        st.suppressError = true;
        st.usingFallback = true;
        el.src = st.fallback;
    }, true);
    el.addEventListener("load", () => {
        // La carga (primaria o fallback) cierra el error pendiente.
        st.suppressError = false;
    }, true);
    return st;
}

/** `src` nuevo: re-arma el fallback (un fallback usado no sobrevive a
 *  un cambio de recurso). */
function setImageSrc(el: HTMLImageElement, src: string): void {
    const st = imageState(el);
    st.primary = src;
    st.usingFallback = false;
    st.suppressError = false;
    if (!src) {
        // Retirar src no debe pedir la URL del documento como imagen.
        el.removeAttribute("src");
        return;
    }
    if (el.getAttribute("src") !== src) el.src = src;
}

/** `fallbackSrc`: si la imagen ya está mostrando el fallback anterior,
 *  vuelve a intentar el primario con el fallback nuevo. */
function setImageFallback(el: HTMLImageElement, fallback: string | null): void {
    const st = imageState(el);
    st.fallback = fallback || null;
    st.usingFallback = false;
    st.suppressError = false;
    if (st.primary && el.getAttribute("src") !== st.primary) {
        el.src = st.primary;
    }
}

/** ADR-0047 — extrae el payload tipado del DOM hacia el envelope.
 *  `el` es la fuente de verdad (el Event puede faltar en el reporte
 *  inicial de scroll). */
function pickEventData(
    event: string,
    el: HTMLElement,
    e?: Event,
): EventDataMap[EventName] {
    const input = el as HTMLInputElement;
    switch (event) {
        case "scroll":
            return {
                y: el.scrollTop,
                x: el.scrollLeft,
                vh: el.clientHeight,
                vw: el.clientWidth,
                ch: el.scrollHeight,
                cw: el.scrollWidth,
            };
        case "input":
            return {
                text: input.value ?? "",
                // Slider (type=range) reporta además progress numérico —
                // misma clave que el SeekBar de Android.
                ...(input.type === "range"
                    ? { progress: Number(input.value) }
                    : {}),
                // Composición IME en curso — el dato es provisional.
                composing: (e as InputEvent | undefined)?.isComposing ?? false,
            };
        case "change":
            return { checked: input.checked === true };
        case "select":
            return {
                start: input.selectionStart ?? 0,
                end: input.selectionEnd ?? 0,
            };
        case "pointer": {
            // ADR-0159 — fase por tipo DOM; offsetX/Y = relativas al
            // nodo (padding edge — misma referencia que las coords del
            // gestor en hosts nativos).
            const pe = e as PointerEvent | undefined;
            const phase =
                pe?.type === "pointerenter" ? "enter" :
                    pe?.type === "pointerleave" ? "leave" : "move";
            return { phase, x: pe?.offsetX ?? 0, y: pe?.offsetY ?? 0 };
        }
        case "contextMenu":
        case "contextmenu": {
            const me = e as MouseEvent | undefined;
            return { x: me?.offsetX ?? 0, y: me?.offsetY ?? 0 };
        }
        case "key": {
            const ke = e as KeyboardEvent | undefined;
            const d: Record<string, unknown> = { key: ke?.key ?? "" };
            if (ke?.ctrlKey) d.ctrl = true;
            if (ke?.altKey) d.alt = true;
            if (ke?.shiftKey) d.shift = true;
            if (ke?.metaKey) d.meta = true;
            return d;
        }
        case "action":
            // ADR-0152: CustomEvent `elur:action` — detail.action = id
            // declarado en la clave semántica `actions`.
            return {
                action: String((e as CustomEvent | undefined)?.detail?.action ?? ""),
            };
        // ADR-0204 — carga de imagen (solo tiene sentido sobre <img>).
        case "load": {
            if (!(el instanceof HTMLImageElement)) return {};
            const st = imageState(el);
            return {
                width: el.naturalWidth || undefined,
                height: el.naturalHeight || undefined,
                ...(st.usingFallback ? { fallback: true } : {}),
            };
        }
        case "error": {
            if (!(el instanceof HTMLImageElement)) return {};
            const st = imageState(el);
            return {
                message: "image load failed",
                ...(st.usingFallback ? { fallback: true } : {}),
            };
        }
        default:
            return {};
    }
}

// Shell kind=tabs → <nav> con un <button> por tab (semántico).
// Tab click → handlers["__elur_tab:<id>"] (ScreenHost lo registra → setTab).
/** Materialización del shell tabs (V09 — ÚNICA para mount e hydrate):
 *  adopta el `<nav data-elur-tabbar>` servido por SSR si existe (sin
 *  duplicar), si no lo crea; en ambos casos enlaza los handlers. */
function materializeShell(
    el: HTMLElement,
    def: { kind?: string; chrome?: string; tabs?: Array<{ id: string; label: string }> },
    handlers: Record<string, (e?: unknown) => void>,
) {
    if (def.kind !== "tabs" || !def.tabs || def.chrome === "none") return;
    el.style.display = "flex";
    el.style.flexDirection = "column";
    el.style.minHeight = "100vh";   // margin-top:auto empuja el nav al fondo

    let nav = el.querySelector<HTMLElement>("[data-elur-tabbar]");
    if (!nav) {
        nav = document.createElement("nav");
        nav.setAttribute("data-elur-tabbar", "");
        Object.assign(nav.style, {
            display: "flex", flexDirection: "row", gap: "8px",
            order: "1", marginTop: "auto", padding: "8px",
            borderTop: "1px solid #ddd",
        });
        for (const tab of def.tabs) {
            const btn = document.createElement("button");
            btn.textContent = tab.label;
            btn.setAttribute("data-elur-tab", tab.id);
            nav.appendChild(btn);
        }
        el.appendChild(nav);
    }
    for (const tab of def.tabs) {
        const btn = nav.querySelector(`[data-elur-tab="${tab.id}"]`);
        const h = handlers[`__elur_tab:${tab.id}`];
        if (btn && h) btn.addEventListener("click", h);
    }
}

/** Replay del draw-list de `canvas` (ADR-0020): cada comando lleva su
 * pintura; sin estado ambiente. getContext puede devolver null (jsdom
 * sin node-canvas) — entonces se omite el replay sin error. */
/**
 * Spec de animación declarativa (ADR-0023) — prop `animate`, JSON-
 * serializable (cruza el wire como changedProps, sin cambiar el ABI).
 * Keyframes estilo WAAPI; `iterations: -1` = infinito (JSON no lleva
 * Infinity). El spec bound a un signal re-emite update-props → replay.
 */
export type AnimationSpec = {
    keyframes: Array<Record<string, string | number>>;
    duration?: number;
    delay?: number;
    easing?: string;
    iterations?: number | "infinite";
    fill?: "none" | "forwards" | "backwards" | "both";
    direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
};

function resolveIterations(it: number | "infinite" | undefined): number {
    if (it === -1 || it === "infinite") return Infinity;
    return it ?? 1;
}

/** Reproduce un AnimationSpec sobre el elemento vía WAAPI. Sin WAAPI →
 * no-op. Una animación previa del mismo elemento se cancela (replay
 * reactivo: el último spec gana). */
export function playAnimation(el: HTMLElement, spec: unknown): void {
    if (typeof el.animate !== "function") return;
    const s = spec as AnimationSpec | null | undefined;
    if (!s || !Array.isArray(s.keyframes) || s.keyframes.length === 0) return;
    if (typeof el.getAnimations === "function") {
        for (const a of el.getAnimations()) a.cancel();
    }
    el.animate(s.keyframes as Keyframe[], {
        duration: s.duration ?? 300,
        delay: s.delay ?? 0,
        easing: s.easing ?? "ease",
        iterations: resolveIterations(s.iterations),
        fill: s.fill ?? "none",
        direction: s.direction ?? "normal",
    });
}

/** Ejecuta la exit animation (ADR-0023): spec + fill:forwards forzado
 * — el elemento desaparece visualmente al final y se remueve vía
 * `finished` en el llamador. Devuelve la Animation o null si el spec
 * es inválido/no hay WAAPI. */
export function playExitAnimation(el: HTMLElement, spec: unknown): Animation | null {
    if (typeof el.animate !== "function") return null;
    const s = spec as AnimationSpec | null | undefined;
    if (!s || !Array.isArray(s.keyframes) || s.keyframes.length === 0) return null;
    if (typeof el.getAnimations === "function") {
        for (const a of el.getAnimations()) a.cancel();
    }
    return el.animate(s.keyframes as Keyframe[], {
        duration: s.duration ?? 200,
        delay: s.delay ?? 0,
        easing: s.easing ?? "ease",
        iterations: resolveIterations(s.iterations),
        fill: "forwards",           // exit siempre retiene el frame final
        direction: s.direction ?? "normal",
    });
}

export function replayCanvas(canvas: HTMLCanvasElement, cmds: unknown): void {
    if (!Array.isArray(cmds)) return;
    (canvas as HTMLCanvasElement & { __elurDraw?: unknown }).__elurDraw = cmds;
    const w = parseFloat(canvas.style.width) || canvas.clientWidth || 0;
    const h = parseFloat(canvas.style.height) || canvas.clientHeight || 0;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (w > 0 && h > 0) {
        const dpr = (typeof window !== "undefined" && window.devicePixelRatio) ? window.devicePixelRatio : 1;
        const bw = Math.max(1, Math.round(w * dpr));
        const bh = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== bw) canvas.width = bw;
        if (canvas.height !== bh) canvas.height = bh;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
    }
    for (const raw of cmds) {
        const c = raw as import("../../ir/schema").CanvasCmd;
        switch (c.op) {
            case "clear": {
                if (c.color) {
                    ctx.save();
                    ctx.fillStyle = c.color;
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.restore();
                } else {
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                }
                break;
            }
            case "rect": {
                if (c.fill) {
                    ctx.fillStyle = c.fill;
                    if (c.radius && "roundRect" in ctx) {
                        ctx.beginPath();
                        (ctx as CanvasRenderingContext2D & { roundRect: (x: number, y: number, w: number, h: number, r: number) => void }).roundRect(c.x, c.y, c.w, c.h, c.radius);
                        ctx.fill();
                    } else {
                        ctx.fillRect(c.x, c.y, c.w, c.h);
                    }
                }
                if (c.stroke) {
                    ctx.strokeStyle = c.stroke;
                    ctx.lineWidth = c.lineWidth ?? 1;
                    ctx.strokeRect(c.x, c.y, c.w, c.h);
                }
                break;
            }
            case "circle": {
                ctx.beginPath();
                ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
                if (c.fill) { ctx.fillStyle = c.fill; ctx.fill(); }
                if (c.stroke) {
                    ctx.strokeStyle = c.stroke;
                    ctx.lineWidth = c.lineWidth ?? 1;
                    ctx.stroke();
                }
                break;
            }
            case "arc": {
                ctx.beginPath();
                ctx.arc(
                    c.x,
                    c.y,
                    c.r,
                    (c.startAngle * Math.PI) / 180,
                    (c.endAngle * Math.PI) / 180,
                    Boolean(c.counterclockwise),
                );
                if (c.fill) { ctx.fillStyle = c.fill; ctx.fill(); }
                if (c.stroke) {
                    ctx.strokeStyle = c.stroke;
                    ctx.lineWidth = c.lineWidth ?? 1;
                    ctx.stroke();
                }
                break;
            }
            case "line": {
                ctx.beginPath();
                ctx.moveTo(c.x1, c.y1);
                ctx.lineTo(c.x2, c.y2);
                ctx.strokeStyle = c.stroke ?? "#000";
                ctx.lineWidth = c.lineWidth ?? 1;
                ctx.stroke();
                break;
            }
            case "path":
            case "svgPath": {
                const p = new Path2D(c.d);
                if (c.fill) { ctx.fillStyle = c.fill; ctx.fill(p); }
                if (c.stroke) {
                    ctx.strokeStyle = c.stroke;
                    ctx.lineWidth = c.lineWidth ?? 1;
                    ctx.lineCap = "round";
                    ctx.lineJoin = "round";
                    ctx.stroke(p);
                }
                break;
            }
            case "text": {
                ctx.fillStyle = c.color ?? "#000";
                ctx.font = `${c.size ?? 14}px ${c.font ?? "sans-serif"}`;
                ctx.textAlign = c.align ?? "left";
                ctx.fillText(c.text, c.x, c.y);
                break;
            }
            case "save": ctx.save(); break;
            case "restore": ctx.restore(); break;
            case "translate": ctx.translate(c.x, c.y); break;
            case "rotate": ctx.rotate((c.deg * Math.PI) / 180); break;
            case "scale": ctx.scale(c.x, c.y ?? c.x); break;
        }
    }
}

const TRANSFORM_KEYS = TRANSFORM_STYLE_KEYS;

/**
 * ADR-0038 — update-style llega por clave, pero CSS transform es una
 * propiedad única: el elemento conserva las partes por clave
 * (`__elurTransform`) y se recompone con la regla compartida
 * `composeTransformCss` (misma que el aplicador SSR — V09).
 * `null`/`undefined` retira la parte.
 */
export function applyTransformKey(
    el: HTMLElement, key: string, value: unknown,
): void {
    const anyEl = el as HTMLElement & {
        __elurTransform?: Record<string, unknown>;
    };
    const t = (anyEl.__elurTransform ??= {});
    if (value == null) delete t[key];
    else t[key] = value;
    el.style.transform = composeTransformCss(t);
}

export function isTransformKey(key: string): boolean {
    return TRANSFORM_KEYS.has(key);
}

function applyStyle(el: HTMLElement, style: Style): void {
    for (const [key, value] of Object.entries(style)) {
        // Transform keys llegan aunque value sea null — retira la parte
        // (ADR-0038). El resto de claves null se ignoran como siempre.
        if (TRANSFORM_KEYS.has(key)) {
            applyTransformKey(el, key, value);
            continue;
        }
        if (key === "backgroundGradient") {
            el.style.backgroundImage = value == null ? "" : String(value);
            continue;
        }
        if (value == null) continue;
        if (typeof value === "number" && !UNITLESS_CSS.has(key)) {
            (el.style as any)[key] = `${value}px`;
        } else {
            (el.style as any)[key] = value;
        }
    }
}

/**
 * ADR-0147 — `spans`: texto enriquecido inline. El elemento guarda el
 * texto fuente (`__elurText`, set por update-text) y los rangos
 * (`__elurSpans`, prop); cualquier cambio de uno re-materializa el
 * contenido — update-text con spans activos no puede usar el guard de
 * igualdad de textContent (los elementos internos hay que rehacerlos).
 * El click delegado resuelve `href` interno por `__elur_span_href`
 * (registrado por ui`` finalizeNode → linkNavigator); los externos
 * navegan nativos por el <a> (mismo split que el href de nodo).
 */
type SpanCarrier = HTMLElement & {
    __elurText?: string;
    __elurSpans?: unknown;
    __elurSpanNav?: boolean;
};

function spanFrag(doc: Document, text: string, node: TextSpanNode): DocumentFragment {
    const frag = doc.createDocumentFragment();
    let cur = node.start;
    for (const c of node.children) {
        if (c.start > cur) {
            frag.appendChild(doc.createTextNode(text.slice(cur, c.start)));
        }
        const se = c.href ? doc.createElement("a") : doc.createElement("span");
        if (c.href) {
            se.setAttribute("href", c.href);
            se.setAttribute("data-elur-href", "");
        }
        if (c.style) applyStyle(se as HTMLElement, c.style as Style);
        se.appendChild(spanFrag(doc, text, c));
        frag.appendChild(se);
        cur = c.end;
    }
    if (node.end > cur) {
        frag.appendChild(doc.createTextNode(text.slice(cur, node.end)));
    }
    return frag;
}

function treeHasHref(node: TextSpanNode): boolean {
    return node.href !== undefined || node.children.some(treeHasHref);
}

function renderSpans(
    el: HTMLElement,
    handlers: Record<string, (e?: unknown) => void>,
): void {
    const host = el as SpanCarrier;
    if (el.getAttribute("data-elur-type") !== "text") {
        host.__elurSpans = null;
        return;
    }
    const text = host.__elurText ?? el.textContent ?? "";
    const spans = validateTextSpans(host.__elurSpans);
    if (!spans || !spans.length) {
        host.__elurSpans = null;
        if (el.textContent !== text) el.textContent = text;
        return;
    }
    host.__elurSpans = spans;
    const root = spanTree(text, spans);
    el.replaceChildren(spanFrag(el.ownerDocument, text, root));
    if (treeHasHref(root) && !host.__elurSpanNav) {
        host.__elurSpanNav = true;
        el.addEventListener("click", (e) => {
            const me = e as MouseEvent;
            const target = me.target as Element | null;
            const a = target?.closest?.("a[data-elur-href]") ??
                target?.parentElement?.closest?.("a[data-elur-href]");
            if (!a || !el.contains(a)) return;
            const href = a.getAttribute("href") ?? "";
            const internal = /^\/(?!\/)/.test(href) || href.charAt(0) === "?";
            if (internal && me.button === 0 && !me.metaKey && !me.ctrlKey &&
                !me.shiftKey && !me.altKey) {
                me.preventDefault();
                handlers["__elur_span_href"]?.(href);
            }
        });
    }
}

// Aplicador de ops — la única lógica específica del backend web

/** Registro real de listeners por (nodo, evento universal) — R2.2/F13:
 *  detach-event y delete-node deben poder llamar removeEventListener con
 *  la función exacta; sin el registro el listener quedaba vivo. */
export type ListenerEntry = {
    domEvent: string;
    fn: (e?: unknown) => void;
    /** Eventos compuestos (gestos, atajos) — retira todo lo que instalaron. */
    dispose?: () => void;
};
export type ListenerRegistry = Map<number, Map<string, ListenerEntry>>;

/** Retirada única de un listener del registro — detach, delete-node y
 *  reset-node pasan por aquí (antes divergían: delete-node dejaba vivas
 *  las tres fases de `pointer`). */
function releaseListener(el: HTMLElement, entry: ListenerEntry): void {
    if (entry.dispose) entry.dispose();
    else if (entry.domEvent === "composition") entry.fn();
    else if (entry.domEvent === "pointer") {
        el.removeEventListener("pointerenter", entry.fn);
        el.removeEventListener("pointerleave", entry.fn);
        el.removeEventListener("pointermove", entry.fn);
    } else el.removeEventListener(entry.domEvent, entry.fn);
}

/** ADR-0179 — umbrales web de longPress/pan. Los hosts nativos usan los
 *  del SO (ViewConfiguration en Android, gestos GTK en Linux). */
export const LONG_PRESS_MS = 500;
export const GESTURE_SLOP_PX = 8;

type GestureGuard = { suppress: boolean };

/** Un longPress disparado o un pan completado consumen el gesto: el
 *  `click` que el navegador sintetiza al soltar no es un `press`. */
function gestureGuard(el: HTMLElement): GestureGuard {
    let g = (el as any).__elurGesture as GestureGuard | undefined;
    if (g) return g;
    const guard: GestureGuard = { suppress: false };
    el.addEventListener("pointerdown", () => { guard.suppress = false; });
    (el as any).__elurGesture = guard;
    return guard;
}

function consumeSuppressedClick(el: HTMLElement): boolean {
    const g = (el as any).__elurGesture as GestureGuard | undefined;
    if (!g?.suppress) return false;
    g.suppress = false;
    return true;
}

function relPoint(el: HTMLElement, e: MouseEvent): { x: number; y: number } {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function listen(el: EventTarget, pairs: Array<[string, (e: any) => void]>): () => void {
    for (const [t, f] of pairs) el.addEventListener(t, f);
    return () => { for (const [t, f] of pairs) el.removeEventListener(t, f); };
}

function attachLongPress(el: HTMLElement, emit: (d: { x: number; y: number }) => void): () => void {
    const guard = gestureGuard(el);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sx = 0, sy = 0;
    const clear = () => {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    };
    const off = listen(el, [
        ["pointerdown", (e: PointerEvent) => {
            if (e.button !== 0) return;
            clear();
            sx = e.clientX; sy = e.clientY;
            const at = relPoint(el, e);
            timer = setTimeout(() => {
                timer = undefined;
                guard.suppress = true;
                emit(at);
            }, LONG_PRESS_MS);
        }],
        ["pointermove", (e: PointerEvent) => {
            if (timer !== undefined &&
                Math.hypot(e.clientX - sx, e.clientY - sy) > GESTURE_SLOP_PX) clear();
        }],
        ["pointerup", clear], ["pointercancel", clear], ["pointerleave", clear],
    ]);
    return () => { clear(); off(); };
}

type PanData = EventDataMap["pan"];

function attachPan(el: HTMLElement, emit: (d: PanData) => void): () => void {
    const guard = gestureGuard(el);
    let g: { id: number; sx: number; sy: number; started: boolean } | null = null;
    const data = (phase: PanData["phase"], e: PointerEvent): PanData =>
        ({ phase, ...relPoint(el, e), dx: e.clientX - g!.sx, dy: e.clientY - g!.sy });
    const finish = (phase: "end" | "cancel") => (e: PointerEvent) => {
        if (!g || (e.pointerId ?? 0) !== g.id) return;
        if (g.started) {
            if (phase === "end") guard.suppress = true;
            emit(data(phase, e));
        }
        g = null;
    };
    // Sin esto el navegador táctil se queda el gesto para hacer scroll.
    const prevTouch = el.style.touchAction;
    el.style.touchAction = "none";
    const off = listen(el, [
        ["pointerdown", (e: PointerEvent) => {
            if (e.button !== 0) return;
            g = { id: e.pointerId ?? 0, sx: e.clientX, sy: e.clientY, started: false };
        }],
        ["pointermove", (e: PointerEvent) => {
            if (!g || (e.pointerId ?? 0) !== g.id) return;
            if (!g.started) {
                if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= GESTURE_SLOP_PX) return;
                g.started = true;
                try { el.setPointerCapture(g.id); } catch { /* sin captura */ }
                emit(data("start", e));
                return;
            }
            emit(data("move", e));
        }],
        ["pointerup", finish("end")], ["pointercancel", finish("cancel")],
    ]);
    return () => { off(); el.style.touchAction = prevTouch; };
}

type PinchData = EventDataMap["pinch"];

/** ADR-0196 — pinch sintetizado por PointerEvents: dos contactos, la
 *  distancia relativa da `scale` y el punto medio el `focal` relativo
 *  al nodo (misma semántica que ScaleGestureDetector/GtkGestureZoom). */
function attachPinch(el: HTMLElement, emit: (d: PinchData) => void): () => void {
    const pts = new Map<number, { x: number; y: number }>();
    let d0 = 0;
    let active = false;
    const mid = () => {
        const [a, b] = [...pts.values()];
        const r = el.getBoundingClientRect();
        return { fx: (a.x + b.x) / 2 - r.left, fy: (a.y + b.y) / 2 - r.top };
    };
    const dist = () => {
        const [a, b] = [...pts.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const prevTouch = el.style.touchAction;
    el.style.touchAction = "none";
    const down = (e: PointerEvent) => {
        pts.set(e.pointerId ?? pts.size, { x: e.clientX, y: e.clientY });
        if (pts.size === 2) {
            d0 = dist();
            active = true;
            const m = mid();
            emit({ phase: "start", scale: 1, focalX: m.fx, focalY: m.fy });
        }
    };
    const move = (e: PointerEvent) => {
        if (!pts.has(e.pointerId)) return;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (!active || pts.size !== 2 || d0 <= 0) return;
        const m = mid();
        emit({ phase: "move", scale: dist() / d0, focalX: m.fx, focalY: m.fy });
    };
    const up = (e: PointerEvent) => {
        const was = pts.delete(e.pointerId);
        if (was && active && pts.size < 2) {
            active = false;
            const m = pts.size ? mid() : { fx: e.clientX, fy: e.clientY };
            emit({ phase: e.type === "pointercancel" ? "cancel" : "end",
                   scale: 1, focalX: m.fx, focalY: m.fy });
        }
    };
    const off = listen(el, [
        ["pointerdown", down], ["pointermove", move],
        ["pointerup", up], ["pointercancel", up],
    ]);
    return () => { off(); el.style.touchAction = prevTouch; };
}

function attachSubmit(el: HTMLElement, emit: (d: { text: string }) => void): () => void {
    // Textarea: Enter es salto de línea, no acción principal.
    if (!(el instanceof HTMLInputElement)) return () => { };
    return listen(el, [["keydown", (e: KeyboardEvent) => {
        if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
        emit({ text: el.value });
    }]]);
}

type ShortcutBind = { combo: string; el: HTMLElement; fire: () => void };
const shortcutStacks = new WeakMap<Document, ShortcutBind[]>();
const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "color", "file"]);

function isEditing(a: Element | null): boolean {
    if (!a) return false;
    if (a instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(a.type);
    return a.tagName === "TEXTAREA" || (a as HTMLElement).isContentEditable === true;
}

/** ADR-0179 — atajo de ámbito ventana: un keydown por documento, pila
 *  de bindings; gana el último adjuntado cuyo nodo sigue en el DOM. */
function attachShortcut(el: HTMLElement, combo: string, fire: () => void): () => void {
    const doc = el.ownerDocument;
    let stack = shortcutStacks.get(doc);
    if (!stack) {
        const s: ShortcutBind[] = [];
        stack = s;
        shortcutStacks.set(doc, s);
        doc.addEventListener("keydown", (e) => {
            if (e.repeat || e.isComposing) return;
            const c = comboOfKey({
                key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey,
            });
            if (isEditing(doc.activeElement) && !firesWhileEditing(c)) return;
            for (let i = s.length - 1; i >= 0; i--) {
                if (s[i].combo === c && s[i].el.isConnected) {
                    e.preventDefault();
                    s[i].fire();
                    return;
                }
            }
        });
    }
    const bind: ShortcutBind = { combo, el, fire };
    stack.push(bind);
    const s = stack;
    return () => {
        const i = s.indexOf(bind);
        if (i >= 0) s.splice(i, 1);
    };
}

/** Contexto del aplicador DOM único (V09): mount e hidratación corren el
 *  MISMO switch — `adopt` decide create-vs-adopt en create-node (la
 *  hidratación busca el nodo servido por SSR en `adoptIndex`, construido
 *  una vez — nunca un querySelector por op) y `hydrated` gatea las
 *  animaciones nav-* durante el replay inicial (animar contenido
 *  adoptado sería un flash). Los defaults de create (containing block
 *  relative, input subtypes, content-visibility, scroll marker, shell
 *  height) se aplican igual en ambos modos — son el contrato Yoga. */
export type DomApplyCtx = {
    elementMap: Map<number, HTMLElement>;
    handlers: Record<string, (e?: unknown) => void>;
    container: HTMLElement;
    idMap?: IdMap;
    listeners?: ListenerRegistry;
    adopt?: boolean;
    hydrated?: () => boolean;
    /** Caches internos — construidos lazy por el aplicador. */
    _adoptIndex?: Map<number, HTMLElement>;
    _nameById?: Map<number, string>;
};

export function applyDomOp(op: DisplayOp, ctx: DomApplyCtx): void {
    const { elementMap, handlers, container, idMap, listeners } = ctx;
    switch (op.op) {
        case "create-node": {
            let el: HTMLElement | undefined;
            if (ctx.adopt) {
                // Índice único de data-elur-id (V09) — O(1) por create
                // en vez de querySelector O(dom) por nodo.
                if (!ctx._adoptIndex) {
                    ctx._adoptIndex = new Map();
                    for (const found of container.querySelectorAll<HTMLElement>(
                        "[data-elur-id]",
                    )) {
                        const id = Number(found.getAttribute("data-elur-id"));
                        if (!Number.isNaN(id)) ctx._adoptIndex.set(id, found);
                    }
                }
                el = ctx._adoptIndex.get(op.id);
            }
            if (!el) {
                el = document.createElement(mapType(op.type));
                elementMap.set(op.id, el);
                el.setAttribute("data-elur-id", String(op.id));
                el.setAttribute("data-elur-type", op.type);
                // data-elur-name con mapa inverso (V09): el barrido del
                // idMap se hace UNA vez, no por nodo.
                if (idMap) {
                    if (!ctx._nameById) {
                        ctx._nameById = new Map();
                        for (const [name, num] of idMap) {
                            ctx._nameById.set(num, name);
                        }
                    }
                    const name = ctx._nameById.get(op.id);
                    if (name) el.setAttribute("data-elur-name", name);
                }
                // Subtipos de <input>
                if (op.type === "switch") {
                    (el as HTMLInputElement).type = "checkbox";
                    el.setAttribute("role", "switch");
                } else if (op.type === "slider") {
                    (el as HTMLInputElement).type = "range";
                } else if (op.type === "text-input") {
                    (el as HTMLInputElement).type = "text";
                }
                // Containing block por defecto: en Yoga `position:absolute`
                // ancla al padre; en CSS al ancestro posicionado más
                // cercano. relative en todo nodo emula la semántica Yoga —
                // un `position` del style de la app (update-style llega
                // después) gana.
                el.style.position = "relative";
                if (op.type === "column" || op.type === "row") {
                    el.style.display = "flex";
                    el.style.flexDirection = op.type === "row" ? "row" : "column";
                }
                // Scroll restoration: scroll-views llevan marcador para
                // que web-history capture/restaure su posición por entry.
                // Un scroll-view es contenedor columna en Yoga (los hijos
                // se estiran al ancho y el texto envuelve); sin flexDirection
                // explícita el lowering de when/switch — que restaura
                // `display:flex` al mostrar la rama — lo dejaba en row
                // implícito y los hijos se dimensionaban a max-content
                // (overflow horizontal, texto sin wrap).
                if (op.type === "scroll-view") {
                    el.setAttribute("data-elur-scroll", "");
                    el.style.overflow = "auto";
                    el.style.display = "flex";
                    el.style.flexDirection = "column";
                }
                // El shell llena a su padre (en Yoga ocupa el surface
                // entero) — sin height la cadena #root→shell→screen
                // colapsa a 0.
                if (op.type === "shell") {
                    el.style.height = "100%";
                }
            } else {
                elementMap.set(op.id, el);   // adoptado del DOM servido
            }
            break;
        }
        case "update-text": {
            const el = elementMap.get(op.id);
            if (!el) break;
            // ADR-0147: el texto fuente queda para re-materializar spans.
            (el as SpanCarrier).__elurText = op.value;
            // Guard de igualdad (V09): reemplazar textContent idéntico
            // regenera el Text child — mutation + layout innecesarios.
            // Con spans activos el contenido son elementos — re-render.
            if ((el as SpanCarrier).__elurSpans) {
                renderSpans(el, handlers);
            } else if (el.textContent !== op.value) {
                el.textContent = op.value;
            }
            break;
        }
        case "update-style": {
            const el = elementMap.get(op.id);
            if (el) {
                applyStyle(el, op.style as any);
                if (el.tagName === "CANVAS" && (el as HTMLCanvasElement & { __elurDraw?: unknown }).__elurDraw) {
                    const st = op.style as Record<string, unknown> | undefined;
                    if (st && ("width" in st || "height" in st)) {
                        replayCanvas(el as HTMLCanvasElement, (el as HTMLCanvasElement & { __elurDraw?: unknown }).__elurDraw);
                    }
                }
            }
            break;
        }
        case "update-semantics": {
            // ADR-0108: a11y como op dedicada — vocabulario normativo
            // SEMANTIC_PROPS (src/ir/semantics.ts); null retira la clave.
            const el = elementMap.get(op.id);
            if (el) {
                // focused se aplica al final — un focus() antes de
                // focusable/tabindex sería no-op en DOM real.
                let focusIntent: boolean | null = null;
                for (const [key, value] of Object.entries(op.semantics)) {
                    if (key === "label") {
                        if (value == null) {
                            if (el instanceof HTMLImageElement) el.alt = "";
                            else el.removeAttribute("aria-label");
                        } else if (el instanceof HTMLImageElement) {
                            el.alt = String(value);
                        } else {
                            el.setAttribute("aria-label", String(value));
                        }
                    } else if (key === "accessible") {
                        const off = value === false || value === "false";
                        if (off) el.setAttribute("aria-hidden", "true");
                        else el.removeAttribute("aria-hidden");
                    } else if (key === "role") {
                        if (value == null) el.removeAttribute("role");
                        else el.setAttribute("role", String(value));
                    } else if (key === "live") {
                        const lv = liveRegionValue(value);
                        if (lv) el.setAttribute("aria-live", lv === 2 ? "assertive" : "polite");
                        else el.removeAttribute("aria-live");
                    } else if (key === "checked") {
                        // ADR-0117: input real → propiedad checked (a11y
                        // nativa); resto → aria-checked como estado.
                        // "mixed" (ADR-0152): indeterminate en input.
                        const mixed = value === "mixed";
                        const on = value === true || value === "true";
                        if (el instanceof HTMLInputElement) {
                            el.checked = value == null ? false : on && !mixed;
                            el.indeterminate = mixed;
                        } else if (value == null) {
                            el.removeAttribute("aria-checked");
                        } else {
                            el.setAttribute("aria-checked", mixed ? "mixed" : String(on));
                        }
                    } else if (key === "selected") {
                        if (value == null) el.removeAttribute("aria-selected");
                        else el.setAttribute("aria-selected", String(value === true || value === "true"));
                    } else if (key === "disabled") {
                        const off = value === true || value === "true";
                        if (value == null || !off) {
                            el.removeAttribute("aria-disabled");
                            if ("disabled" in el) (el as any).disabled = false;
                        } else {
                            el.setAttribute("aria-disabled", "true");
                            if ("disabled" in el) (el as any).disabled = true;
                        }
                    } else if (key === "hint") {
                        if (value == null) {
                            el.removeAttribute("aria-placeholder");
                            el.removeAttribute("aria-description");
                        } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                            el.setAttribute("aria-placeholder", String(value));
                        } else {
                            el.setAttribute("aria-description", String(value));
                        }
                    } else if (key === "expanded") {
                        // ADR-0152
                        if (value == null) el.removeAttribute("aria-expanded");
                        else el.setAttribute("aria-expanded", String(value === true || value === "true"));
                    } else if (key === "invalid") {
                        // bool según contrato; tokens ARIA (grammar/
                        // spelling) pasan directos — falsy-safe.
                        if (value == null || value === false || value === "false") {
                            el.removeAttribute("aria-invalid");
                        } else if (value === "grammar" || value === "spelling") {
                            el.setAttribute("aria-invalid", String(value));
                        } else {
                            el.setAttribute("aria-invalid", "true");
                        }
                    } else if (key === "required") {
                        const on = value === true || value === "true";
                        const formEl = el instanceof HTMLInputElement ||
                            el instanceof HTMLTextAreaElement ||
                            el instanceof HTMLSelectElement;
                        if (value == null || !on) {
                            el.removeAttribute("aria-required");
                            if (formEl) el.removeAttribute("required");
                        } else {
                            el.setAttribute("aria-required", "true");
                            if (formEl) el.setAttribute("required", "");
                        }
                    } else if (key === "valueMin" || key === "valueMax" || key === "valueNow") {
                        const attr = key === "valueMin" ? "aria-valuemin"
                            : key === "valueMax" ? "aria-valuemax" : "aria-valuenow";
                        if (value == null) el.removeAttribute(attr);
                        else el.setAttribute(attr, String(value));
                    } else if (key === "valueText") {
                        if (value == null) el.removeAttribute("aria-valuetext");
                        else el.setAttribute("aria-valuetext", String(value));
                    } else if (key === "actions") {
                        // Sin API DOM de acciones SR — la declaración es
                        // informativa; el evento `action` despacha el
                        // CustomEvent `elur:action` (attach-event).
                        if (value == null) el.removeAttribute("data-elur-actions");
                        else el.setAttribute("data-elur-actions", String(value));
                    } else if (key === "focused") {
                        if (value != null) focusIntent = value === true || value === "true";
                    } else if (key === "focusable") {
                        const on = value === true || value === "true";
                        if (value == null) el.removeAttribute("tabindex");
                        else el.setAttribute("tabindex", on ? "0" : "-1");
                    }
                }
                if (focusIntent === true) {
                    // ADR-0117: update-semantics puede llegar antes de
                    // insert-child — focus() sobre detached es no-op, así
                    // que la intención queda pendiente y la materializa
                    // insert-child una vez conectado.
                    (el as any).__elurFocus = true;
                    if (el.isConnected) {
                        (el as HTMLElement).focus();
                        (el as any).__elurFocus = false;
                    }
                } else if (focusIntent === false) {
                    (el as any).__elurFocus = false;
                    (el as HTMLElement).blur();
                }
            }
            break;
        }
        case "update-props": {
            const got = elementMap.get(op.id);
            if (got) {
                // Tag semántico `as` (paridad con el serializador SSR):
                // create-node fijó el tag por defecto — swap una vez en
                // mount, antes de attach-event/insert-child (listeners y
                // children caen en el nuevo nodo vía elementMap).
                const asVal = op.changedProps["as"];
                let el = typeof asVal === "string" && got.tagName.toLowerCase() !== asVal
                    ? (() => {
                        const next = document.createElement(asVal);
                        for (const a of Array.from(got.attributes)) {
                            next.setAttribute(a.name, a.value);
                        }
                        while (got.firstChild) next.appendChild(got.firstChild);
                        got.replaceWith(next);
                        elementMap.set(op.id, next);
                        return next;
                    })()
                    : got;
                // Multiline se resuelve ANTES del loop: el resto de props
                // del mismo update-props debe aterrizar en el <textarea>
                // (readOnly/rows/autoCapitalize/spellcheck), no en el
                // <input> que se retira.
                if (op.changedProps["multiline"] === true &&
                    el instanceof HTMLInputElement) {
                    const ta = document.createElement("textarea");
                    for (const a of Array.from(el.attributes)) {
                        if (a.name !== "type") ta.setAttribute(a.name, a.value);
                    }
                    ta.value = el.value;
                    ta.placeholder = el.placeholder;
                    el.replaceWith(ta);
                    elementMap.set(op.id, ta);
                    el = ta;
                }
                for (const [key, value] of Object.entries(op.changedProps)) {
                    if (key === "as") {
                        // ya aplicado arriba (swap de tag)
                    } else if (key === "draw" && el instanceof HTMLCanvasElement) {
                        replayCanvas(el, value);
                    } else if (key === "animate") {
                        // ADR-0023: animación declarativa → WAAPI
                        playAnimation(el, value);
                    } else if (key === "animate-exit") {
                        // ADR-0023: spec guardada en el elemento — se
                        // ejecuta cuando llegue delete-node (deferred).
                        (el as any).__elurExit = value;
                    } else if (key === "activeTab") {
                        // ADR-0075: la selección de tab sigue al modelo —
                        // restore/deeplink aterrizan en tabs no-default.
                        const nav = el.querySelector("[data-elur-tabbar]");
                        nav?.querySelectorAll("[data-elur-tab]").forEach((b) => {
                            const on = b.getAttribute("data-elur-tab") === value;
                            if (on) b.setAttribute("aria-current", "page");
                            else b.removeAttribute("aria-current");
                        });
                    } else if (key === "label") {
                        // §1.4 accesibilidad: label → alt (img) / aria-label
                        if (el instanceof HTMLImageElement) el.alt = String(value);
                        else el.setAttribute("aria-label", String(value));
                    } else if (key === "accessible") {
                        // accessible=false → fuera del árbol a11y
                        if (value === false || value === "false") el.setAttribute("aria-hidden", "true");
                        else el.removeAttribute("aria-hidden");
                    } else if (key === "dir") {
                        // U17/ADR-0071: dir ltr|rtl — atributo HTML nativo.
                        el.setAttribute("dir", String(value));
                    } else if (key === "scrollTop") {
                        // ADR-0148 — restore/set puntual de scroll. La
                        // op puede llegar antes del primer layout
                        // (scrollHeight=0 clampearía a 0): reintenta por
                        // rAF hasta que pegue o se agoten los frames
                        // (contenido genuinamente más corto que la
                        // posición guardada queda en su tope natural).
                        const y = Number(value) || 0;
                        el.scrollTop = y;
                        if (el.scrollTop !== y) {
                            let tries = 0;
                            const retry = () => {
                                if (el.scrollTop === y || ++tries > 10) return;
                                el.scrollTop = y;
                                requestAnimationFrame(retry);
                            };
                            requestAnimationFrame(retry);
                        }
                    } else if (key === "sticky") {
                        // ADR-0150: pin al top del scroll-view ancestro.
                        // CSS resuelve offset y containing block sola —
                        // `top` aquí es el umbral, no posición absoluta.
                        // Al retirarla se restaura el default (relative).
                        if (value === false || value === null) {
                            el.style.position = "relative";
                            el.style.top = "";
                        } else {
                            const thr = value === true ? 0 : Number(value);
                            el.style.position = "sticky";
                            el.style.top = `${Number.isFinite(thr) ? thr : 0}px`;
                        }
                    } else if (key === "keyboard" && el instanceof HTMLInputElement) {
                        // ADR-0021: intención → type + inputmode
                        const t = {
                            email: "email",
                            number: "number",
                            decimal: "text",
                            phone: "tel",
                            url: "url",
                            password: "password",
                            date: "date",
                            time: "time",
                            datetime: "datetime-local",
                            default: "text",
                        } as Record<string, string>;
                        el.type = t[String(value)] ?? "text";
                        const im = { decimal: "decimal", number: "numeric", phone: "tel", email: "email", url: "url" } as Record<string, string>;
                        if (im[String(value)]) el.setAttribute("inputmode", im[String(value)]);
                        else el.removeAttribute("inputmode");
                    } else if (key === "maxLines") {
                        const n = Number(value);
                        if (n > 0) {
                            el.style.display = "-webkit-box";
                            (el.style as any).webkitBoxOrient = "vertical";
                            (el.style as any).webkitLineClamp = String(n);
                            el.style.overflow = "hidden";
                        } else {
                            (el.style as any).webkitLineClamp = "";
                        }
                    } else if (key === "textOverflow") {
                        el.style.textOverflow = value == null ? "" : String(value);
                        if (value === "ellipsis") el.style.overflow = "hidden";
                    } else if (key === "selectable") {
                        el.style.userSelect = value === false ? "none" : "text";
                    } else if (key === "multiline") {
                        // Conversión hecha arriba (antes del loop) para que
                        // el resto de props del batch vean el <textarea>.
                    } else if (key === "rows") {
                        const target = elementMap.get(op.id) ?? el;
                        if (target instanceof HTMLTextAreaElement) {
                            target.rows = Number(value) || 3;
                        }
                    } else if (key === "readOnly") {
                        (el as HTMLInputElement).readOnly = Boolean(value);
                    } else if (key === "autoCapitalize") {
                        el.setAttribute("autocapitalize", String(value));
                    } else if (key === "spellcheck") {
                        (el as HTMLElement).spellcheck = Boolean(value);
                    } else if (key === "step" && el instanceof HTMLInputElement) {
                        const s = Number(value);
                        if (Number.isFinite(s) && s > 0) el.step = String(s);
                        else el.removeAttribute("step");
                    } else if (key === "variant" && el instanceof HTMLInputElement) {
                        const v = String(value);
                        if (v === "radio") {
                            el.type = "radio";
                            el.setAttribute("role", "radio");
                        } else if (v === "checkbox") {
                            el.type = "checkbox";
                            el.setAttribute("role", "checkbox");
                        } else {
                            el.type = "checkbox";
                            el.setAttribute("role", "switch");
                        }
                    } else if (key === "horizontal") {
                        if (value) {
                            el.style.overflowX = "auto";
                            el.style.overflowY = "hidden";
                            el.style.display = "flex";
                            el.style.flexDirection = "row";
                        }
                    } else if (key === "scrollLeft") {
                        el.scrollLeft = Number(value) || 0;
                    } else if (key === "paging") {
                        el.style.scrollSnapType = value ? "both mandatory" : "";
                    } else if (key === "inverted") {
                        const horiz = el.style.overflowX === "auto";
                        el.style.flexDirection = value
                            ? (horiz ? "row-reverse" : "column-reverse")
                            : (horiz ? "row" : "column");
                    } else if (key === "refreshing") {
                        if (value) el.setAttribute("data-elur-refreshing", "true");
                        else el.removeAttribute("data-elur-refreshing");
                    } else if (key === "endReachedThreshold") {
                        if (value == null) el.removeAttribute("data-elur-end-threshold");
                        else el.setAttribute("data-elur-end-threshold", String(value));
                    } else if (key === "columns") {
                        const cols = Number(value);
                        if (cols > 1) {
                            el.style.display = "grid";
                            el.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
                        }
                    } else if (key === "src" && el instanceof HTMLImageElement) {
                        // ADR-0204: un src nuevo re-arma el fallback.
                        setImageSrc(el, value == null ? "" : String(value));
                    } else if (key === "fallbackSrc" && el instanceof HTMLImageElement) {
                        setImageFallback(el, value == null ? null : String(value));
                    } else if (key === "placeholderColor" && el instanceof HTMLImageElement) {
                        el.style.backgroundColor = value == null ? "" : String(value);
                    } else if (key === "autocomplete" && el instanceof HTMLInputElement) {
                        el.setAttribute("autocomplete", String(value));
                    } else if (key === "enterkey" && el instanceof HTMLInputElement) {
                        el.setAttribute("enterkeyhint", String(value));
                    } else if (key === "maxlength" && el instanceof HTMLInputElement) {
                        el.maxLength = Number(value) || -1;
                    } else if (key === "selection" && el instanceof HTMLInputElement) {
                        const sel = value as { start?: number; end?: number } | null;
                        // ADR-0109: selección programática durante
                        // composición activa se difiere como `value`.
                        const comp = ensureComp(el);
                        if (sel && typeof sel.start === "number") {
                            if (comp.proto.isComposing()) {
                                (el as any).__elurCompSel = sel;
                            } else {
                                el.setSelectionRange(sel.start, sel.end ?? sel.start);
                            }
                        }
                    } else if (key === "shell") {
                        materializeShell(el, value as { kind?: string; chrome?: string; tabs?: Array<{ id: string; label: string }> }, handlers);
                    } else if (key === "stateStyle") {
                        // ADR-0131: variantes por estado → hoja gestionada
                        // (selectores [data-elur-id]:active/[aria-*]…).
                        applyStateStyles(el.ownerDocument, op.id,
                            value as import("../../ir/schema").StateStyleSpec | null);
                    } else if (key === "layoutParams") {
                        // ADR-0122: sin delegados de layout en web —
                        // capability `approx`: recibida e ignorada, no expando.
                    } else if (key === "spans") {
                        // ADR-0147: rangos inline sobre el texto del nodo.
                        (el as SpanCarrier).__elurSpans = value;
                        renderSpans(el, handlers);
                    } else if (key === "renderPolicy") {
                        // ADR-0123: única superficie en web (canvas DOM
                        // acelerado) — capability `approx`: ignorada.
                    } else if (key === "placeholder") {
                        (el as HTMLInputElement).placeholder = String(value);
                    } else if (key === "value") {
                        // Guard contra loop: solo actualizar si es diferente
                        const input = el as HTMLInputElement;
                        // ADR-0109: con composición IME activa la escritura
                        // programática se difiere — setValue pisaría el
                        // tramo provisional y rompería el IME.
                        const comp = ensureComp(input);
                        if (input.value !== String(value)) {
                            if (comp.proto.onProgramWrite(String(value)) === "defer") {
                                // queda pendiente — se aplica al `end`
                            } else {
                                input.value = String(value);
                            }
                        }
                    } else {
                        (el as any)[key] = value;
                    }
                }
            }
            break;
        }
        case "create-platform-view": {
            const def = platformViews.get(`${op.module}:${op.view}`);
            let el: HTMLElement | undefined;
            if (ctx.adopt) {
                if (!ctx._adoptIndex) {
                    ctx._adoptIndex = new Map();
                    for (const found of container.querySelectorAll<HTMLElement>(
                        "[data-elur-id]",
                    )) {
                        const id = Number(found.getAttribute("data-elur-id"));
                        if (!Number.isNaN(id)) ctx._adoptIndex.set(id, found);
                    }
                }
                el = ctx._adoptIndex.get(op.id);
            }
            if (!el) {
                el = def ? def.create() : document.createElement("div");
                el.setAttribute("data-elur-id", String(op.id));
                el.setAttribute("data-elur-type", `platform-view:${op.module}/${op.view}`);
                if (op.props) {
                    if (def?.apply) def.apply(el, op.props);
                    else for (const [k, v] of Object.entries(op.props)) (el as any)[k] = v;
                }
            }
            elementMap.set(op.id, el);
            if (def) pvDefsById.set(op.id, def);
            break;
        }
        case "update-platform-view-props": {
            const el = elementMap.get(op.id);
            if (el) {
                const def = pvDefsById.get(op.id);
                if (def?.apply) def.apply(el, op.changedProps);
                else for (const [k, v] of Object.entries(op.changedProps)) (el as any)[k] = v;
            }
            break;
        }
        case "set-platform-view-visible": {
            const el = elementMap.get(op.id);
            if (el) el.style.display = op.visible ? "" : "none";
            break;
        }
        case "insert-child": {
            const child = elementMap.get(op.childId);
            if (!child) break;
            const parent = op.parentId === 0
                ? container
                : elementMap.get(op.parentId);
            if (!parent) break;
            // Adoptado (V09): el SSR ya posicionó el hijo en su padre —
            // insertarlo de nuevo sería no-op que invalida layout.
            if (ctx.adopt && child.parentElement === parent) break;
            // ADR-0129: virtualización nativa del browser solo para filas
            // de lista — en cabeceras o tarjetas sueltas pintaba en blanco
            // fuera de pantalla y hacía saltar el scroll.
            if (parent.getAttribute("data-elur-type") === "list") {
                (child.style as any).contentVisibility = "auto";
                (child.style as any).containIntrinsicSize = "auto 168px";
            }
            parent.insertBefore(child, parent.children[op.index] ?? null);
            // ADR-0117: foco declarado pendiente — se materializa al
            // conectar (update-semantics llegó antes del attach).
            if ((child as any).__elurFocus) {
                (child as any).__elurFocus = false;
                (child as HTMLElement).focus();
            }
            break;
        }
        case "delete-node": {
            const el = elementMap.get(op.id);
            // Purga de listeners del nodo antes de soltar el elemento —
            // el registry no puede crecer con nodos muertos (F01/F13).
            const nodeListeners = listeners?.get(op.id);
            if (el && nodeListeners) {
                for (const [, entry] of nodeListeners) releaseListener(el, entry);
            }
            listeners?.delete(op.id);
            applyStateStyles(el?.ownerDocument ?? container.ownerDocument, op.id, null);
            if (el) {
                // ADR-0023: exit animation — el nodo ya está muerto en el
                // IR (no llegarán más ops para él); el DOM se difiere:
                // animar con fill:forwards y remover al terminar.
                const exit = (el as any).__elurExit;
                if (exit && typeof el.animate === "function") {
                    // Consumir el flag ANTES de animar: el microtask de
                    // remove-child (ADR-0023 deferred detach) chequea el
                    // flag para no quitar la vista a media animación.
                    delete (el as any).__elurExit;
                    const anim = playExitAnimation(el, exit);
                    if (anim) {
                        // finished rechaza si la animación se cancela —
                        // remover igual (el nodo ya no existe en el IR).
                        anim.finished.catch(() => { })
                            .then(() => { el.remove(); elementMap.delete(op.id); });
                        break;
                    }
                }
                el.remove();
                elementMap.delete(op.id);
            }
            break;
        }
        case "remove-child": {
            // parentId 0 = container raíz (mismo convenio que insert-child).
            const parent = op.parentId === 0
                ? container
                : elementMap.get(op.parentId);
            const child = elementMap.get(op.childId);
            if (parent && child && child.parentNode === parent) {
                // ADR-0023: un hijo con exit-spec queda en el DOM — el
                // delete-node del mismo batch lo anima visible. Si el
                // delete no llega (pool/detach), el microtask post-flush
                // lo remueve como un detach normal.
                if ((child as any).__elurExit) {
                    queueMicrotask(() => {
                        if ((child as any).__elurExit &&
                            child.parentNode === parent) {
                            parent.removeChild(child);
                        }
                    });
                } else {
                    parent.removeChild(child);
                }
                // ADR-0013 parallax: si el padre es un shell, el hijo
                // detachado (sigue vivo en elementMap) puede re-insertarse
                // como overlay cuando llegue la op nav-* de este frame.
                if (parent.getAttribute("data-elur-type") === "shell") {
                    trackDetachedScreen(parent, child);
                }
            }
            break;
        }
        case "move-child": {
            const parent = elementMap.get(op.parentId);
            const child = elementMap.get(op.childId);
            if (parent && child) {
                parent.removeChild(child);
                parent.insertBefore(child, parent.children[op.index] ?? null);
            }
            break;
        }
        case "attach-event": {
            const el = elementMap.get(op.id);
            if (el) {
                const handler = handlers[op.handler];
                if (handler) {
                    if (op.event === "composition") {
                        // ADR-0109: un evento de vocabulario → tres
                        // listeners DOM (start/update/end); el guard de
                        // value/selection vive en los mismos hooks.
                        const comp = ensureComp(el);
                        comp.handler = (phase, text) => handler(makeEnvelope(
                            "composition" as EventName,
                            "user",
                            { phase, text } as EventDataMap[EventName],
                            Date.now(),
                        ));
                        let perNode = listeners?.get(op.id);
                        if (!perNode) {
                            perNode = new Map();
                            listeners?.set(op.id, perNode);
                        }
                        // Marker: el detach limpia el handler; los
                        // listeners DOM quedan (sostienen el deferral).
                        perNode.set(op.event, { domEvent: "composition", fn: () => { comp.handler = undefined; } });
                        break;
                    }
                    // ADR-0159: `pointer` = tres listeners DOM que
                    // comparten el emit (phase llega por e.type) —
                    // mismo patrón que composition.
                    if (op.event === "pointer") {
                        const emit = (e?: unknown) => {
                            handler(makeEnvelope(
                                "pointer" as EventName,
                                "user",
                                pickEventData("pointer", el, e as Event | undefined) as
                                EventDataMap[EventName],
                                Date.now(),
                            ));
                        };
                        const prev = listeners?.get(op.id)?.get(op.event);
                        if (prev) {
                            el.removeEventListener("pointerenter", prev.fn);
                            el.removeEventListener("pointerleave", prev.fn);
                            el.removeEventListener("pointermove", prev.fn);
                        }
                        el.addEventListener("pointerenter", emit);
                        el.addEventListener("pointerleave", emit);
                        el.addEventListener("pointermove", emit);
                        let perNode = listeners?.get(op.id);
                        if (!perNode) {
                            perNode = new Map();
                            listeners?.set(op.id, perNode);
                        }
                        perNode.set(op.event, { domEvent: "pointer", fn: emit });
                        break;
                    }
                    // ADR-0179: eventos compuestos — cada uno instala sus
                    // listeners y devuelve el dispose que el registro usa
                    // en detach/delete/reset.
                    if (op.event === "longPress" || op.event === "pan" ||
                        op.event === "pinch" || op.event === "submit" ||
                        op.event === "shortcut" || op.event === "refresh") {
                        const extra = op.payload !== undefined
                            ? JSON.parse(op.payload) as Record<string, unknown>
                            : {};
                        const ev = op.event as EventName;
                        const emit = (d: object) => handler(makeEnvelope(
                            ev, "user", { ...d, ...extra } as EventDataMap[EventName], Date.now(),
                        ));
                        const prev = listeners?.get(op.id)?.get(op.event);
                        if (prev) releaseListener(el, prev);
                        const dispose =
                            op.event === "longPress" ? attachLongPress(el, emit) :
                                op.event === "pan" ? attachPan(el, emit) :
                                    op.event === "pinch" ? attachPinch(el, emit) :
                                    op.event === "submit" ? attachSubmit(el, emit) :
                                        op.event === "refresh" ? attachRefresh(el, emit) :
                                            typeof extra.combo === "string"
                                                ? attachShortcut(el, extra.combo, () => emit({}))
                                                : () => { };
                        let perNode = listeners?.get(op.id);
                        if (!perNode) {
                            perNode = new Map();
                            listeners?.set(op.id, perNode);
                        }
                        perNode.set(op.event, { domEvent: op.event, fn: () => { }, dispose });
                        break;
                    }
                    const domEvent = mapEvent(op.event);
                    // Idempotente: re-attach del mismo (nodo,evento)
                    // reemplaza el listener anterior, nunca acumula.
                    // Orden: quitar el previo ANTES de añadir — si el fn
                    // es el mismo, removeEventListener tras add lo
                    // desconectaría.
                    const prev = listeners?.get(op.id)?.get(op.event);
                    if (prev) el.removeEventListener(prev.domEvent, prev.fn);
                    // ADR-0047: TODA entrega pasa por el envelope
                    // normalizado — la app recibe {v,event,origin,ts,data}
                    // igual que en Android; nunca el Event DOM crudo.
                    // origin:"user" — un set programático no dispara el
                    // listener DOM.
                    // ADR-0054: attach-event puede llevar `payload`
                    // (JSON objeto) — contexto del item para filas
                    // template de una lista; se mergea en `data` del
                    // envelope igual que en el host nativo.
                    const extra = op.payload !== undefined
                        ? JSON.parse(op.payload) as Record<string, unknown>
                        : undefined;
                    const fn = (e?: unknown) => {
                        // ADR-0204: un error que el fallback va a
                        // recuperar no llega a la app; el fallback corre
                        // en captura y ya marcó el estado.
                        if (op.event === "error" && el instanceof HTMLImageElement &&
                            imageState(el).suppressError) return;
                        // ADR-0179: el click que cierra un longPress o un
                        // pan no es un press (ni navega si es <a>).
                        if (op.event === "press" && consumeSuppressedClick(el)) {
                            (e as Event | undefined)?.preventDefault();
                            return;
                        }
                        // Enlace real (<a href>) del mismo origen: un clic plano
                        // lo resuelve el router — sin esto el navegador recargaría
                        // el documento. Ctrl/Meta/Shift/Alt, target externo u
                        // otro origen conservan la navegación nativa (ADR-0133).
                        const me = e as MouseEvent | undefined;
                        if (op.event === "press" && el instanceof HTMLAnchorElement &&
                            el.hasAttribute("href") && me && me.button === 0 &&
                            !me.metaKey && !me.ctrlKey && !me.shiftKey && !me.altKey &&
                            (!el.target || el.target === "_self") &&
                            (typeof location === "undefined" || el.origin === location.origin)) {
                            me.preventDefault();
                        }
                        handler(makeEnvelope(
                            op.event as EventName,
                            "user",
                            {
                                ...(pickEventData(op.event, el, e as Event | undefined) as
                                    Record<string, unknown>),
                                ...extra,
                            } as EventDataMap[EventName],
                            Date.now(),
                        ));
                    };
                    el.addEventListener(domEvent, fn as EventListener);
                    // Viewport inicial: el reconciler arranca con vh=0
                    // (ventana mínima) — el primer reporte la expande.
                    // Microtask para no reentrar en el apply en curso.
                    if (op.event === "scroll") queueMicrotask(() => fn());
                    let perNode = listeners?.get(op.id);
                    if (!perNode) {
                        perNode = new Map();
                        listeners?.set(op.id, perNode);
                    }
                    perNode.set(op.event, { domEvent, fn });
                }
            }
            break;
        }
        case "detach-event": {
            const el = elementMap.get(op.id);
            const entry = listeners?.get(op.id)?.get(op.event);
            // ADR-0109: composition desregistra solo el handler de app (los
            // hooks composition* guardan el deferral); ADR-0159: pointer
            // quita sus tres fases; ADR-0179: gestos/atajos su dispose.
            if (el && entry) releaseListener(el, entry);
            listeners?.get(op.id)?.delete(op.event);
            if (el) {
                el.removeAttribute(`data-elur-event-${op.event}`);
                el.removeAttribute(`data-elur-on-${op.event}`);
            }
            break;
        }
        case "reset-node": {
            // ADR-0057 (U03): estado efímero por item, no por holder —
            // al rebind del pool estructural se limpia todo lo que no se
            // deriva del IR antes de re-emitir los bindings del item
            // nuevo. Los listeners salientes se quitan primero: ningún
            // callback del reset puede despachar un handler viejo.
            const el = elementMap.get(op.id);
            if (!el) break;
            const perNode = listeners?.get(op.id);
            if (perNode) {
                for (const [ev, entry] of perNode) {
                    releaseListener(el, entry);
                    el.removeAttribute(`data-elur-event-${ev}`);
                    el.removeAttribute(`data-elur-on-${ev}`);
                }
                perNode.clear();
            }
            if (document.activeElement && el.contains(document.activeElement)) {
                (document.activeElement as HTMLElement).blur();
            }
            if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
                el.scrollTop = 0;
                el.scrollLeft = 0;
            }
            if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                el.value = el.defaultValue;
                el.setSelectionRange(0, 0);
            }
            if (el instanceof HTMLInputElement) el.checked = el.defaultChecked;
            el.getAnimations?.().forEach((a) => a.cancel());
            break;
        }
        case "nav-push": case "nav-pop": case "nav-replace": {
            // Gate de hidratación (V09): durante el replay inicial el DOM
            // ya está servido — animar la transición nav sería un flash.
            if (!ctx.hydrated || ctx.hydrated()) {
                applyNavTransition(op, elementMap);
            }
            break;
        }
        case "batch-update":
            for (const inner of op.ops) applyDomOp(inner, ctx);
            break;
        case "layout":
            break;
    }
}
