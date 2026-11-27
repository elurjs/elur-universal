/**
 * ADR-0127/0128 — hoja base del documento web.
 *
 * CONTRATO: la aplican el SSR universal (`<head>`), el montaje SPA y la
 * hidratación — idempotente por `style[data-elur-base]`. Alinea el
 * navegador con lo que el host Android ya hace con el mismo Display List:
 * - perfil L1 (ADR-0107): sin shrink implícito y sin mínimo por
 *   contenido (`min-*: 0`) — Yoga no tiene `min-size:auto`;
 * - widgets sin apariencia del UA (ADR-0125): botones, inputs y `hN`
 *   solo aportan semántica; `border: 0 solid` hace que `borderWidth`
 *   solo dibuje un borde sólido como en Android;
 * - el shell es el viewport: llena su contenedor y recorta en X, de modo
 *   que la pantalla entrante de una transición nunca crea scroll
 *   horizontal (ADR-0013).
 * DOM-free salvo `injectBaseCss`/`applyStateStyles` (los importa el servidor).
 */
import {
    composeTransformCss,
    STATE_STYLE_KEYS,
    STATE_STYLE_ORDER,
    TRANSFORM_STYLE_KEYS,
} from "../../ir/schema";
import type { StateStyleSpec } from "../../ir/schema";

export const ELUR_BASE_CSS =
    "*,*::before,*::after{box-sizing:border-box;border:0 solid;margin:0;padding:0}" +
    "html,body,#app,#root,[data-elur-root]{height:100%}" +
    // Paridad tipográfica (ADR-0125): sin esta base el navegador cae en
    // su serif de fábrica (Times) mientras Android/Linux usan la sans
    // del sistema — system-ui resuelve a la sans del sistema en todos.
    "html{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
    "-webkit-text-size-adjust:100%}" +
    "[data-elur-type]{flex-shrink:0;min-width:0;min-height:0}" +
    "[data-elur-type=\"shell\"]{display:flex;flex-direction:column;height:100%;" +
    "position:relative;overflow-x:clip}" +
    "h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit}" +
    "button,input:not([type=checkbox]):not([type=range]),textarea{font:inherit;color:inherit;" +
    "background:transparent;appearance:none;-webkit-appearance:none}" +
    "button{cursor:pointer;text-align:inherit}" +
    // button = acción rotulada: el contenido (el text absorbido como
    // <span> hijo) se centra como en Android/Linux — el UA lo alinearía
    // por text-align y este reset lo hereda de la row.
    "[data-elur-type=\"button\"]{display:inline-flex;align-items:center;" +
    "justify-content:center}" +
    "a{color:inherit;text-decoration:inherit}" +
    "img{display:block}" +
    "[data-elur-refreshing=\"true\"]::before{content:\"\";display:block;width:20px;height:20px;" +
    "margin:8px auto;border:2px solid currentColor;border-top-color:transparent;border-radius:9999px;" +
    "opacity:.7}" +
    "::placeholder{color:currentColor;opacity:.6}" +
    ":focus-visible{outline:2px solid currentColor;outline-offset:2px}" +
    "@media (prefers-reduced-motion:reduce){*,*::before,*::after{" +
    "animation-duration:.01ms!important;transition-duration:.01ms!important}}";

/** `<style>` listo para `<head>` (SSR). */
export const BASE_STYLE_TAG = `<style data-elur-base>${ELUR_BASE_CSS}</style>`;

/** Inserta la hoja base una sola vez (SPA, hidratación). */
export function injectBaseCss(doc: Document | null | undefined): void {
    if (!doc?.head || doc.head.querySelector("style[data-elur-base]")) return;
    const style = doc.createElement("style");
    style.setAttribute("data-elur-base", "");
    style.textContent = ELUR_BASE_CSS;
    doc.head.insertBefore(style, doc.head.firstChild);
}

// ADR-0131 · hoja gestionada de `stateStyle`.
// El estilo base del nodo viaja inline; las variantes por estado son
// reglas `[data-elur-id="N"]<selector>{…!important}` en un único
// <style data-elur-states> del documento — mismo texto en SSR (emitido
// por el aplicador HTML con el MISMO serializador) e hidratación.

const STATE_SELECTOR: Record<string, string> = {
    pressed: ":active",
    hovered: ":hover",
    focused: ":focus-visible",
    selected: '[aria-selected="true"]',
    disabled: '[aria-disabled="true"]',
};

const UNITLESS = new Set([
    "opacity", "fontWeight", "lineHeight", "letterSpacing",
    "scaleX", "scaleY", "rotate",
]);

function kebab(k: string): string {
    return k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

/** Estilo de estado → declaraciones `!important`; claves fuera de
 *  STATE_STYLE_KEYS se descartan (un estado nunca re-layout). */
export function stateStyleDecls(style: Record<string, unknown>): string {
    const parts: string[] = [];
    const transforms: Record<string, unknown> = {};
    for (const k of Object.keys(style)) {
        if (!STATE_STYLE_KEYS.has(k)) continue;
        const v = style[k];
        if (v == null) continue;
        if (TRANSFORM_STYLE_KEYS.has(k)) { transforms[k] = v; continue; }
        const css = typeof v === "number" && !UNITLESS.has(k) ? `${v}px` : String(v);
        const prop = k === "backgroundGradient" ? "background-image" : kebab(k);
        parts.push(`${prop}:${css}!important`);
    }
    const tf = composeTransformCss(transforms);
    if (tf) parts.push(`transform:${tf}!important`);
    return parts.join(";");
}

/** Reglas CSS de un nodo: una por estado presente, en orden de
 *  prioridad creciente (a igualdad de especificidad gana la última). */
export function stateStyleRules(id: number, spec: StateStyleSpec): string {
    const out: string[] = [];
    for (const state of STATE_STYLE_ORDER) {
        const style = spec[state];
        if (!style) continue;
        const decls = stateStyleDecls(style as Record<string, unknown>);
        if (!decls) continue;
        const sel = `[data-elur-id="${id}"]${STATE_SELECTOR[state]}`;
        out.push(state === "hovered"
            ? `@media (hover:hover){${sel}{${decls}}}`
            : `${sel}{${decls}}`);
    }
    return out.join("");
}

const stateSheets = new WeakMap<Document, Map<number, StateStyleSpec>>();

function stateSheetEl(doc: Document): HTMLStyleElement {
    let el = doc.head.querySelector<HTMLStyleElement>("style[data-elur-states]");
    if (!el) {
        el = doc.createElement("style");
        el.setAttribute("data-elur-states", "");
        doc.head.appendChild(el);
    }
    return el;
}

function rebuildStateSheet(doc: Document): void {
    const reg = stateSheets.get(doc);
    let css = "";
    if (reg) for (const [id, spec] of reg) css += stateStyleRules(id, spec);
    stateSheetEl(doc).textContent = css;
}

/** Registra (o con null retira) las variantes de estado de un nodo en
 *  la hoja gestionada del documento. */
export function applyStateStyles(
    doc: Document, id: number, spec: StateStyleSpec | null | undefined,
): void {
    let reg = stateSheets.get(doc);
    if (spec == null) {
        if (!reg || !reg.delete(id)) return;
    } else {
        if (!reg) { reg = new Map(); stateSheets.set(doc, reg); }
        reg.set(id, spec);
    }
    rebuildStateSheet(doc);
}
