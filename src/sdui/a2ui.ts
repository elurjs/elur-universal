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
// - Catálogo básico materializado (ADR-0206): Tabs (tablist/tab/panels
//   con estado local), Modal (trigger + dialog en flujo), ChoicePicker
//   (radiogroup/checkbox con binding al data model, multi-selección vía
//   `includes`/`concat`) e Icon (glifos Unicode / switch dinámico).
//   Video y AudioPlayer siguen sin materialización honesta → fallback
//   visible con diagnóstico, nunca silencio.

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
    /** ADR-0207 — signal plana → JSON Pointer de los bindings two-way. */
    boundPaths: Record<string, string>;
    diags: Diagnostic[];
};

export type A2uiRenderer = {
    /** Aplica un mensaje del stream; devuelve los diagnósticos nuevos. */
    apply(msg: unknown): Diagnostic[];
    /** Envelope SDUI materializado del estado vigente (null sin root). */
    envelope(surfaceId: string): SduiEnvelope | null;
    /** Snapshot del data model de la superficie (sendDataModel). */
    model(surfaceId: string): Record<string, unknown> | null;
    /** ADR-0207 — signals planas del model, sin re-traducir componentes.
     *  Es la fuente para el parcheo O(1) de `updateDataModel`. */
    dataSignals(surfaceId: string): Record<string, unknown> | null;
    /** ADR-0207 — bindings two-way: signal plana → JSON Pointer. */
    boundPaths(surfaceId: string): Record<string, string>;
    /** `createSurface.sendDataModel` (contrato de vuelta al agente). */
    sendDataModel(surfaceId: string): boolean;
    /** ADR-0207 — escribe en el model los valores ligados; devuelve el
     *  snapshot resultante (lo usa `mountA2uiSurface` en acciones). */
    syncModel(
        surfaceId: string,
        read: (signal: string) => unknown,
    ): Record<string, unknown> | null;
    /** Diagnósticos de la última traducción de la superficie (componentes
     *  sin materialización, refs rotas, etc.) — no se descartan. */
    envelopeDiagnostics(surfaceId: string): Diagnostic[];
    surfaces(): string[];
    dispose(surfaceId: string): void;
};

export const A2UI_VERSIONS = ["v0.9", "v0.9.1", "v1.0"] as const;
export const A2UI_BASIC_CATALOG =
    "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
export const A2UI_COMPONENTS = [
    "Text", "Row", "Column", "Card", "Button", "Image", "Divider",
    "List", "CheckBox", "TextField", "Slider", "DateTimeInput",
    "Tabs", "Modal", "ChoicePicker", "Icon",
] as const;

