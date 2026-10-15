// src/sdui/a2ui.ts — adaptador renderer A2UI (v0.9/v1.0) → dialecto SDUI.
// ADR-0182 §P3b+ — elur como renderer de un stream A2UI: el adaptador
// mantiene el estado por superficie (components + data model) y
// materializa un `SduiEnvelope` que entra por `mountEnvelope` — todo el
// contrato existente aplica (signals, exprs, intents, fail-closed).
//
// Mapa normativo:
// - Data model → signals planas por path: "/contact/firstName" →
//   "contact.firstName" (RFC 6901 con ~0/~1); cada prefijo intermedio
//   también materializa como signal (objeto/array atómico). Un `set`
//   sobre una hoja NO reescribe el snapshot del padre — los contextos
//   de acción deben referenciar paths hoja (patrón del spec).
// - Dynamic* (literal | {path} | {call}) → literal | {ref} | Expr.
//   and/or/not → ops homónimos; formatString → concat con ${…}
//   interpolado; el resto (required/regex/length/numeric/email/
//   formatNumber/formatCurrency/formatDate/pluralize/openUrl en
//   posición de valor) → sdui.a2ui.func + args.value crudo.
// - ChildList template {path, componentId} → list{items,fields,
//   renderItem} — fields = paths relativos usados dentro del template.
// - action.event → intent {emit:"a2ui.action"} con {name, surface,
//   …contexto resuelto}; action.functionCall → {emit:"a2ui.function"} —
//   el host registra ambas en IntentContext.actions (a2uiActions()).
// - Two-way: TextField/CheckBox/Slider/DateTimeInput escriben la signal
//   ligada vía events input/change → {set: path}.
// - Componentes sin materialización honesta (Tabs, Modal, Video,
//   AudioPlayer, ChoicePicker, Icon) → sdui.a2ui.component + nodo text
//   visible con el nombre — nunca silencio.

import { diagnostic, type Diagnostic } from "./diagnostics";
import type { Expr } from "./expr";
import type { SduiEnvelope } from "./envelope";
import type { Intent } from "./intents";
import type { IRNode } from "../ir/schema";
import type { RichNode } from "./lower";

/** Mensaje del stream agente→renderer (v0.9 y v1.0 comparten nombres). */
export type A2uiMessage = {
    version?: string;
    createSurface?: {
        surfaceId: string;
        catalogId: string;
        sendDataModel?: boolean;
        theme?: { primaryColor?: string; iconUrl?: string; agentDisplayName?: string };
    };
    updateComponents?: {
        surfaceId: string;
        components: Array<{ id: string; component: string } & Record<string, unknown>>;
    };
    updateDataModel?: {
        surfaceId: string;
        path?: string;
        value?: unknown;
    };
    deleteSurface?: { surfaceId: string };
};

export type A2uiComponent =
    { id: string; component: string } & Record<string, unknown>;

type A2uiSurface = {
    surfaceId: string;
    catalogId: string;
    sendDataModel: boolean;
    components: Record<string, A2uiComponent>;
    model: Record<string, unknown>;
    diags: Diagnostic[];
};

export type A2uiRenderer = {
    /** Aplica un mensaje del stream; devuelve los diagnósticos nuevos. */
    apply(msg: unknown): Diagnostic[];
    /** Envelope SDUI materializado del estado vigente (null sin root). */
    envelope(surfaceId: string): SduiEnvelope | null;
    /** Snapshot del data model de la superficie (sendDataModel). */
    model(surfaceId: string): Record<string, unknown> | null;
    surfaces(): string[];
    dispose(surfaceId: string): void;
};

const SUPPORTED_VERSIONS = new Set(["v0.9", "v0.9.1", "v1.0"]);
const BASIC_CATALOG =
    "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

