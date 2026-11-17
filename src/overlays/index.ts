// src/overlays/index.ts — overlays declarativos DOM-free (ADR-0200).
//
// Un overlay no es un nodo dentro de la pantalla: vive en un host
// persistente del shell (encima de las pantallas) y sobrevive a
// router.push/pop. El ScreenHost instala el binding con
// `setOverlayHost`; `createModal`/`createBottomSheet`/`createToast` solo
// construyen UIResult y delegan el ciclo de vida.
//
// Contrato:
//   - modal/bottom sheet: fondo `accessible:false` (inert), back
//     interceptado antes del router y foco restaurado al cerrar.
//   - toast: host independiente, `live:"polite"`, no bloquea el resto
//     de la UI y se autodestruye.
//   - sin ScreenHost montado, abrir lanza un error explícito (nunca un
//     overlay huérfano invisible).

import { signal, type Signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../ir/ui";
import { createNodeRef, type NodeRect } from "../runtime/environment";
import type { EventEnvelope } from "../events";
import { mountEnvelope } from "../sdui/envelope";
import type { SduiEnvelope, ValidateOpts } from "../sdui/envelope";
import type { IntentContext } from "../sdui/intents";

export type OverlayHostKind = "modal" | "toast";

export interface OverlayMountOptions {
    /** Bloquea el fondo y registra back interceptor. */
    modal?: boolean;
    /** `false` = back no cierra (el modal sigue abierto). */
    dismissible?: boolean;
    /** `true` = el host de toasts (abajo, no full-screen). */
    host?: OverlayHostKind;
    /** Back del sistema cuando el overlay está en la cima. `true` =
     *  consumido. Lo instala el ScreenHost si es modal. */
    onBack?: () => boolean;
    onClose?: () => void;
}

export interface OverlayHandle {
    close(): void;
}

/** Binding que instala `createScreenHost` — una app tiene un host. */
export interface OverlayHostBinding {
    mount(result: UIResult, opts: OverlayMountOptions): OverlayHandle;
    /** true = el back fue consumido por un overlay/guard. */
    handleBack(): boolean;
    /** Interceptor LIFO para guards de pantalla (devuelve dispose). */
    pushBackInterceptor(fn: () => boolean): () => void;
}

const OVERLAY_HOST_KEY = Symbol.for("elur.overlays.host");

function getOverlayHostSlot(): OverlayHostBinding | null {
    return ((globalThis as Record<symbol, unknown>)[OVERLAY_HOST_KEY] as OverlayHostBinding | null | undefined) ?? null;
}

function setOverlayHostSlot(v: OverlayHostBinding | null): void {
    (globalThis as Record<symbol, unknown>)[OVERLAY_HOST_KEY] = v;
}

/** Instala el host de overlays del ScreenHost vigente. */
export function setOverlayHost(host: OverlayHostBinding | null): void {
    setOverlayHostSlot(host);
}

/** Retira el host solo si sigue siendo el vigente (un segundo
 *  ScreenHost no debe quedar sin host al disponer el primero). */
export function clearOverlayHost(host: OverlayHostBinding): void {
    if (getOverlayHostSlot() === host) setOverlayHostSlot(null);
}

export function overlayHostAvailable(): boolean {
    return getOverlayHostSlot() !== null;
}

function requireHost(): OverlayHostBinding {
    const cur = getOverlayHostSlot();
    if (!cur) {
        throw new Error(
            "[elur/overlays] no hay ScreenHost montado — abre el overlay " +
            "dentro de una app routed (mountApp/mountWebApp)");
    }
    return cur;
}

export interface ModalController<T = unknown> {
    readonly isOpen: Signal<boolean>;
    open(): Promise<T | undefined>;
    close(result?: T): void;
    dismiss(result?: T): void;
}

export interface ModalOptions {
    /** Default true. */
    dismissible?: boolean;
}

export interface BottomSheetOptions extends ModalOptions {
    /** Altura máxima como porcentaje del viewport (default 80). */
    maxHeightPercent?: number;
    /** Drag vertical para cerrar (default true — ADR-0200). El gesto
     *  `pan` del sheet traslada `translateY`; al soltar, `dy` acumulado
     *  >= `closeThreshold` cierra (si `dismissible`), si no vuelve a 0. */
    dragToDismiss?: boolean;
    /** Desplazamiento acumulado (unidades lógicas) que confirma el
     *  cierre por drag. Default 96. */
    closeThreshold?: number;
}

export type PopoverPlacement = "top" | "bottom";

export interface AnchoredPopoverOptions extends ModalOptions {
    /** Ancla de posición: un NodeRef del disparador (se mide con
     *  `measureInWindow` al abrir) o un rect ya medido. Sin ancla el
     *  popover se comporta como un modal centrado. */
    anchor?: { measureInWindow(): Promise<NodeRect> } | NodeRect;
    /** Default "bottom". `top` posiciona sobre el ancla tras medir el
     *  propio popover (segunda medida post-mount). */
    placement?: PopoverPlacement;
    /** Separación respecto del ancla (unidades lógicas, default 8). */
    gap?: number;
    /** Ancho máximo del popover (default 320). */
    maxWidth?: number;
}

export interface AnchoredTooltipOptions {
    anchor?: AnchoredPopoverOptions["anchor"];
    placement?: PopoverPlacement;
    gap?: number;
    /** ms; default 2000. 0 = manual (la app lo cierra). */
    duration?: number;
}

export interface ToastOptions {
    /** ms; default 3000. 0 = no autodestruir. */
    duration?: number;
    tone?: "neutral" | "success" | "warning" | "danger";
    action?: { label: string; onPress: () => void };
}

const TONE_BG: Record<string, string> = {
    neutral: "#1f2937",
    success: "#166534",
    warning: "#92400e",
    danger: "#991b1b",
};

function modalFrame(
    content: UIResult,
    close: () => void,
    dismissible: boolean,
): UIResult {
    return ui`
        <column style=${{
            position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
            zIndex: 1000, justifyContent: "center", alignItems: "center",
            padding: 24,
        }}>
            <column
                style=${{
                    position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
                    backgroundColor: "rgba(0,0,0,0.45)",
                }}
                @press=${() => { if (dismissible) close(); }}
            />
            <column style=${{
                width: "100%", maxWidth: 480, padding: 20,
                borderRadius: 16, backgroundColor: "#ffffff", gap: 12,
            }}>
                ${content}
            </column>
        </column>
    `;
}

function sheetFrame(
    content: UIResult,
    close: () => void,
    dismissible: boolean,
    maxHeightPercent: number,
    drag: { enabled: boolean; threshold: number },
): UIResult {
    const dragY = signal(0);
    const onPan = (e: EventEnvelope<"pan">): void => {
        if (!drag.enabled) return;
        const d = e.data;
        if (d.phase === "move") {
            dragY.value = Math.max(0, d.dy);
        } else if (d.phase === "end") {
            if (dismissible && d.dy >= drag.threshold) close();
            else dragY.value = 0;
        } else if (d.phase === "cancel") {
            dragY.value = 0;
        }
    };
    return ui`
        <column style=${{
            position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
            zIndex: 1000, justifyContent: "flex-end",
        }}>
            <column
                style=${{
                    position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
                    backgroundColor: "rgba(0,0,0,0.45)",
                }}
                @press=${() => { if (dismissible) close(); }}
            />
            <column
                @pan=${onPan}
                style=${{
                    width: "100%", maxHeight: `${maxHeightPercent}%`,
                    padding: 20, borderTopLeftRadius: 20,
                    borderTopRightRadius: 20, backgroundColor: "#ffffff",
                    gap: 12, translateY: dragY,
                }}>
                ${drag.enabled
                    ? ui`<column style=${{
                        width: 40, height: 4, borderRadius: 2,
                        backgroundColor: "#d1d5db", alignSelf: "center",
                    }} />`
                    : ui`<text></text>`}
                ${content}
            </column>
        </column>
    `;
}

function toastFrame(
    message: string,
    tone: ToastOptions["tone"],
    action: ToastOptions["action"],
    onActionDone: () => void,
): UIResult {
    return ui`
        <row
            label=${message}
            live="polite"
            style=${{
                padding: 12, borderRadius: 12, gap: 10,
                alignItems: "center", justifyContent: "space-between",
                backgroundColor: TONE_BG[tone ?? "neutral"],
            }}
        >
            <text style=${{ color: "#ffffff", fontSize: 14, flex: 1 }}>${message}</text>
            ${action
                ? ui`<button role="button" label=${action.label}
                        @press=${() => { action.onPress(); onActionDone(); }}
                        style=${{ padding: 6 }}>
                        <text style=${{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>${action.label}</text>
                    </button>`
                : ui`<text></text>`}
        </row>
    `;
}

function createModalLike<T>(
    render: (ctrl: { close: (result?: T) => void; dismiss: (result?: T) => void }) => UIResult,
    opts: ModalOptions & {
        frame: (
            content: UIResult, close: () => void, dismissible: boolean,
        ) => UIResult;
        /** Hook previo al mount (p.ej. medir el ancla de un popover). */
        prepare?: () => Promise<void> | void;
        /** Hook tras el mount (p.ej. medir el propio overlay). */
        afterMount?: () => void;
    },
): ModalController<T> {
    const isOpen = signal(false);
    let handle: OverlayHandle | null = null;
    let openPromise: Promise<T | undefined> | null = null;
    let resolveOpen: ((val: T | undefined) => void) | null = null;
    let settledResult: T | undefined = undefined;
    let hasResult = false;
    let mountPending = false;
    const settle = (val: T | undefined): void => {
        const res = resolveOpen;
        resolveOpen = null;
        openPromise = null;
        hasResult = false;
        settledResult = undefined;
        res?.(val);
    };
    const close = (result?: T): void => {
        if (!handle) {
            if (mountPending) {
                mountPending = false;
                isOpen.value = false;
                settle(result);
            }
            return;
        }
        settledResult = result;
        hasResult = true;
        const h = handle;
        handle = null;
        isOpen.value = false;
        h.close();
        settle(result);
    };
    const ctrl = { close, dismiss: close };
    return {
        isOpen,
        open(): Promise<T | undefined> {
            if (openPromise) return openPromise;
            const host = requireHost();
            const dismissible = opts.dismissible !== false;
            settledResult = undefined;
            hasResult = false;
            openPromise = new Promise<T | undefined>((resolve) => {
                resolveOpen = resolve;
            });
            const begin = (): void => {
                if (!mountPending) return;
                const content = opts.frame(render(ctrl), () => close(undefined), dismissible);
                handle = host.mount(content, {
                    modal: true,
                    dismissible,
                    onBack: () => {
                        if (dismissible) close(undefined);
                        return true;
                    },
                    onClose: () => {
                        handle = null;
                        isOpen.value = false;
                        settle(hasResult ? settledResult : undefined);
                    },
                });
                isOpen.value = true;
                opts.afterMount?.();
            };
            mountPending = true;
            const prep = opts.prepare?.();
            if (prep && typeof (prep as Promise<void>).then === "function") {
                void (prep as Promise<void>).then(begin);
            } else {
                begin();
            }
            return openPromise;
        },
        close,
        dismiss: close,
    };
}

/** Modal centrado con backdrop, inert del fondo, back interceptado y
 *  restauración de foco al cerrar. */
export function createModal<T = unknown>(
    render: (ctrl: { close: (result?: T) => void; dismiss: (result?: T) => void }) => UIResult,
    opts: ModalOptions = {},
): ModalController<T> {
    return createModalLike(render, {
        ...opts,
        frame: (content: UIResult, close: () => void, dismissible: boolean) =>
            modalFrame(content, close, dismissible),
    });
}

/** Bottom sheet (anclado abajo, backdrop dismissible, drag-to-dismiss
 *  con `pan` → `translateY`). El contrato de apertura/cierre/back es el
 *  mismo que el modal. */
export function createBottomSheet<T = unknown>(
    render: (ctrl: { close: (result?: T) => void; dismiss: (result?: T) => void }) => UIResult,
    opts: BottomSheetOptions = {},
): ModalController<T> {
    const max = opts.maxHeightPercent ?? 80;
    const drag = {
        enabled: opts.dragToDismiss !== false,
        threshold: opts.closeThreshold ?? 96,
    };
    return createModalLike(render, {
        ...opts,
        frame: (content: UIResult, close: () => void, dismissible: boolean) =>
            sheetFrame(content, close, dismissible, max, drag),
    });
}

function popoverFrame(
    content: UIResult,
    close: () => void,
    dismissible: boolean,
    pos: { top: Signal<number>; left: Signal<number> },
    anchored: boolean,
    maxWidth: number,
): { frame: UIResult; ref: ReturnType<typeof createNodeRef> } {
    const ref = createNodeRef();
    const bubble = {
        padding: 14, borderRadius: 12, gap: 8,
        backgroundColor: "#ffffff",
        borderWidth: 1, borderColor: "#e5e7eb",
    } as const;
    const frame = anchored
        ? ui`
            <column style=${{
                position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
                zIndex: 1000,
            }}>
                <column
                    style=${{
                        position: "absolute", top: 0, right: 0, bottom: 0,
                        left: 0, backgroundColor: "rgba(0,0,0,0.12)",
                    }}
                    @press=${() => { if (dismissible) close(); }}
                />
                <column ref=${ref} style=${{
                    position: "absolute", top: pos.top, left: pos.left,
                    maxWidth, ...bubble,
                }}>
                    ${content}
                </column>
            </column>
        `
        : modalFrame(content, close, dismissible);
    return { frame, ref };
}

async function resolveAnchorRect(
    anchor: AnchoredPopoverOptions["anchor"],
): Promise<NodeRect | null> {
    if (!anchor) return null;
    if (typeof (anchor as { measureInWindow?: unknown }).measureInWindow === "function") {
        return (await (anchor as { measureInWindow(): Promise<NodeRect> }).measureInWindow()) ?? null;
    }
    return anchor as NodeRect;
}

/** Popover anclado a un disparador (menú contextual ligero, ayuda
 *  emergente). No rota ni retiene foco como el modal, pero comparte
 *  backdrop dismissible e interceptación de back — semántica de
 *  `PopupWindow` en Android / `GtkPopover` aproximada. */
export function createAnchoredPopover<T = unknown>(
    render: (ctrl: { close: (result?: T) => void; dismiss: (result?: T) => void }) => UIResult,
    opts: AnchoredPopoverOptions = {},
): ModalController<T> {
    const gap = opts.gap ?? 8;
    const placement = opts.placement ?? "bottom";
    const pos = { top: signal(0), left: signal(0) };
    let anchorRect: NodeRect | null = null;
    let popRef: ReturnType<typeof createNodeRef> | null = null;
    const dismissible = opts.dismissible !== false;
    return createModalLike(render, {
        ...opts,
        frame: (content, close, d) => {
            const f = popoverFrame(content, close, d, pos, anchorRect !== null, opts.maxWidth ?? 320);
            popRef = f.ref;
            return f.frame;
        },
        prepare: opts.anchor === undefined
            ? undefined
            : async () => {
                  anchorRect = await resolveAnchorRect(opts.anchor);
                  if (anchorRect) {
                      pos.left.value = anchorRect.x;
                      pos.top.value = placement === "top"
                          ? anchorRect.y - gap
                          : anchorRect.y + anchorRect.height + gap;
                  }
              },
        afterMount: placement === "top" && opts.anchor !== undefined
            ? () => {
                  void popRef?.measureInWindow().then((m) => {
                      if (m && anchorRect) {
                          pos.top.value = anchorRect.y - m.height - gap;
                      }
                  });
              }
            : undefined,
    });
}

/** Tooltip no interactivo junto a un ancla (`live:"polite"`, sin
 *  inert ni back). La activación (longPress/hover) la decide la app;
 *  el tooltip solo renderiza y autodestruye. */
export function createAnchoredTooltip(
    message: string,
    opts: AnchoredTooltipOptions = {},
): { close(): void } {
    const host = requireHost();
    const gap = opts.gap ?? 8;
    const pos = { top: signal(0), left: signal(0) };
    let timer: ReturnType<typeof setTimeout> | null = null;
    let handle: OverlayHandle | null = null;
    let cancelled = false;
    const close = (): void => {
        cancelled = true;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        handle?.close();
        handle = null;
    };
    const frame = ui`
        <column style=${{
            position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
            zIndex: 1000,
        }}>
            <row
                label=${message}
                live="polite"
                style=${{
                    position: "absolute", top: pos.top, left: pos.left,
                    padding: 8, borderRadius: 8, maxWidth: 280,
                    backgroundColor: "#1f2937",
                }}>
                <text style=${{ color: "#ffffff", fontSize: 13 }}>${message}</text>
            </row>
        </column>
    `;
    void resolveAnchorRect(opts.anchor).then((rect) => {
        if (cancelled) return;
        const r = rect ?? { x: 16, y: 16, width: 0, height: 0 };
        pos.left.value = r.x;
        pos.top.value = (opts.placement ?? "bottom") === "top"
            ? Math.max(0, r.y - 36 - gap)
            : r.y + r.height + gap;
        handle = host.mount(frame, { modal: false });
        const duration = opts.duration ?? 2000;
        if (duration > 0) {
            timer = setTimeout(() => {
                timer = null;
                close();
            }, duration);
        }
    });
    return { close };
}

/** Monta un envelope SDUI como overlay (ADR-0200/0217): `mountEnvelope`
 *  baja el documento al mismo árbol IR y el OverlayHost gobierna el
 *  ciclo de vida — `modal:true` da backdrop/inert/back igual que un
 *  modal local; `host:"toast"` lo aparca en el host de toasts. */
export function mountSduiOverlay(
    env: SduiEnvelope,
    deps: Omit<IntentContext, "signals">,
    opts?: ValidateOpts & { mode?: "live" | "static" },
    mount?: OverlayMountOptions,
): OverlayHandle {
    const host = requireHost();
    const mounted = mountEnvelope(env, deps, opts);
    return host.mount(
        {
            document: mounted.document,
            signals: mounted.signals,
            handlers: mounted.handlers,
        },
        mount ?? { modal: true },
    );
}

/** Toast no bloqueante; vive en su host y se autodestruye. */
export function createToast(
    message: string,
    opts: ToastOptions = {},
): { close(): void } {
    const host = requireHost();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let handle: OverlayHandle | null = null;
    const closeToast = (): void => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        handle?.close();
    };
    handle = host.mount(
        toastFrame(message, opts.tone, opts.action, closeToast),
        { modal: false, host: "toast" },
    );
    const duration = opts.duration ?? 3000;
    if (duration > 0) {
        timer = setTimeout(() => {
            timer = null;
            handle?.close();
        }, duration);
    }
    return { close: closeToast };
}