const SUPPORTED_VERSIONS = new Set<string>(A2UI_VERSIONS);
const BASIC_CATALOG = A2UI_BASIC_CATALOG;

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
    /** ADR-0206 — signals locales del renderer (tabs/modales/query).
     *  `envelope()` las declara solo si el data model no las aporta. */
    locals: Record<string, unknown>;
    /** ADR-0207 — bindings two-way descubiertos en esta traducción. */
    boundPaths: Map<string, string>;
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
            case "required":
                return {
                    required: dynToExpr(args.value, ctx, where) as Expr,
                };
            case "numeric":
                return {
                    numeric: dynToExpr(args.value, ctx, where) as Expr,
                };
            case "email":
                return {
                    email: dynToExpr(args.value, ctx, where) as Expr,
                };
            case "regex": {
                if (typeof args.pattern !== "string") {
                    ctx.diags.push(diagnostic("sdui.a2ui.func",
                        "schema", "warn",
                        `regex sin patrón string (${where})`));
                }
                return {
                    regex: [
                        dynToExpr(args.value, ctx, where) as Expr,
                        typeof args.pattern === "string" ? args.pattern : "",
                    ],
                };
            }
            case "length": {
                const out: {
                    value: Expr; min?: number; max?: number;
                } = {
                    value: dynToExpr(args.value, ctx, where) as Expr,
                };
                if (typeof args.min === "number") out.min = args.min;
                if (typeof args.max === "number") out.max = args.max;
                return { length: out };
            }
            case "formatNumber": {
                const out: {
                    value: Expr; decimals?: number; grouping?: boolean;
                } = {
                    value: dynToExpr(args.value, ctx, where) as Expr,
                };
                if (typeof args.decimals === "number") {
                    out.decimals = args.decimals;
                } else if (args.decimals !== undefined) {
                    ctx.diags.push(diagnostic("sdui.a2ui.func",
                        "capability", "warn",
                        `formatNumber.decimals dinámico no soportado ` +
                        `(${where}) — se ignora`));
                }
                if (typeof args.grouping === "boolean") {
                    out.grouping = args.grouping;
                }
                return { formatNumber: out };
            }
            case "formatCurrency": {
                const currency = typeof args.currency === "string"
                    ? args.currency : "";
                if (typeof args.currency !== "string") {
                    ctx.diags.push(diagnostic("sdui.a2ui.func",
                        "capability", "warn",
                        `formatCurrency.currency dinámico no soportado ` +
                        `(${where}) — se usa string vacío`));
                }
                const out: {
                    value: Expr; currency: string;
                    decimals?: number; grouping?: boolean;
                } = {
                    value: dynToExpr(args.value, ctx, where) as Expr,
                    currency,
                };
                if (typeof args.decimals === "number") {
                    out.decimals = args.decimals;
                }
                if (typeof args.grouping === "boolean") {
                    out.grouping = args.grouping;
                }
                return { formatCurrency: out };
            }
            case "formatDate": {
                const format = typeof args.format === "string"
                    ? args.format : "yyyy-MM-dd";
                if (typeof args.format !== "string" &&
                    args.format !== undefined) {
                    ctx.diags.push(diagnostic("sdui.a2ui.func",
                        "capability", "warn",
                        `formatDate.format dinámico no soportado ` +
                        `(${where}) — se usa yyyy-MM-dd`));
                }
                return {
                    formatDate: {
                        value: dynToExpr(args.value, ctx, where) as Expr,
                        format,
                    },
                };
            }
            case "pluralize": {
                const forms: Record<string, Expr> = {};
                for (const key of [
                    "zero", "one", "two", "few", "many", "other",
                ]) {
                    if (args[key] !== undefined) {
                        forms[key] = (dynToExpr(
                            args[key], ctx, `${where}.${key}`,
                        ) ?? "") as Expr;
                    }
                }
                return {
                    pluralize: {
                        value: dynToExpr(args.value, ctx, where) as Expr,
                        forms,
                    },
                };
            }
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
 *  lleva `checked` — vocabulario src/events.ts. `{ref:"event"}` resuelve
 *  al EventEnvelope completo: el payload va bajo `data`. */
function bindValue(
    node: RichNode, valuePath: string | undefined,
    evName: "input" | "change", evField: "text" | "checked" | "progress",
    ctx: TranslateCtx,
): void {
    if (valuePath === undefined || !valuePath.startsWith("/")) return;
    const sig = a2uiSignalName(valuePath);
    ctx.boundPaths.set(sig, valuePath);
    node.props = { ...node.props, value: { expr: { ref: sig } } };
    node.events = {
        ...node.events,
        [evName]: {
            do: [{
                set: sig,
                value: {
                    get: [{ get: [{ ref: "event" }, "data"] }, evField],
                },
            }],
        },
    };
}

/**
 * ADR-0208 — `checks` A2UI → `invalid` semántico + mensaje del primer
 * fallo. `invalid` ya se materializa como aria-invalid / isContentInvalid
 * / GTK invalid en los tres hosts. El wrapper mueve el `flex` del campo
 * para que el peso de layout no se duplique.
 */