/** Acciones que el host debe registrar en `IntentContext.actions` —
 *  `a2ui.action` recibe `{name, surface, ...contexto resuelto}`;
 *  `a2ui.function` recibe `{call, args}` con args crudos (la
 *  interpolación ${/path} de formatString se resuelve a concat/ref,
 *  pero args arbitrarios de functionCall viajan sin resolver). */
export function a2uiActions(handlers: {
    onAction?: (a: Record<string, unknown>) => void;
    onFunction?: (a: Record<string, unknown>) => void;
}): Record<string, (args: Record<string, unknown>) => void> {
    const out: Record<string, (a: Record<string, unknown>) => void> = {};
    if (handlers.onAction) {
        out["a2ui.action"] = handlers.onAction;
    }
    if (handlers.onFunction) {
        out["a2ui.function"] = handlers.onFunction;
    }
    return out;
}

function unescapeSeg(seg: string): string {
    return seg.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** "/a/b" → "a.b" — nombre de signal para un JSON Pointer absoluto. */
export function a2uiSignalName(path: string): string {
    const segs = path.split("/").slice(1).map(unescapeSeg)
        .filter((s) => s.length > 0);
    return segs.join(".");
}

/** Escribe (o borra con value===undefined) en el model por JSON Pointer;
 *  path "/"|"" sustituye el modelo entero. */
function modelPatch(
    model: Record<string, unknown>, path: string | undefined,
    value: unknown,
): void {
    if (path === undefined || path === "/" || path === "") {
        for (const k of Object.keys(model)) delete model[k];
        if (value !== null && typeof value === "object") {
            Object.assign(model, value);
        }
        return;
    }
    const segs = path.split("/").slice(1).map(unescapeSeg);
    let cur: Record<string, unknown> = model;
    for (let i = 0; i < segs.length - 1; i++) {
        const next = cur[segs[i]];
        if (next === null || typeof next !== "object") {
            cur[segs[i]] = {};
        }
        cur = cur[segs[i]] as Record<string, unknown>;
    }
    const last = segs[segs.length - 1];
    if (value === undefined) delete cur[last];
    else cur[last] = value;
}

/** Aplana el model a signals: cada path materializa — hojas con su
 *  valor, objetos/arrays como valor atómico bajo su nombre. */
function flattenModel(
    model: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const walk = (v: unknown, name: string): void => {
        if (name.length > 0) out[name] = v;
        if (Array.isArray(v)) {
            v.forEach((x, i) => walk(x, name + "." + i));
        } else if (v !== null && typeof v === "object") {
            for (const [k, x] of Object.entries(v)) {
                walk(x, name.length > 0 ? name + "." + k : k);
            }
        }
    };
    walk(model, "");
    return out;
}

const VARIANT_STYLE: Record<string, Record<string, unknown>> = {
    h1: { fontSize: 30, fontWeight: "bold" },
    h2: { fontSize: 24, fontWeight: "bold" },
    h3: { fontSize: 20, fontWeight: "bold" },
    h4: { fontSize: 17, fontWeight: "bold" },
    h5: { fontSize: 14, fontWeight: "bold" },
    caption: { fontSize: 12, color: "#666666" },
    body: {},
};

const JUSTIFY: Record<string, string> = {
    start: "flex-start", end: "flex-end", center: "center",
    spaceBetween: "space-between", spaceAround: "space-around",
    spaceEvenly: "space-evenly", stretch: "stretch",
};

const ALIGN: Record<string, string> = {
    start: "flex-start", end: "flex-end", center: "center",
    stretch: "stretch",
};

/** scope "row" dentro de un template de lista — los paths relativos
 *  resuelven contra fields del item (misma regla que el lowering de
 *  listas del dialecto). */
type TranslateCtx = {
    surface: A2uiSurface;
    diags: Diagnostic[];
    rowFields: Set<string> | null;
    depth: number;
};

function interpFormatString(
    raw: string, ctx: TranslateCtx,
): Expr {
    // ${/abs/path} o ${relativo} → concat de literales y refs.
    const parts: Expr[] = [];
    let cur = "";
    let i = 0;
    while (i < raw.length) {
        if (raw[i] === "\\" && raw.startsWith("${", i + 1)) {
            cur += "${";
            i += 3;
            continue;
        }
        if (raw.startsWith("${", i)) {
            const end = raw.indexOf("}", i);
            if (end < 0) break;
            if (cur.length > 0) {
                parts.push({ lit: cur });
                cur = "";
            }
            const p = raw.slice(i + 2, end).trim();
            parts.push(dynToExpr({ path: p }, ctx, "formatString") ??
                { lit: "" });
            i = end + 1;
            continue;
        }
        cur += raw[i];
        i += 1;
    }
    if (cur.length > 0) parts.push({ lit: cur });
    if (parts.length === 0) return { lit: "" };
    if (parts.length === 1) return parts[0];
    return { concat: parts };
}

/** Dynamic* → Expr | literal. `null` = sin valor. */
function dynToExpr(
    v: unknown, ctx: TranslateCtx, where: string,
): Expr | string | number | boolean | null {
    if (v === null || v === undefined) return null;
    if (typeof v === "string" || typeof v === "number" ||
        typeof v === "boolean") {
        return v;
    }
    if (typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    if (typeof o.path === "string") {
        const p = o.path;
        if (p.startsWith("/")) return { ref: a2uiSignalName(p) };
        // Relativo — dentro de template de lista es campo de fila.
        const leaf = p.split("/").map(unescapeSeg).pop() ?? p;
        if (ctx.rowFields) {
            ctx.rowFields.add(leaf);
            return { ref: leaf };
        }
        return { ref: leaf };
    }
    if (typeof o.call === "string") {
        const args = (o.args ?? {}) as Record<string, unknown>;
        switch (o.call) {
            case "and":
                return {
                    and: (args.values as unknown[] ?? []).map(
                        (x) => dynToExpr(x, ctx, where) as Expr),
                };
            case "or":
                return {
                    or: (args.values as unknown[] ?? []).map(
                        (x) => dynToExpr(x, ctx, where) as Expr),
                };
            case "not":
                return { not: dynToExpr(args.value, ctx, where) as Expr };
            case "formatString":
                return interpFormatString(String(args.value ?? ""), ctx);
            default:
                ctx.diags.push(diagnostic("sdui.a2ui.func", "schema",
                    "warn", `función A2UI no soportada en valor: ` +
                    `${o.call} (${where}) — se sirve args.value crudo`));
                return dynToExpr(args.value, ctx, where);
        }
    }
    return null;
}

/** Traduce un objeto `context` de acción: top-level {path} → ref,
 *  literales → lit. Objetos anidados viajan crudos (lit) — los paths
 *  dentro de ellos no se resuelven (límite declarado). */
function actionArgs(
    name: string, context: unknown, surfaceId: string,
    ctx: TranslateCtx,
): Record<string, Expr> {
    const args: Record<string, Expr> = {
        name: { lit: name },
        surface: { lit: surfaceId },
    };
    if (context !== null && typeof context === "object") {
        for (const [k, v] of Object.entries(context as object)) {
            if (v !== null && typeof v === "object" &&
                typeof (v as { path?: unknown }).path === "string") {
                const e = dynToExpr(v, ctx, `action.${name}.${k}`);
                if (e !== null && typeof e === "object") args[k] = e;
                else args[k] = { lit: e };
            } else {
                args[k] = { lit: v };
            }
        }
    }
    return args;
}

function actionToDo(
    action: unknown, surfaceId: string, ctx: TranslateCtx,
): Intent[] | undefined {
    if (action === null || typeof action !== "object") return undefined;
    const a = action as Record<string, unknown>;
    if (a.event !== null && typeof a.event === "object") {
        const ev = a.event as { name?: unknown; context?: unknown };
        if (typeof ev.name !== "string") {
            ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
                "warn", "action.event sin name — ignorado"));
            return undefined;
        }
        return [{
            emit: "a2ui.action",
            args: actionArgs(ev.name, ev.context, surfaceId, ctx),
        }];
    }
    if (a.functionCall !== null && typeof a.functionCall === "object") {
        const fc = a.functionCall as { call?: unknown; args?: unknown };
        if (typeof fc.call !== "string") {
            ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
                "warn", "action.functionCall sin call — ignorado"));
            return undefined;
        }
        return [{
            emit: "a2ui.function",
            args: { call: { lit: fc.call }, args: { lit: fc.args ?? null } },
        }];
    }
    return undefined;
}

