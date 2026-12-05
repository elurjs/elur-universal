// Aplicador SSR — Capa 4 web, lado servidor (DOM-free).
// Consume el MISMO stream de DisplayOps que el backend DOM y produce
// HTML semántico con data-elur-id por nodo — la hidratación cliente
// adopta los elementos por id (ADR-0019), nunca los recrea.
//
// Semántica por tipo (espejo de backends/web + mejoras `as`):
//   column/row → <div> flex  ·  text → <as ?? "span">  ·  button → <button>
//   text-input → <input type=text>  ·  switch → <input type=checkbox role=switch>
//   slider → <input type=range>  ·  image → <img>  ·  scroll-view/list → <div>
//   shell → <div> (+ <nav data-elur-tabbar> con <button data-elur-tab>)
//   platform-view → <div data-elur-pv="module:view" data-elur-pv-props="…">
//
// IDs: el renderer servidor corre el MISMO reconciler que el cliente con el
// MISMO idMap/idPrefix → el número en data-elur-id coincide 1:1 con el id
// que el reconciler cliente emitirá al hidratar. Adopción = querySelector.
//
// Eventos: `data-elur-on-<event>="<handler>"` — marcador introspectable
// (SSR no ejecuta handlers; el cliente enlaza via attach-event al hidratar).

import type { DisplayOp } from "../transport/format";
import { liveRegionValue } from "../ir/semantics";
import { composeTransformCss, TRANSFORM_STYLE_KEYS } from "../ir/schema";
import { spanTree, validateTextSpans } from "../ir/schema";
import type { StateStyleSpec, TextSpan, TextSpanNode } from "../ir/schema";
import { stateStyleRules } from "../backends/web/base-css";
import type { Style } from "../ir/schema";

type VNode = {
    id: number;
    type: string;                        // IR type (determina tag/semántica)
    attrs: Record<string, string>;       // atributos HTML
    style: Record<string, string>;       // kebab-case CSS text
    children: VNode[];
    text?: string;
    spans?: readonly TextSpan[];         // ADR-0147: rangos inline
    as?: string;                         // prop `as` (text → h1/p/…)
    events: Record<string, string>;      // event → handler name (data-elur-on-*)
    pvProps?: Record<string, unknown>;   // platform-view props
    visible?: boolean;                   // set-platform-view-visible
    transform?: Record<string, unknown>; // ADR-0038 partes → CSS transform
};

const UNITLESS_CSS = new Set([
    "flexGrow", "flexShrink", "opacity", "fontWeight",
    "lineHeight", "zIndex", "order", "zoom", "aspectRatio",
    "gridColumn", "gridRow",
    "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd",
]);