function withChecks(
    root: RichNode,
    invalidTarget: RichNode,
    checks: unknown,
    ctx: TranslateCtx,
    where: string,
): RichNode {
    if (!Array.isArray(checks) || checks.length === 0) return root;
    const exprs: Array<Expr | null> = [];
    const messages: string[] = [];
    for (const raw of checks) {
        if (raw === null || typeof raw !== "object") {
            exprs.push(null);
            messages.push("");
            continue;
        }
        const c = raw as {
            call?: unknown; args?: unknown; message?: unknown;
        };
        let expr: Expr | null = null;
        if (typeof c.call === "string") {
            const e = dynToExpr(
                { call: c.call, args: c.args }, ctx,
                `${where}.${c.call}`,
            );
            if (e !== null && typeof e === "object") expr = e as Expr;
        }
        if (expr === null) {
            ctx.diags.push(diagnostic("sdui.a2ui.check", "schema",
                "warn", `check no soportado en ${where}: ` +
                `${String(c.call)} — ignorado`));
            exprs.push(null);
            messages.push("");
            continue;
        }
        exprs.push(expr);
        messages.push(typeof c.message === "string"
            ? c.message : "Valor inválido");
    }
    const valid = exprs.filter((e): e is Expr => e !== null);
    if (valid.length === 0) return root;
    const invalid: Expr = valid.length === 1
        ? { not: valid[0] }
        : { or: valid.map((e) => ({ not: e })) };
    invalidTarget.props = {
        ...(invalidTarget.props ?? {}),
        invalid: { expr: invalid },
    };

    let message: RichNode = { type: "text", text: "" };
    for (let i = exprs.length - 1; i >= 0; i--) {
        const expr = exprs[i];
        if (expr === null) continue;
        message = {
            when: { not: expr },
            then: {
                type: "text",
                text: messages[i],
                props: { live: "polite" } as never,
                style: { color: "#b00020", fontSize: 12 },
            },
            else: message,
        };
    }

    const style = { ...(root.style ?? {}) };
    const flex = style.flex;
    if (typeof flex === "number") delete style.flex;
    root.style = style;
    return {
        type: "column",
        style: {
            gap: 4,
            ...(typeof flex === "number" ? { flex } : {}),
        },
        children: [root, message],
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

/** ADR-0206 — nombre de signal seguro para estado local del renderer. */
function safeSignalId(id: string): string {
    return id.replace(/[^A-Za-z0-9_]/g, "_");
}

/** Declara un estado local por superficie; el data model tiene prioridad
 *  si ya trae la misma clave (dos-way binding). */
function localSignal(
    ctx: TranslateCtx, name: string, initial: unknown,
): string {
    if (!(name in ctx.locals)) ctx.locals[name] = initial;
    return name;
}

/** Antepone un intent al handler `press` de un nodo interactivo.
 *  Un wrapper `when`/`switch` no es interactivo por sí mismo: se deja
 *  intacto y el llamador decide el fallback. */
function addIntent(
    node: RichNode, event: string, intent: Intent,
): boolean {
    if (node.type === undefined) return false;
    const cur = node.events?.[event];
    if (cur !== undefined && !("do" in cur)) return false;
    const doBlock = cur !== undefined && "do" in cur ? cur.do : [];
    node.events = {
        ...(node.events ?? {}),
        [event]: { do: [intent, ...doBlock] },
    };
    return true;
}

/** Glifos del catálogo básico A2UI. Sin fuente de iconos embebida:
 *  Unicode del sistema, con `role=img` + label para lectores. */
const ICON_GLYPHS: Record<string, string> = {
    accountCircle: "👤", add: "＋", arrowBack: "←", arrowForward: "→",
    attachFile: "📎", calendarToday: "📅", call: "📞", camera: "📷",
    check: "✓", close: "✕", delete: "🗑", download: "↓", edit: "✏",
    event: "📅", error: "⚠", fastForward: "⏩", favorite: "♥",
    favoriteOff: "♡", folder: "📁", help: "?", home: "⌂", info: "ℹ",
    locationOn: "📍", lock: "🔒", lockOpen: "🔓", mail: "✉",
    menu: "☰", moreVert: "⋮", moreHoriz: "…", notificationsOff: "🔕",
    notifications: "🔔", pause: "⏸", payment: "💳", person: "👤",
    phone: "☎", photo: "🖼", play: "▶", print: "🖨", refresh: "↻",
    rewind: "⏪", search: "🔍", send: "➤", settings: "⚙", share: "↗",
    shoppingCart: "🛒", skipNext: "⏭", skipPrevious: "⏮",
    star: "★", starHalf: "◐", starOff: "☆", stop: "⏹", upload: "↑",
    visibility: "👁", visibilityOff: "🚫", volumeDown: "🔉",
    volumeMute: "🔇", volumeOff: "🔇", volumeUp: "🔊", warning: "⚠",
};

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
            // La prop portable de <image> es `src` (PROPS_CAPABILITY);
            // `url` solo aplica a WebView en Android y no pinta en web/Linux.
            node.props = { src: dynProp(u) as never };
            const fit = String(c.fit ?? "");
            node.style = {
                objectFit: fit === "scaleDown" ? "scale-down" : fit,
                ...weight,
            };
            const desc = dynToExpr(c.description, ctx, `${id}.description`);
            if (desc !== null) {
                // `label` es una clave semántica dentro de props (el
                // reconciler la separa y emite update-semantics).
                (node.props as Record<string, unknown>).label =
                    dynProp(desc);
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
            // `variant` convierte el switch en casilla nativa (web,
            // Android y Linux la materializan desde ADR-0195/P1).
            const sw: RichNode = {
                type: "switch", style: weight,
                props: { variant: "checkbox" },
            };
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            if (typeof vp === "string") {
                const sig = a2uiSignalName(vp);
                ctx.boundPaths.set(sig, vp);
                sw.props = {
                    ...sw.props,
                    checked: { expr: { ref: sig } },
                };
                sw.events = {
                    change: {
                        do: [{
                            set: sig,
                            value: {
                                get: [{ get: [{ ref: "event" }, "data"] },
                                    "checked"],
                            },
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
            return withChecks(node, sw, c.checks, ctx, id);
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
            if (v === "longText") {
                node.props.multiline = true;
                if (typeof c.rows === "number" && c.rows > 0) {
                    node.props.rows = c.rows;
                }
            }
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            node.style = weight;
            return withChecks(node, node, c.checks, ctx, id);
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
            return withChecks(node, node, c.checks, ctx, id);
        }
        case "DateTimeInput": {
            // `keyboard: date|time|datetime` es el contrato portable del
            // text-input; web lo materializa como <input type=...>, los
            // hosts nativos abren su picker (P1). Sin warning de
            // "no soportado": la intención viaja y el backend decide.
            const rawKind = String(c.type ?? c.mode ?? "date").toLowerCase();
            const keyboard = rawKind.includes("datetime") ||
                rawKind.includes("date_time")
                ? "datetime"
                : rawKind.includes("time") ? "time" : "date";
            node.type = "text-input";
            node.props = {
                placeholder: dynProp(
                    dynToExpr(c.label, ctx, `${id}.label`)) as never,
                keyboard,
            };
            const vp = typeof c.value === "object" && c.value !== null
                ? (c.value as { path?: unknown }).path : undefined;
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            node.style = weight;
            return withChecks(node, node, c.checks, ctx, id);
        }
        case "Tabs": {
            const tabs = Array.isArray(c.tabs)
                ? c.tabs as Array<Record<string, unknown>> : [];
            if (tabs.length === 0) {
                ctx.diags.push(diagnostic("sdui.a2ui.tabs", "schema",
                    "warn", `Tabs ${id} sin pestañas — vacío`));
            }
            const state = localSignal(
                ctx, `__a2ui_tab_${safeSignalId(id)}`, 0,
            );
            const headers: RichNode[] = [];
            const panels: RichNode[] = [];
            tabs.forEach((t, i) => {
                const titleExpr = dynToExpr(
                    t.title, ctx, `${id}.tabs.${i}.title`);
                const title = dynProp(titleExpr);
                headers.push({
                    type: "button",
                    id: `${id}:tab:${i}`,
                    props: {
                        role: "tab",
                        label: title,
                        selected: { expr: { eq: [{ ref: state }, i] } },
                    },
                    events: {
                        press: { do: [{ set: state, value: { lit: i } }] },
                    },
                    children: [{ type: "text", text: title }],
                    style: { padding: 8 },
                });
                const cid = typeof t.child === "string" ? t.child : "";
                const child = cid ? nodeFor(cid, ctx, depth + 1) : null;
                if (!child) {
                    if (cid) {
                        ctx.diags.push(diagnostic("sdui.a2ui.tabs",
                            "schema", "warn",
                            `Tabs ${id}: hijo ${cid} inexistente`));
                    }
                    return;
                }
                panels.push({
                    when: { eq: [{ ref: state }, i] },
                    then: {
                        type: "column",
                        props: { role: "tabpanel", label: title },
                        children: [child],
                        style: { gap: 6 },
                    },
                });
            });
            node.type = "column";
            node.style = { gap: 8, ...weight };
            node.children = [
                {
                    type: "row",
                    props: { role: "tablist" },
                    style: { gap: 4 },
                    children: headers,
                },
                ...panels,
            ];
            break;
        }
        case "Modal": {
            const state = localSignal(
                ctx, `__a2ui_modal_${safeSignalId(id)}`, 0,
            );
            const triggerId =
                typeof c.trigger === "string" ? c.trigger : "";
            const contentId =
                typeof c.content === "string" ? c.content : "";
            const trigger = triggerId
                ? nodeFor(triggerId, ctx, depth + 1) : null;
            const content = contentId
                ? nodeFor(contentId, ctx, depth + 1) : null;
            if (!trigger || !content) {
                ctx.diags.push(diagnostic("sdui.a2ui.modal", "schema",
                    "warn", `Modal ${id}: trigger/content inválido`));
                node.type = "text";
                node.text = "[Modal: trigger/content inválido]";
                break;
            }
            if (!addIntent(trigger, "press",
                { set: state, value: { lit: 1 } })) {
                ctx.diags.push(diagnostic("sdui.a2ui.modal", "capability",
                    "warn", `Modal ${id}: trigger ${triggerId} no ` +
                    "interactivo (wrapper) — el diálogo no se abre"));
            }
            const close: RichNode = {
                type: "button",
                props: { role: "button", label: "Cerrar" },
                events: {
                    press: { do: [{ set: state, value: { lit: 0 } }] },
                },
                children: [{ type: "text", text: "×" }],
                style: { padding: 8 },
            };
            node.type = "column";
            node.style = weight;
            node.children = [
                trigger,
                {
                    when: { eq: [{ ref: state }, { lit: 1 }] },
                    then: {
                        type: "column",
                        props: { role: "dialog", label: "Modal" },
                        style: {
                            padding: 16,
                            gap: 8,
                            backgroundColor: "#ffffff",
                            borderColor: "#999999",
                            borderWidth: 1,
                            borderRadius: 8,
                        },
                        children: [
                            {
                                type: "row",
                                style: { justifyContent: "flex-end" },
                                children: [close],
                            },
                            content,
                        ],
                    },
                },
            ];
            break;
        }
        case "ChoicePicker": {
            const opts = Array.isArray(c.options)
                ? c.options as Array<Record<string, unknown>> : [];
            const multiple = String(c.variant ?? "mutuallyExclusive") ===
                "multipleSelection";
            const valueObj = c.value !== null &&
                typeof c.value === "object"
                ? c.value as { path?: unknown } : null;
            const vp = typeof valueObj?.path === "string"
                ? valueObj.path : undefined;
            let state: string;
            if (vp !== undefined && vp.startsWith("/")) {
                state = a2uiSignalName(vp);
                localSignal(ctx, state, []);
                ctx.boundPaths.set(state, vp);
            } else {
                const init = Array.isArray(c.value) ? c.value : [];
                state = localSignal(
                    ctx, `__a2ui_choice_${safeSignalId(id)}`, init);
            }
            const groupLabel = dynProp(dynToExpr(
                c.label, ctx, `${id}.label`));
            const checkedExpr = (value: string): Expr => multiple
                ? { includes: [{ ref: state }, { lit: value }] }
                : {
                    or: [
                        {
                            eq: [
                                { get: [{ ref: state }, 0] },
                                { lit: value },
                            ],
                        },
                        { eq: [{ ref: state }, { lit: value }] },
                    ],
                };
            const nextValue = (pressed: string): Expr => {
                if (!multiple) return { lit: [pressed] };
                const keep: Expr[] = opts
                    .filter((o) => String(o.value ?? "") !== pressed)
                    .map((o) => {
                        const v = String(o.value ?? "");
                        return {
                            if: [
                                {
                                    includes: [
                                        { ref: state }, { lit: v },
                                    ],
                                },
                                { lit: [v] },
                                { lit: [] },
                            ],
                        };
                    });
                const toggle: Expr = {
                    if: [
                        { includes: [{ ref: state }, { lit: pressed }] },
                        { lit: [] },
                        { lit: [pressed] },
                    ],
                };
                return { arrayConcat: [...keep, toggle] };
            };
            const rawLabels: Expr[] = [];
            const optionNodes: RichNode[] = opts.map((o, i) => {
                const value = String(o.value ?? "");
                const raw = dynToExpr(
                    o.label, ctx, `${id}.options.${i}.label`);
                rawLabels.push(raw === null ? "" : raw);
                const label = dynProp(raw);
                return {
                    type: "button",
                    id: `${id}:opt:${i}`,
                    props: {
                        role: multiple ? "checkbox" : "radio",
                        label,
                        checked: { expr: checkedExpr(value) },
                    },
                    events: {
                        press: {
                            do: [{
                                set: state,
                                value: nextValue(value),
                            }],
                        },
                    },
                    children: [{ type: "text", text: label }],
                    style: { padding: 8 },
                };
            });
            const chips = String(c.displayStyle ?? "checkbox") === "chips";
            let list: RichNode = chips
                ? {
                    type: "row",
                    style: { flexWrap: "wrap", gap: 6 },
                    children: optionNodes,
                }
                : {
                    type: "column",
                    style: { gap: 4 },
                    children: optionNodes,
                };
            const groupChildren: RichNode[] = [];
            if (c.filterable === true) {
                const query = localSignal(
                    ctx, `__a2ui_query_${safeSignalId(id)}`, "");
                groupChildren.push({
                    type: "text-input",
                    props: {
                        placeholder: "Buscar",
                        value: { expr: { ref: query } },
                    },
                    events: {
                        input: {
                            do: [{
                                set: query,
                                value: {
                                    get: [{ get: [{ ref: "event" }, "data"] },
                                        "text"],
                                },
                            }],
                        },
                    },
                    style: { height: 36 },
                });
                // Filtro declarativo (substring, sin lower): cada opción
                // se oculta si la query no aparece en su label.
                const wrapped: RichNode[] = optionNodes.map((n, i) => ({
                    when: {
                        or: [
                            { eq: [{ ref: query }, { lit: "" }] },
                            { includes: [{ ref: query }, rawLabels[i]] },
                        ],
                    },
                    then: n,
                }));
                list = chips
                    ? {
                        type: "row",
                        style: { flexWrap: "wrap", gap: 6 },
                        children: wrapped,
                    }
                    : {
                        type: "column",
                        style: { gap: 4 },
                        children: wrapped,
                    };
            }
            groupChildren.push(list);
            node.type = "column";
            node.props = {
                role: multiple ? "group" : "radiogroup",
                label: groupLabel,
            };
            node.style = { gap: 6, ...weight };
            node.children = groupChildren;
            break;
        }
        case "Icon": {
            const rawName = c.name;
            const iconNode = (
                text: unknown, label: unknown, idSuffix?: string,
            ): RichNode => ({
                type: "text",
                id: idSuffix ? `${id}:${idSuffix}` : `${id}:icon`,
                text: text as never,
                props: { role: "img", label } as never,
                style: { fontSize: 20, ...weight },
            });
            if (typeof rawName === "string") {
                node.type = "text";
                node.text = (ICON_GLYPHS[rawName] ?? "■") as never;
                node.props = { role: "img", label: rawName } as never;
                node.style = { fontSize: 20, ...weight };
                if (!(rawName in ICON_GLYPHS)) {
                    ctx.diags.push(diagnostic("sdui.a2ui.icon",
                        "capability", "warn",
                        `Icon ${id}: nombre "${rawName}" fuera del ` +
                        "catálogo — glifo genérico"));
                }
                break;
            }
            if (rawName !== null && typeof rawName === "object" &&
                "svgPath" in (rawName as object)) {
                ctx.diags.push(diagnostic("sdui.a2ui.icon",
                    "capability", "warn",
                    `Icon ${id}: svgPath no portable aún — glifo genérico`));
                node.type = "text";
                node.text = "◆";
                node.props = { role: "img", label: "icon" } as never;
                node.style = { fontSize: 20, ...weight };
                break;
            }
            const ex = dynToExpr(rawName, ctx, `${id}.name`);
            if (ex === null || typeof ex !== "object") {
                return iconNode("■", "icon");
            }
            const cases: Record<string, RichNode> = {};
            for (const [name, glyph] of Object.entries(ICON_GLYPHS)) {
                cases[name] = iconNode(glyph, name, name);
            }
            return {
                id,
                switch: ex as Expr,
                cases,
                default: iconNode({ expr: ex } as never, "icon", "name"),
            } as RichNode;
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
                boundPaths: {},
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
        const locals: Record<string, unknown> = {};
        const boundPaths = new Map<string, string>();
        const ctx: TranslateCtx = {
            surface: s, diags, rowFields: null, depth: 0, locals,
            boundPaths,
        };
        const root = s.components.root !== undefined
            ? nodeFor("root", ctx, 0) : null;
        // La traducción puede emitir avisos (refs rotas, componentes sin
        // materialización) — quedan consultables, nunca se descartan.
        s.diags = diags;
        if (!root) {
            return null;
        }
        const signals = flattenModel(s.model);
        // ADR-0206 — estado local del renderer (tab/modal/query/choice)
        // solo si el data model no aporta la misma clave.
        for (const [k, v] of Object.entries(locals)) {
            if (!(k in signals)) signals[k] = v;
        }
        // Refs ligadas sin dato aún → declaradas a null (spec: el
        // renderer trata undefined con gracia durante el streaming).
        const declared = new Set(Object.keys(signals));
        const scan = (n: RichNode): void => {
            const scanExpr = (e: unknown): void => {
                if (e === null || typeof e !== "object") return;
                for (const r of collectRefsOf(e as Expr)) {
                    if (!declared.has(r)) {
                        signals[r] = null;
                        declared.add(r);
                    }
                }
            };
            const text = n.text;
            if (text !== null && typeof text === "object" &&
                "expr" in text) {
                scanExpr((text as { expr: Expr }).expr);
            }
            for (const map of [n.props, n.style]) {
                for (const v of Object.values(map ?? {})) {
                    if (v !== null && typeof v === "object" &&
                        "expr" in (v as object)) {
                        scanExpr((v as { expr: Expr }).expr);
                    }
                }
            }
            // ADR-0206 — condiciones de Tabs/ChoicePicker y switch de
            // Icon también pueden referenciar paths del data model.
            scanExpr(n.when);
            scanExpr(n.switch);
            (n.children ?? []).forEach(scan);
            if (n.then !== undefined) scan(n.then);
            if (n.else !== undefined) scan(n.else);
            if (n.default !== undefined) scan(n.default);
            for (const c of Object.values(n.cases ?? {})) scan(c);
        };
        scan(root);
        s.boundPaths = Object.fromEntries(boundPaths);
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
        dataSignals: (id) => {
            const s = surfaces[id];
            return s ? flattenModel(s.model) : null;
        },
        boundPaths: (id) => ({
            ...(surfaces[id]?.boundPaths ?? {}),
        }),
        sendDataModel: (id) => surfaces[id]?.sendDataModel === true,
        syncModel: (id, read) => {
            const s = surfaces[id];
            if (!s) return null;
            for (const [sig, pointer] of Object.entries(s.boundPaths)) {
                modelPatch(s.model, pointer, read(sig));
            }
            return s.model;
        },
        envelopeDiagnostics: (id) => [...(surfaces[id]?.diags ?? [])],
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