/** Un valor Dynamic* resuelto a Expr viaja como {expr} en el dialecto;
 *  los literales pasan directos. */
function dynProp(
    v: Expr | string | number | boolean | null,
): unknown {
    if (v !== null && typeof v === "object") return { expr: v };
    return v ?? "";
}

/** Two-way binding A2UI → props ligadas + evento que escribe la signal.
 *  input (TextField/Slider) lleva `text`/`progress`; change (CheckBox)
 *  lleva `checked` — vocabulario src/events.ts. */
function bindValue(
    node: RichNode, valuePath: string | undefined,
    evName: "input" | "change", evField: "text" | "checked" | "progress",
    ctx: TranslateCtx,
): void {
    if (valuePath === undefined || !valuePath.startsWith("/")) return;
    const sig = a2uiSignalName(valuePath);
    node.props = { ...node.props, value: { expr: { ref: sig } } };
    node.events = {
        ...node.events,
        [evName]: {
            do: [{ set: sig, value: { get: [{ ref: "event" }, evField] } }],
        },
    };
}

function unsupported(
    ctx: TranslateCtx, kind: string, id: string,
): RichNode {
    ctx.diags.push(diagnostic("sdui.a2ui.component", "capability",
        "warn", `componente A2UI sin materialización: ${kind} ` +
        `(${id}) — fallback a text`));
    return { type: "text", text: `[${kind}: no soportado]`, id };
}

