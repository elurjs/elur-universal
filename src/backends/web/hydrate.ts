// Hydration cliente — Capa 4 web, lado browser.
// Adopta el DOM servido por SSR por data-elur-id (ADR-0019): el reconciler
// re-corre el MISMO IR con el MISMO idMap/idPrefix → cada create-node con
// id N adopta `[data-elur-id="N"]` en vez de crear. Mismatch → create
// (degrada, no rompe). update-* se aplican igual (idempotentes).
//
// Router: `elur-nav-state` lleva el stack del servidor; el replay vía
// router.push regenera entry-1..N (mismo counter reset) → cada pantalla
// recupera su idPrefix. El history adapter nace en modo hydrate:
// los commits del replay hacen replaceState (el navegador ya está en
// la URL — no hay entradas que añadir).

import type { Signal } from "@elurjs/core/signals";
import type { DisplayOp, IdMap } from "../../transport/format";
import { createDisplayListBatcher } from "./batcher";
import { applyNavTransition, applyTransformKey, attachSwipeBack, isTransformKey, playAnimation, playExitAnimation, replayCanvas, trackDetachedScreen } from "./index";
import { createScreenHost } from "../../router/screen-host";
import { createRouter, defineRoutes, resetEntryCounter } from "../../router";
import { createWebHistoryAdapter } from "../../adapters/web-history";
import type { SSRNavPayload } from "../../adapters/ssr-resolver";
import type { RouteRecord, ShellDef } from "../../router/types";

export type HydrateOptions = {
    container: HTMLElement;
    routes: RouteRecord[];
    shells?: ShellDef[];
    shellId?: string;
    handlers?: Record<string, (e?: unknown) => void>;
    /**
     * Importer para `meta.layouts` de las rutas — debe resolver las
     * mismas rutas que el servidor (en bundles: mapa path→import()).
     */
    importer?: (path: string) => Promise<unknown>;
};

type VNodeEl = HTMLElement;

const UNITLESS_CSS = new Set([
    "flexGrow", "flexShrink", "opacity", "fontWeight",
    "lineHeight", "zIndex", "order", "zoom",
]);

function mapEvent(event: string): string {
    const map: Record<string, string> = {
        press: "click",
        hover: "mouseenter",
        focus: "focus",
        blur: "blur",
        input: "input",
        contextMenu: "contextmenu",
        select: "select",
        pan: "pointerdown",
    };
    return map[event] ?? event;
}