const VOID_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function kebab(s: string): string {
    return s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

function cssValue(key: string, value: number | string): string {
    return typeof value === "number" && !UNITLESS_CSS.has(key)
        ? `${value}px`
        : String(value);
}

export function createHtmlApplicator() {
    const nodes = new Map<number, VNode>();
    // padres de cada nodo (insert/remove/move) — parentId=0 = raíz del
    // documento servido (la pantalla top cuelga del shell, id=1).
    const parents = new Map<number, number>();
    const detached = new Set<number>();    // remove-child = detach (conserva)
    // ADR-0131: specs stateStyle por nodo → una hoja gestionada con el
    // MISMO serializador que el runtime web (`stateStyleRules`).
    const stateSpecs = new Map<number, StateStyleSpec>();

    function getNode(id: number): VNode | undefined {
        return nodes.get(id);
    }

    function apply(op: DisplayOp): void {
        switch (op.op) {
            case "create-node": {
                const n: VNode = {
                    id: op.id, type: op.type,
                    attrs: {
                        "data-elur-id": String(op.id),
                        "data-elur-type": op.type,
                    },
                    style: {}, children: [], events: {},
                };
                // Containing block Yoga (V09 — paridad con mount): los
                // hijos con position:absolute anclan al padre, no a un
                // ancestro posicionado lejano. Un position del style de
                // la app (update-style posterior) gana.
                n.style["position"] = "relative";
                if (op.type === "column" || op.type === "row") {
                    n.style["display"] = "flex";
                    n.style["flex-direction"] = op.type === "row" ? "row" : "column";
                }
                if (op.type === "switch") {
                    n.attrs["type"] = "checkbox";
                    n.attrs["role"] = "switch";
                } else if (op.type === "slider") {
                    n.attrs["type"] = "range";
                } else if (op.type === "text-input") {
                    n.attrs["type"] = "text";
                } else if (op.type === "scroll-view") {
                    n.style["overflow"] = "auto";
                    n.attrs["data-elur-scroll"] = "";
                }
                nodes.set(op.id, n);
                break;
            }
            case "create-platform-view": {
                const n: VNode = {
                    id: op.id, type: "platform-view",
                    attrs: {
                        "data-elur-id": String(op.id),
                        "data-elur-type": `platform-view:${op.module}/${op.view}`,
                        "data-elur-pv": `${op.module}:${op.view}`,
                    },
                    style: {}, children: [], events: {},
                    pvProps: op.props ?? {},
                };
                nodes.set(op.id, n);
                break;
            }
            case "update-text": {
                const n = getNode(op.id);
                if (n) n.text = op.value;
                break;
            }
            case "update-style": {
                const n = getNode(op.id);
                if (!n) break;
                for (const [k, v] of Object.entries(op.style as Style)) {
                    // ADR-0038/V09: transform keys se acumulan por parte
                    // (update-style es parcial) y se componen a una sola
                    // propiedad `transform` al serializar — el HTML
                    // servido coincide con el estilo que mount/hydrate
                    // produce en el elemento. null retira la parte.
                    if (TRANSFORM_STYLE_KEYS.has(k)) {
                        const t = (n.transform ??= {});
                        if (v == null) delete t[k];
                        else t[k] = v;
                        continue;
                    }
                    if (v == null) continue;
                    n.style[kebab(k)] = cssValue(k, v as number | string);
                }
                break;
            }
            case "update-semantics": {
                // ADR-0108: a11y como op dedicada — misma
                // materialización que el runtime web (aria-*).
                const n = getNode(op.id);
                if (!n) break;
                for (const [k, v] of Object.entries(op.semantics)) {
                    if (k === "label") {
                        if (v == null) {
                            delete n.attrs["aria-label"]; delete n.attrs["alt"];
                        } else if (n.type === "image") {
                            n.attrs["alt"] = String(v);
                        } else {
                            n.attrs["aria-label"] = String(v);
                        }
                    } else if (k === "accessible") {
                        if (v === false || v === "false") n.attrs["aria-hidden"] = "true";
                        else delete n.attrs["aria-hidden"];
                    } else if (k === "role") {
                        if (v == null) delete n.attrs["role"];
                        else n.attrs["role"] = String(v);
                    } else if (k === "live") {
                        const lv = liveRegionValue(v);
                        if (lv) n.attrs["aria-live"] = lv === 2 ? "assertive" : "polite";
                        else delete n.attrs["aria-live"];
                    } else if (k === "checked") {
                        // ADR-0117: SSR no puede fijar propiedad DOM —
                        // aria-checked es la representación declarativa.
                        // "mixed" (ADR-0152) es atributo directo.
                        if (v == null) delete n.attrs["aria-checked"];
                        else if (v === "mixed") n.attrs["aria-checked"] = "mixed";
                        else n.attrs["aria-checked"] = String(v === true || v === "true");
                    } else if (k === "selected") {
                        if (v == null) delete n.attrs["aria-selected"];
                        else n.attrs["aria-selected"] = String(v === true || v === "true");
                    } else if (k === "disabled") {
                        const off = v === true || v === "true";
                        if (v == null || !off) {
                            delete n.attrs["aria-disabled"]; delete n.attrs["disabled"];
                        } else {
                            n.attrs["aria-disabled"] = "true"; n.attrs["disabled"] = "";
                        }
                    } else if (k === "hint") {
                        if (v == null) {
                            delete n.attrs["aria-placeholder"]; delete n.attrs["aria-description"];
                        } else if (n.type === "text-input") {
                            n.attrs["aria-placeholder"] = String(v);
                        } else {
                            n.attrs["aria-description"] = String(v);
                        }
                    } else if (k === "expanded") {
                        // ADR-0152
                        if (v == null) delete n.attrs["aria-expanded"];
                        else n.attrs["aria-expanded"] = String(v === true || v === "true");
                    } else if (k === "invalid") {
                        if (v == null || v === false || v === "false") {
                            delete n.attrs["aria-invalid"];
                        } else if (v === "grammar" || v === "spelling") {
                            n.attrs["aria-invalid"] = String(v);
                        } else {
                            n.attrs["aria-invalid"] = "true";
                        }
                    } else if (k === "required") {
                        const on = v === true || v === "true";
                        if (v == null || !on) {
                            delete n.attrs["aria-required"]; delete n.attrs["required"];
                        } else {
                            n.attrs["aria-required"] = "true";
                            if (n.type === "text-input") n.attrs["required"] = "";
                        }
                    } else if (k === "valueMin") {
                        if (v == null) delete n.attrs["aria-valuemin"];
                        else n.attrs["aria-valuemin"] = String(v);
                    } else if (k === "valueMax") {
                        if (v == null) delete n.attrs["aria-valuemax"];
                        else n.attrs["aria-valuemax"] = String(v);
                    } else if (k === "valueNow") {
                        if (v == null) delete n.attrs["aria-valuenow"];
                        else n.attrs["aria-valuenow"] = String(v);
                    } else if (k === "valueText") {
                        if (v == null) delete n.attrs["aria-valuetext"];
                        else n.attrs["aria-valuetext"] = String(v);
                    } else if (k === "focusable") {
                        const on = v === true || v === "true";
                        if (v == null) delete n.attrs["tabindex"];
                        else n.attrs["tabindex"] = on ? "0" : "-1";
                    }
                    // focused: acción runtime — sin representación SSR.
                    // actions: contrato de interacción — sin markup SSR.
                }
                break;
            }
            case "update-props": {
                const n = getNode(op.id);
                if (!n) break;
                for (const [k, v] of Object.entries(op.changedProps)) {
                    if (k === "as") {
                        n.as = String(v);
                    } else if (k === "shell") {
                        // La materialización del shell se emite como markup
                        // hijo del vnode en serialize() (data-elur-tabbar).
                        n.attrs["data-elur-shell"] = JSON.stringify(v);
                    } else if (k === "value") {
                        // input/textarea: atributo value (estado inicial SSR)
                        n.attrs["value"] = String(v ?? "");
                    } else if (k === "keyboard") {
                        // ADR-0021: intención → type + inputmode semánticos
                        const t: Record<string, string> = { email: "email", number: "number", decimal: "text", phone: "tel", url: "url", password: "password" };
                        n.attrs["type"] = t[String(v)] ?? "text";
                        const im: Record<string, string> = { decimal: "decimal", number: "numeric", phone: "tel", email: "email", url: "url" };
                        if (im[String(v)]) n.attrs["inputmode"] = im[String(v)];
                    } else if (k === "autocomplete") {
                        n.attrs["autocomplete"] = String(v);
                    } else if (k === "enterkey") {
                        n.attrs["enterkeyhint"] = String(v);
                    } else if (k === "maxlength") {
                        n.attrs["maxlength"] = String(v);
                    } else if (k === "stateStyle") {
                        // ADR-0131: no es atributo — se emite como hoja.
                        if (v == null) stateSpecs.delete(n.id);
                        else stateSpecs.set(n.id, v as StateStyleSpec);
                    } else if (k === "spans") {
                        // ADR-0147: rangos inline — misma normalización
                        // DOM-free que el reconciler/runtime.
                        if (v == null) n.spans = undefined;
                        else n.spans = validateTextSpans(v);
                    } else if (k === "scrollTop") {
                        // ADR-0148: posición de scroll — no es atributo
                        // serializable (no existe markup equivalente;
                        // el restore lo aplica el backend post-mount).
                    } else if (k === "sticky") {
                        // ADR-0150: el equivalente serializable es CSS
                        // sticky — position+top inline (mismo resultado
                        // que el backend web con la prop viva).
                        const thr = v === true ? 0 : Number(v);
                        if (v === false || v === null || !Number.isFinite(thr)) {
                            n.style["position"] = "relative";
                            delete n.style["top"];
                        } else {
                            n.style["position"] = "sticky";
                            n.style["top"] = `${thr}px`;
                        }
                    } else if (k === "label") {
                        // §1.4 accesibilidad: img→alt, resto→aria-label
                        if (n.type === "image") n.attrs["alt"] = String(v);
                        else n.attrs["aria-label"] = String(v);
                    } else if (k === "accessible") {
                        if (v === false || v === "false") n.attrs["aria-hidden"] = "true";
                        else delete n.attrs["aria-hidden"];
                    } else if (v == null) {
                        delete n.attrs[k];
                    } else if (typeof v === "boolean") {
                        if (v) n.attrs[k] = "";
                        else delete n.attrs[k];
                    } else if (typeof v !== "object") {
                        n.attrs[k] = String(v);
                    }
                    // objetos no-stringables (def shell) → no serializan
                }
                break;
            }
            case "update-platform-view-props": {
                const n = getNode(op.id);
                if (n?.pvProps) Object.assign(n.pvProps, op.changedProps);
                break;
            }
            case "set-platform-view-visible": {
                const n = getNode(op.id);
                if (n) n.visible = op.visible;
                break;
            }
            case "insert-child": {
                const child = getNode(op.childId);
                const parent = getNode(op.parentId);
                if (!child || !parent) break;
                detached.delete(op.childId);
                const i = Math.min(op.index, parent.children.length);
                if (!parent.children.includes(child)) {
                    parent.children.splice(i, 0, child);
                }
                // Espejo del backend web (ADR-0129): solo filas de lista.
                if (parent.type === "list") {
                    child.style["content-visibility"] = "auto";
                    child.style["contain-intrinsic-size"] = "auto 168px";
                }
                parents.set(op.childId, op.parentId);
                break;
            }
            case "remove-child": {
                const parent = getNode(op.parentId);
                const child = getNode(op.childId);
                if (parent && child) {
                    const i = parent.children.indexOf(child);
                    if (i >= 0) parent.children.splice(i, 1);
                }
                detached.add(op.childId);   // detach conserva (ADR-0002)
                break;
            }
            case "move-child": {
                const parent = getNode(op.parentId);
                const child = getNode(op.childId);
                if (!parent || !child) break;
                const i = parent.children.indexOf(child);
                if (i >= 0) parent.children.splice(i, 1);
                parent.children.splice(Math.min(op.index, parent.children.length), 0, child);
                break;
            }
            case "delete-node": {
                const n = getNode(op.id);
                if (n) {
                    const pid = parents.get(op.id);
                    const p = pid !== undefined ? getNode(pid) : undefined;
                    if (p) {
                        const i = p.children.indexOf(n);
                        if (i >= 0) p.children.splice(i, 1);
                    }
                    nodes.delete(op.id);
                    parents.delete(op.id);
                    detached.delete(op.id);
                }
                break;
            }
            case "attach-event": {
                const n = getNode(op.id);
                if (n) n.events[op.event] = op.handler;
                break;
            }
            case "detach-event": {
                const n = getNode(op.id);
                if (n) delete n.events[op.event];
                break;
            }
            // nav-*/layout/batch: hints de cliente — el documento servido
            // solo necesita el árbol visible final.
            case "nav-push": case "nav-pop": case "nav-replace":
            case "layout":
                break;
            case "batch-update":
                for (const inner of op.ops) apply(inner);
                break;
        }
    }

    /**
     * ADR-0147 — inner HTML de un `text` con spans: el árbol compartido
     * (spanTree) se serializa a <span style>/<a href> anidados — misma
     * estructura que materializa el backend DOM, así la primera pintura
     * hidratada coincide con la servida.
     */
    function spanStyleAttr(style: TextSpan["style"]): string {
        if (!style) return "";
        const decls = Object.entries(style)
            .map(([k, v]) => `${kebab(k)}:${cssValue(k, v as number | string)}`)
            .join(";");
        return decls ? ` style="${decls}"` : "";
    }

    function spanHtml(n: VNode): string {
        const text = n.text ?? "";
        const emitNode = (node: TextSpanNode): string => {
            let out = "";
            let cur = node.start;
            for (const c of node.children) {
                if (c.start > cur) out += escapeHtml(text.slice(cur, c.start));
                out += emitNode(c);
                cur = c.end;
            }
            if (node.end > cur) out += escapeHtml(text.slice(cur, node.end));
            if (node.start === 0 && node.end === text.length &&
                node.style === undefined && node.href === undefined) {
                return out;   // raíz virtual — sin envoltorio
            }
            if (node.href) {
                return `<a href="${escapeHtml(node.href)}"` +
                    ` data-elur-href=""${spanStyleAttr(node.style)}>${out}</a>`;
            }
            return `<span${spanStyleAttr(node.style)}>${out}</span>`;
        };
        return emitNode(spanTree(text, n.spans ?? []));
    }

    /** Tag semántico: `as` (accesibilidad/SEO) tiene prioridad; si no, tipo. */
    function tagOf(n: VNode): string {
        if (n.as) return n.as;
        switch (n.type) {
            case "text": return "span";
            case "button": return "button";
            case "image": return "img";
            case "text-input": case "switch": case "slider": return "input";
            case "canvas": return "canvas";
            default: return "div";
        }
    }

    /** Materialización del shell tabs (paridad con materializeShell web). */
    function shellNav(n: VNode): string {
        const raw = n.attrs["data-elur-shell"];
        if (!raw) return "";
        let def: { kind?: string; chrome?: string; tabs?: Array<{ id: string; label: string }> };
        try { def = JSON.parse(raw); } catch { return ""; }
        if (def.kind !== "tabs" || !def.tabs || def.chrome === "none") return "";
        const btns = def.tabs.map((t) =>
            `<button data-elur-tab="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`
        ).join("");
        return `<nav data-elur-tabbar="" style="display:flex;flex-direction:row;gap:8px;`
            + `order:1;margin-top:auto;padding:8px;border-top:1px solid #ddd">${btns}</nav>`;
    }

    function serializeNode(n: VNode): string {
        const tag = tagOf(n);
        const attrs: Record<string, string> = { ...n.attrs };
        if (n.pvProps && Object.keys(n.pvProps).length > 0) {
            attrs["data-elur-pv-props"] = JSON.stringify(n.pvProps);
        }
        for (const [ev, h] of Object.entries(n.events)) {
            attrs[`data-elur-on-${ev}`] = h;
        }
        if (n.visible === false) n.style["display"] = "none";
        if (n.transform) {
            const css = composeTransformCss(n.transform);
            if (css) n.style["transform"] = css;
            else delete n.style["transform"];
        }

        const styleEntries = Object.entries(n.style);
        if (styleEntries.length > 0) {
            attrs["style"] = styleEntries
                .map(([k, v]) => `${k}:${v}`)
                .join(";");
        }
        delete attrs["data-elur-shell"];   // metadata interna, no markup

        const attrStr = Object.entries(attrs)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => (v === "" ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`))
            .join("");

        if (VOID_TAGS.has(tag)) return `<${tag}${attrStr}>`;

        let inner = n.text !== undefined
            ? (n.spans?.length ? spanHtml(n) : escapeHtml(n.text))
            : "";
        inner += n.children.map(serializeNode).join("");
        inner += shellNav(n);
        return `<${tag}${attrStr}>${inner}</${tag}>`;
    }

    /** Serializa el subárbol visible desde `rootId` (default: shell id=1). */
    function serialize(rootId = 1): string {
        const root = nodes.get(rootId);
        if (!root) return "";
        return serializeNode(root);
    }

    /** ADR-0131: reglas stateStyle acumuladas — texto CSS para la hoja
     *  `style[data-elur-states]` servida en <head> por el caller. */
    function stateCss(): string {
        let css = "";
        for (const [id, spec] of stateSpecs) css += stateStyleRules(id, spec);
        return css;
    }

    return { apply, serialize, nodes, stateCss };
}