/** Recoge los paths relativos que un template de lista usa como campos
 *  de fila (primera pasada — el translate real los re-registra). */
function collectRowFields(
    rootId: string, ctx: TranslateCtx, out: Set<string>,
): void {
    const c = ctx.surface.components[rootId];
    if (!c) return;
    const stack: unknown[] = [c];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n === null || typeof n !== "object") continue;
        if (Array.isArray(n)) {
            for (const x of n) stack.push(x);
            continue;
        }
        const o = n as Record<string, unknown>;
        if (typeof o.path === "string" && !o.path.startsWith("/")) {
            const leaf = o.path.split("/").map(unescapeSeg).pop();
            if (leaf) out.add(leaf);
        }
        for (const v of Object.values(o)) stack.push(v);
        if (o.args !== null && typeof o.args === "object") {
            stack.push(o.args);
        }
    }
}

function childrenOf(
    c: A2uiComponent, ctx: TranslateCtx, depth: number,
): { children?: RichNode[]; list?: RichNode["list"] } {
    const cl = c.children ?? (c.child !== undefined ? [c.child] : undefined);
    if (cl === undefined) return {};
    if (Array.isArray(cl)) {
        const out: RichNode[] = [];
        for (const cid of cl) {
            const node = nodeFor(String(cid), ctx, depth + 1);
            if (node) out.push(node);
        }
        return { children: out };
    }
    // Template: {path:"/items", componentId:"tpl"}
    if (typeof cl === "object" && cl !== null) {
        const t = cl as { path?: unknown; componentId?: unknown };
        if (typeof t.path !== "string" || !t.path.startsWith("/") ||
            typeof t.componentId !== "string") {
            ctx.diags.push(diagnostic("sdui.a2ui.template", "schema",
                "warn", `childList template mal formado en ${c.id}`));
            return {};
        }
        const fields = new Set<string>();
        collectRowFields(t.componentId, ctx, fields);
        const sub: TranslateCtx = {
            ...ctx, rowFields: fields, depth: depth + 1,
        };
        const tpl = nodeFor(t.componentId, sub, 0);
        if (!tpl) {
            ctx.diags.push(diagnostic("sdui.a2ui.ref", "schema", "warn",
                `template inexistente: ${t.componentId} (${c.id})`));
            return {};
        }
        return {
            list: {
                items: { expr: { ref: a2uiSignalName(t.path) } },
                fields: [...fields],
                renderItem: tpl as unknown as IRNode,
            },
        };
    }
    if (typeof cl === "string") {
        const node = nodeFor(cl, ctx, depth + 1);
        return node ? { children: [node] } : {};
    }
    return {};
}