function applyStyle(el: HTMLElement, style: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(style)) {
        if (isTransformKey(key)) {
            applyTransformKey(el, key, value);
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

// Materialización shell tabs — en hidratación ADOPTA el <nav> servido
// (ya existe en el HTML SSR) y solo enlaza handlers.
function materializeShell(
    el: HTMLElement,
    def: { kind?: string; tabs?: Array<{ id: string; label: string }> },
    handlers: Record<string, (e: Event) => void>,
) {
    if (def.kind !== "tabs" || !def.tabs) return;
    el.style.display = "flex";
    el.style.flexDirection = "column";
    el.style.minHeight = "100vh";

    let nav = el.querySelector("[data-elur-tabbar]") as HTMLElement | null;
    if (!nav) {
        // Mismatch SSR (sin tabbar servida) → crearla (degrada).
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

function applyHydratingOp(
    op: DisplayOp,
    elementMap: Map<number, HTMLElement>,
    handlers: Record<string, (e: Event) => void>,
    container: HTMLElement,
    isHydrated?: () => boolean,
) {
    switch (op.op) {
        case "create-node": {
            // ADOPT: buscar el nodo servido por SSR por data-elur-id.
            let el = container.querySelector<VNodeEl>(`[data-elur-id="${op.id}"]`);
            if (!el) {
                el = document.createElement(mapType(op.type));
                el.setAttribute("data-elur-id", String(op.id));
                el.setAttribute("data-elur-type", op.type);
                if (op.type === "column" || op.type === "row") {
                    el.style.display = "flex";
                    el.style.flexDirection = op.type === "row" ? "row" : "column";
                }
                if (op.type === "switch") {
                    (el as HTMLInputElement).type = "checkbox";
                    el.setAttribute("role", "switch");
                } else if (op.type === "slider") {
                    (el as HTMLInputElement).type = "range";
                } else if (op.type === "text-input") {
                    (el as HTMLInputElement).type = "text";
                }
            }
            elementMap.set(op.id, el);
            break;
        }
        case "create-platform-view": {
            let el = container.querySelector<VNodeEl>(`[data-elur-id="${op.id}"]`);
            if (!el) {
                el = document.createElement("div");
                el.setAttribute("data-elur-id", String(op.id));
            }
            elementMap.set(op.id, el);
            break;
        }
        case "update-text": {
            const el = elementMap.get(op.id);
            if (el && el.textContent !== op.value) el.textContent = op.value;
            break;
        }
        case "update-style": {
            const el = elementMap.get(op.id);
            if (el) applyStyle(el, op.style as any);
            break;
        }
        case "update-props": {
            const got = elementMap.get(op.id);
            if (!got) break;
            // `as`: en SSR el nodo adoptado ya tiene el tag correcto
            // (no-op); en mismatch/client-only se hace swap (paridad con
            // backends/web).
            const asVal = op.changedProps["as"];
            const el = typeof asVal === "string" && got.tagName.toLowerCase() !== asVal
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
            for (const [key, value] of Object.entries(op.changedProps)) {
                if (key === "as") {
                    // aplicado arriba
                } else if (key === "draw" && el instanceof HTMLCanvasElement) {
                    replayCanvas(el, value);
                } else if (key === "animate") {
                    // ADR-0023: animación declarativa → WAAPI (también
                    // durante adopción — un animate estático del SSR se
                    // reproduce una vez al hidratar, igual que al montar).
                    playAnimation(el, value);
                } else if (key === "animate-exit") {
                    (el as any).__elurExit = value;
                } else if (key === "label") {
                    if (el instanceof HTMLImageElement) el.alt = String(value);
                    else el.setAttribute("aria-label", String(value));
                } else if (key === "accessible") {
                    if (value === false || value === "false") el.setAttribute("aria-hidden", "true");
                    else el.removeAttribute("aria-hidden");
                } else if (key === "keyboard" && el instanceof HTMLInputElement) {
                    const t = { email: "email", number: "number", decimal: "text", phone: "tel", url: "url", password: "password", default: "text" } as Record<string, string>;
                    el.type = t[String(value)] ?? "text";
                    const im = { decimal: "decimal", number: "numeric", phone: "tel", email: "email", url: "url" } as Record<string, string>;
                    if (im[String(value)]) el.setAttribute("inputmode", im[String(value)]);
                    else el.removeAttribute("inputmode");
                } else if (key === "autocomplete" && el instanceof HTMLInputElement) {
                    el.setAttribute("autocomplete", String(value));
                } else if (key === "enterkey" && el instanceof HTMLInputElement) {
                    el.setAttribute("enterkeyhint", String(value));
                } else if (key === "maxlength" && el instanceof HTMLInputElement) {
                    el.maxLength = Number(value) || -1;
                } else if (key === "selection" && el instanceof HTMLInputElement) {
                    const sel = value as { start?: number; end?: number } | null;
                    if (sel && typeof sel.start === "number") {
                        el.setSelectionRange(sel.start, sel.end ?? sel.start);
                    }
                } else if (key === "shell") {
                    materializeShell(el, value as any, handlers);
                } else if (key === "placeholder") {
                    (el as HTMLInputElement).placeholder = String(value);
                } else if (key === "value") {
                    const input = el as HTMLInputElement;
                    if (input.value !== String(value)) input.value = String(value);
                } else {
                    (el as any)[key] = value;
                }
            }
            break;
        }
        case "update-platform-view-props": {
            const el = elementMap.get(op.id);
            if (el) {
                for (const [k, v] of Object.entries(op.changedProps)) (el as any)[k] = v;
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
            const parent = op.parentId === 0 ? container : elementMap.get(op.parentId);
            if (!parent) break;
            // Adoptado: el hijo ya está dentro — no-op (idempotente).
            if (child.parentElement === parent) break;
            parent.insertBefore(child, parent.children[op.index] ?? null);
            break;
        }
        case "remove-child": {
            const parent = elementMap.get(op.parentId);
            const child = elementMap.get(op.childId);
            if (parent && child && child.parentNode === parent) {
                parent.removeChild(child);
                // ADR-0013 parallax: detached de shell → candidato a
                // overlay saliente cuando llegue la op nav-* del frame.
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
        case "delete-node": {
            const el = elementMap.get(op.id);
            if (el) {
                const exit = (el as any).__elurExit;
                if (exit && typeof el.animate === "function") {
                    const anim = playExitAnimation(el, exit);
                    if (anim) {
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
        case "attach-event": {
            const el = elementMap.get(op.id);
            const handler = handlers[op.handler];
            if (el && handler) el.addEventListener(mapEvent(op.event), handler);
            break;
        }
        case "detach-event": {
            const el = elementMap.get(op.id);
            if (el) el.removeAttribute(`data-elur-on-${op.event}`);
            break;
        }
        // nav-*/layout: hints de transición/posición — el DOM ya posiciona.
        // nav-* sí anima post-hidratación (isHydrated()): durante el
        // replay inicial animaría el contenido adoptado.
        case "nav-push": case "nav-pop": case "nav-replace":
            if (isHydrated?.()) applyNavTransition(op, elementMap);
            break;
        case "layout":
            break;
        case "batch-update":
            for (const inner of op.ops) applyHydratingOp(inner, elementMap, handlers, container, isHydrated);
            break;
    }
}

function mapType(type: string): string {
    const map: Record<string, string> = {
        column: "div", row: "div", text: "span", button: "button",
        image: "img", "text-input": "input", "scroll-view": "div",
        switch: "input", slider: "input", list: "div", canvas: "canvas",
        shell: "div", "platform-view": "div",
    };
    return map[type] ?? "div";
}

/**
 * Hidrata el DOM servido por `renderUniversalBody` (ADR-0019).
 * - Lee `elur-nav-state` y `elur-data` del documento.
 * - Re-siembra el router (entry-1..N → mismos idPrefix que el servidor).
 * - Crea el ScreenHost: su reconciler re-corre el MISMO IR → cada
 *   create-node con id N adopta `[data-elur-id="N"]` (nunca recrea).
 * - El history adapter nace en modo hydrate: los commits del replay
 *   inicial hacen replaceState (la URL ya es la correcta).
 */
export async function hydrateUniversal(opts: HydrateOptions): Promise<void> {
    const { container, routes, shells = [] } = opts;
    const handlers = opts.handlers ?? {};

    const navEl = document.getElementById("elur-nav-state");
    const dataEl = document.getElementById("elur-data");
    const nav: SSRNavPayload | null = navEl?.textContent
        ? JSON.parse(navEl.textContent)
        : null;
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : undefined;

    const router = createRouter({
        routes: defineRoutes(routes),
        shells,
    });

    const elementMap = new Map<number, HTMLElement>();
    // Página no-universal (html`` de kit): en cliente equivale a
    // navegación de documento. Durante el replay inicial es no-op —
    // kit ya sirvió esa página renderizada. El mismo flag gatea las
    // transiciones nav-*: durante el replay el DOM ya está servido.
    let hydrated = false;
    const isHydrated = () => hydrated;
    const onDelegate = (entry: { match: { url: string } }) => {
        if (hydrated && typeof location !== "undefined") {
            location.assign(entry.match.url);
        }
    };
    const batcher = createDisplayListBatcher((op) =>
        applyHydratingOp(op, elementMap, handlers as any, container, isHydrated));

    const host = createScreenHost({
        router,
        routes,
        emit: (op) => batcher.emit(op),
        handlers,
        shells,
        shellId: opts.shellId,
        data,
        // La data SSR pertenece al top servido (R3.6) — el resto de
        // entries con loader fetchea la suya al montar (navegación SPA).
        dataUrl: nav?.current?.url,
        loadData: async ({ url }) => {
            const res = await fetch(
                `/__elur-js/data?url=${encodeURIComponent(url)}`);
            if (!res.ok) return undefined;
            return ((await res.json()) as { data?: unknown }).data;
        },
        importer: opts.importer,
        onDelegate,
    });

    // Swipe-back interactivo (ADR-0013): el recognizer vive en el shell
    // (adoptado del HTML SSR); begin/cancel son preview ops del host,
    // commit = router.back con transition none (el gesto ya colocó las
    // pantallas). Se ata al final de hydrate: el shell existe ya en el
    // elementMap y el gesto no puede dispararse antes.
    const wireSwipeBack = () => {
        const shellEl = container.querySelector<HTMLElement>("[data-elur-type='shell']");
        if (shellEl) {
            attachSwipeBack(shellEl, {
                begin: () => host.popPreview(),
                commit: () => { void router.back({ transition: { kind: "none" } }); },
                cancel: () => host.cancelPopPreview(),
            }, elementMap);
        }
    };

    if (!nav || !nav.current) {
        // Sin payload SSR → render normal client-side (degradado):
        // el push a la URL actual monta la pantalla fresca.
        const history = createWebHistoryAdapter();
        router.connect(history);
        await router.push(location.pathname + location.search);
        await host.settled();
        batcher.flushSync();
        hydrated = true;
        wireSwipeBack();
        return;
    }

    // History adapter: modo hydrate durante el replay del stack SSR,
    // luego normal. `data` (loader) llega al factory via ctx en
    // screen-host (el script elur-data lo serializó el servidor).
    const history = createWebHistoryAdapter({ hydrate: true });
    router.connect(history);

    // Replay del stack SSR → entry-1..N (mismo orden → mismos idPrefix).
    resetEntryCounter();
    for (const entry of nav.stack) {
        await router.push(entry.url);
    }
    await host.settled();
    history.endHydration();
    batcher.flushSync();
    hydrated = true;
    wireSwipeBack();
}