function nodeFor(
    id: string, ctx: TranslateCtx, depth: number,
): RichNode | null {
    if (depth > 32) {
        ctx.diags.push(diagnostic("sdui.a2ui.depth", "schema", "warn",
            `árbol de componentes supera cota 32 en ${id}`));
        return null;
    }
    const c = ctx.surface.components[id];
    if (!c) {
        ctx.diags.push(diagnostic("sdui.a2ui.ref", "schema", "warn",
            `componente referenciado inexistente: ${id}`));
        return null;
    }
    const kind = c.component;
    const node: RichNode = { id, type: "column" };

    // Propiedades comunes de layout de fila/columna.
    const layoutStyle = (): Record<string, unknown> => {
        const st: Record<string, unknown> = {};
        const j = JUSTIFY[String(c.justify ?? "")];
        const a = ALIGN[String(c.align ?? "")];
        if (j) st.justifyContent = j;
        if (a) st.alignItems = a;
        return st;
    };
    const weight = typeof c.weight === "number" ? { flex: c.weight } : {};

    switch (kind) {
        case "Text": {
            node.type = "text";
            node.text = dynProp(
                dynToExpr(c.text, ctx, `${id}.text`)) as never;
            node.style = {
                ...VARIANT_STYLE[String(c.variant ?? "body")] ?? {},
                ...weight,
            };
            break;
        }
        case "Row":
        case "Column": {
            node.type = kind === "Row" ? "row" : "column";
            const ch = childrenOf(c, ctx, depth);
            Object.assign(node, ch);
            node.style = { ...layoutStyle(), ...weight };
            break;
        }
        case "Card": {
            node.type = "column";
            const child = c.child !== undefined
                ? nodeFor(String(c.child), ctx, depth + 1) : null;
            node.children = child ? [child] : [];
            node.style = {
                padding: 16, borderRadius: 12,
                backgroundColor: "#FFFFFF", ...weight,
            };
            break;
        }
        case "Button": {
            node.type = "button";
            const child = c.child !== undefined
                ? nodeFor(String(c.child), ctx, depth + 1) : null;
            node.children = child ? [child] : [];
            const intents = actionToDo(c.action, ctx.surface.surfaceId, ctx);
            if (intents) node.events = { press: { do: intents } };
            node.style = { padding: 12, ...weight };
            break;
        }
        case "Image": {
            node.type = "image";
            const u = dynToExpr(c.url, ctx, `${id}.url`);
            node.props = { url: dynProp(u) as never };
            const fit = String(c.fit ?? "");
            node.style = {
                objectFit: fit === "scaleDown" ? "scale-down" : fit,
                ...weight,
            };
            const desc = dynToExpr(c.description, ctx, `${id}.description`);
            if (desc !== null) {
                node.semantics = { label: dynProp(desc) } as never;
            }
            break;
        }
        case "Divider": {
            const axis = String(c.axis ?? "horizontal");
            node.style = axis === "vertical"
                ? { width: 1, alignSelf: "stretch", backgroundColor: "#808080" }
                : { height: 1, alignSelf: "stretch", backgroundColor: "#808080" };
            Object.assign(node.style, weight);
            break;
        }
        case "List": {
            const ch = childrenOf(c, ctx, depth);
            if (ch.list) {
                node.type = "list";
                node.list = ch.list;
            } else {
                // List estática = contenedor scrollable.
                node.type = "scroll-view";
                node.children = ch.children ?? [];
            }
            node.style = weight;
            break;
        }
        case "CheckBox": {
            node.type = "row";
            const sw: RichNode = { type: "switch", style: weight };
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            if (typeof vp === "string") {
                sw.props = {
                    checked: { expr: { ref: a2uiSignalName(vp) } },
                };
                sw.events = {
                    change: {
                        do: [{
                            set: a2uiSignalName(vp),
                            value: { get: [{ ref: "event" }, "checked"] },
                        }],
                    },
                };
            }
            const lbl: RichNode = {
                type: "text",
                text: dynProp(dynToExpr(c.label, ctx, `${id}.label`)),
            };
            node.children = [sw, lbl];
            node.style = { alignItems: "center", gap: 8, ...weight };
            break;
        }
        case "TextField": {
            node.type = "text-input";
            node.props = {
                placeholder: dynProp(
                    dynToExpr(c.label, ctx, `${id}.label`)) as never,
            };
            const v = String(c.variant ?? "shortText");
            if (v === "number") node.props.keyboard = "number";
            if (v === "obscured") node.props.keyboard = "password";
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            if (Array.isArray(c.checks) && c.checks.length > 0) {
                ctx.diags.push(diagnostic("sdui.a2ui.checks", "schema",
                    "info", `TextField ${id}: checks A2UI no se ` +
                    "ejecutan en el renderer — validación del host"));
            }
            node.style = weight;
            break;
        }
        case "Slider": {
            node.type = "slider";
            const mn = dynToExpr(c.minValue, ctx, `${id}.min`);
            const mx = dynToExpr(c.maxValue, ctx, `${id}.max`);
            node.props = {
                min: (mn === null ? 0 : dynProp(mn)) as never,
                max: (mx === null ? 100 : dynProp(mx)) as never,
            };
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "progress", ctx);
            node.style = weight;
            break;
        }
        case "DateTimeInput": {
            ctx.diags.push(diagnostic("sdui.a2ui.component", "capability",
                "warn", `DateTimeInput ${id} → text-input (sin widget ` +
                "de fecha nativo en el catálogo IR)"));
            node.type = "text-input";
            node.props = {
                placeholder: dynProp(
                    dynToExpr(c.label, ctx, `${id}.label`)) as never,
            };
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            node.style = weight;
            break;
        }
        default:
            return unsupported(ctx, String(kind), id);
    }
    return node;
}

/** Crea el renderer — un estado por surfaceId, mensajes aplicados en
 *  orden de stream (el transporte garantiza el orden). */
export function createA2uiRenderer(): A2uiRenderer {
    const surfaces: Record<string, A2uiSurface> = {};

    const apply = (msg: unknown): Diagnostic[] => {
        const diags: Diagnostic[] = [];
        if (msg === null || typeof msg !== "object") {
            diags.push(diagnostic("sdui.a2ui.shape", "schema", "warn",
                "mensaje A2UI no es objeto — ignorado"));
            return diags;
        }
        const m = msg as A2uiMessage;
        if (m.version !== undefined &&
            !SUPPORTED_VERSIONS.has(m.version)) {
            diags.push(diagnostic("sdui.a2ui.version", "schema", "warn",
                `versión A2UI no reconocida: ${m.version} — se procesa`));
        }
        if (m.createSurface) {
            const cs = m.createSurface;
            if (surfaces[cs.surfaceId]) {
                diags.push(diagnostic("sdui.a2ui.surface", "schema",
                    "warn", `surfaceId duplicado sin deleteSurface: ` +
                    cs.surfaceId));
                return diags;
            }
            if (cs.catalogId !== BASIC_CATALOG) {
                diags.push(diagnostic("sdui.a2ui.catalog", "capability",
                    "warn", `catalogId no declarado como básico: ` +
                    `${cs.catalogId} — componentes desconocidos caen a ` +
                    "fallback"));
            }
            surfaces[cs.surfaceId] = {
                surfaceId: cs.surfaceId,
                catalogId: cs.catalogId ?? "",
                sendDataModel: cs.sendDataModel === true,
                components: {},
                model: {},
                diags: [],
            };
            return diags;
        }
        if (m.updateComponents) {
            const uc = m.updateComponents;
            const s = surfaces[uc.surfaceId];
            if (!s) {
                diags.push(diagnostic("sdui.a2ui.surface", "schema",
                    "warn", `updateComponents a superficie inexistente: ` +
                    uc.surfaceId));
                return diags;
            }
            for (const c of uc.components ?? []) {
                if (typeof c?.id === "string" &&
                    typeof c?.component === "string") {
                    s.components[c.id] = c;
                } else {
                    diags.push(diagnostic("sdui.a2ui.component", "schema",
                        "warn", "componente sin id/component — omitido"));
                }
            }
            return diags;
        }
        if (m.updateDataModel) {
            const ud = m.updateDataModel;
            const s = surfaces[ud.surfaceId];
            if (!s) {
                diags.push(diagnostic("sdui.a2ui.surface", "schema",
                    "warn", `updateDataModel a superficie inexistente: ` +
                    ud.surfaceId));
                return diags;
            }
            modelPatch(s.model, ud.path, ud.value);
            return diags;
        }
        if (m.deleteSurface) {
            delete surfaces[m.deleteSurface.surfaceId];
            return diags;
        }
        diags.push(diagnostic("sdui.a2ui.shape", "schema", "warn",
            "mensaje A2UI sin tipo conocido — ignorado"));
        return diags;
    };

    const envelope = (surfaceId: string): SduiEnvelope | null => {
        const s = surfaces[surfaceId];
        if (!s) return null;
        const diags: Diagnostic[] = [];
        const ctx: TranslateCtx = {
            surface: s, diags, rowFields: null, depth: 0,
        };
        const root = s.components.root !== undefined
            ? nodeFor("root", ctx, 0) : null;
        if (!root) {
            return null;
        }
        const signals = flattenModel(s.model);
        // Refs ligadas sin dato aún → declaradas a null (spec: el
        // renderer trata undefined con gracia durante el streaming).
        const declared = new Set(Object.keys(signals));
        const scan = (n: RichNode): void => {
            const text = n.text;
            if (text !== null && typeof text === "object" &&
                "expr" in text) {
                for (const r of collectRefsOf((text as { expr: Expr }).expr)) {
                    if (!declared.has(r)) signals[r] = null;
                }
            }
            for (const map of [n.props, n.style]) {
                for (const v of Object.values(map ?? {})) {
                    if (v !== null && typeof v === "object" &&
                        "expr" in (v as object)) {
                        for (const r of collectRefsOf(
                            (v as { expr: Expr }).expr)) {
                            if (!declared.has(r)) signals[r] = null;
                        }
                    }
                }
            }
            (n.children ?? []).forEach(scan);
        };
        scan(root);
        return {
            sdui: 1,
            signals,
            doc: { root },
            profile: "a2ui",
        };
    };

    return {
        apply,
        envelope,
        model: (id) => surfaces[id]?.model ?? null,
        surfaces: () => Object.keys(surfaces),
        dispose: (id) => { delete surfaces[id]; },
    };
}

function collectRefsOf(e: Expr): string[] {
    const out: string[] = [];
    const walk = (x: unknown): void => {
        if (x === null || typeof x !== "object") return;
        if (Array.isArray(x)) {
            for (const v of x) walk(v);
            return;
        }
        const o = x as Record<string, unknown>;
        if (typeof o.ref === "string") out.push(o.ref);
        for (const v of Object.values(o)) {
            if (v !== null && typeof v === "object") walk(v);
        }
    };
    walk(e);
    return out;
}
