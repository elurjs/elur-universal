// src/sdui/a2ui.ts — adaptador renderer A2UI (v0.9/v1.0) → dialecto SDUI.
// ADR-0182 §P3b+ — elur como renderer de un stream A2UI: el adaptador
// mantiene el estado por superficie (components + data model) y
// materializa un `SduiEnvelope` que entra por `mountEnvelope` — todo el
// contrato existente aplica (signals, exprs, intents, fail-closed).
// ADR-0222 — v1.0: el dialecto se fija por superficie en createSurface
// (`version` o URL del catálogo; sin pistas → 0.9); directivas `@path`/
// `@call`/`@index`, mixins `@checks`/`@accessibility`/`@metadata`/
// `@catalogId`, `{path}`/`{call}` planos = literales (@@ escapa),
// createSurface inline, `null` borra en updateDataModel, theme
// rechazado, RPC bidireccional (callRendererFunction →
// rendererFunctionResponse/error, callAgentFunction →
// agentFunctionResponse) por la cola `takeOutbound`/`onOutbound` —
// nunca eval de JS remoto: solo handlers registrados por el host.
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

import type { CatalogRegistry } from "./customCatalog";
import { diagnostic, type Diagnostic } from "./diagnostics";
import type { Expr } from "./expr";
import type { SduiEnvelope } from "./envelope";
import type { Intent } from "./intents";
import type { IRNode } from "../ir/schema";
import type { RichNode } from "./lower";
import {
    normalizePermissionRequirement,
    type PermissionActionKind,
    type PermissionIntentSpec,
    type PermissionRequirement,
} from "./permissions";

/** Mensaje del stream agente→renderer (v0.9 y v1.0 comparten nombres;
 *  v1.0 añade RPC bidireccional). */
export type A2uiMessage = {
    version?: string;
    createSurface?: {
        surfaceId: string;
        catalogId: string;
        sendDataModel?: boolean;
        theme?: { primaryColor?: string; iconUrl?: string; agentDisplayName?: string };
        /** v1.0 — superficie completa en un solo mensaje. */
        components?: Array<{ id: string; component: string } & Record<string, unknown>>;
        dataModel?: Record<string, unknown>;
        metadata?: Record<string, unknown>;
        /** ADR-0242 — acciones declarativas ejecutadas una vez al montar la superficie (permisos, carga inicial). */
        onMount?: unknown[];
        /** ADR-0242 — acciones declarativas ejecutadas cuando la superficie recupera foco (ej. tras volver de Ajustes). */
        onFocus?: unknown[];
    };
    /** ADR-0242 — mensaje push del agente para consultar/pedir un permiso del SO en cualquier momento. */
    requestPermission?: {
        surfaceId: string;
        permission: string;
        mode?: "request" | "check";
        statusPath?: string;
        deniedMessage?: string;
        /** Evento `a2ui.action` opcional disparado de vuelta al agente con `{ permission, status, allowed }`. */
        onResultEvent?: string;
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
    /** v1.0 — el agente invoca una función del renderer. */
    callRendererFunction?: {
        surfaceId?: string;
        callId: string;
        functionCall: { call: string; args?: Record<string, unknown>; catalogId?: string };
    };
    /** v1.0 — respuesta del agente a un `callAgentFunction` nuestro. */
    agentFunctionResponse?: {
        callId: string;
        value?: unknown;
        error?: { code?: string; message?: string };
    };
};

export type A2uiComponent =
    { id: string; component: string } & Record<string, unknown>;

/** Dialecto de entrada por superficie — se fija en `createSurface` y
 *  no cambia (spec: los catálogos mezclados comparten versión). */
export type A2uiSpec = "0.9" | "1.0";

/** ADR-0226 — tokens declarativos de tema por superficie (`theme` en v0.9;
 *  `metadata.theme` en v1.0, donde `createSurface.theme` fue retirado por
 *  la spec). Sin declaración se conservan los tokens por defecto ADR-0225. */
export type A2uiSurfaceTheme = {
    colorScheme?: "light" | "dark";
    primaryColor?: string;
    accentColor?: string;
    backgroundColor?: string;
    cardColor?: string;
    surfaceColor?: string;
    textColor?: string;
    mutedTextColor?: string;
    borderColor?: string;
    padding?: number;
    iconUrl?: string;
    agentDisplayName?: string;
};

type ResolvedA2uiTheme = {
    custom: boolean;
    accent: string;
    buttonText: string;
    backgroundColor?: string;
    padding?: number;
    cardBg: string;
    cardBorder?: string;
    textColor?: string;
    captionColor: string;
    fieldBg: string;
    fieldBorder: string;
    dividerColor: string;
};

export type A2uiDataDelta = {
    changed: Record<string, unknown>;
    removed: string[];
};

type A2uiSurface = {
    surfaceId: string;
    catalogId: string;
    spec: A2uiSpec;
    sendDataModel: boolean;
    theme: ResolvedA2uiTheme;
    components: Record<string, A2uiComponent>;
    model: Record<string, unknown>;
    /** Delta incremental acumulado por `updateDataModel` (O(|subárbol|),
     *  sin recorrer el modelo entero). */
    pendingDelta: { changed: Record<string, unknown>; removed: Set<string> } | null;
    /** ADR-0207 — signal plana → JSON Pointer de los bindings two-way. */
    boundPaths: Record<string, string>;
    /** ADR-0242 — acciones de ciclo de vida declaradas en `createSurface`. */
    onMount?: unknown[];
    onFocus?: unknown[];
    diags: Diagnostic[];
};

/** Función registrada del renderer invocable por el agente (v1.0
 *  `callRendererFunction`). Nunca evalúa JS remoto: el agente solo
 *  nombra handlers ya declarados por el host. `args` viaja crudo. */
export type A2uiRendererFunction =
    (args: Record<string, unknown>) => unknown;

export type A2uiDesignAdapterContext = {
    surfaceId: string;
    componentId: string;
    component: string;
    raw: Record<string, unknown>;
    spec: A2uiSpec;
    isRoot: boolean;
    theme: {
        primaryColor?: string;
        backgroundColor?: string;
        dark: boolean;
    };
};

/** Capa de presentación no-invasiva sobre A2UI estándar de Google (v0.9/v1.0).
 *  Nunca altera el protocolo wire ni el catálogo básico: solo enriquece los
 *  RichNodes producidos en el lowering del cliente/servidor Elur. */
export type A2uiDesignAdapter = {
    enhanceNode?(node: RichNode, ctx: A2uiDesignAdapterContext): RichNode;
    resolveIcon?(
        icon: string | { svgPath: string },
        opts: { color?: string; size?: number; label?: string; id: string },
    ): RichNode | null;
};

export type A2uiRendererOpts = {
    /** Funciones del renderer expuestas al agente (v1.0). */
    rendererFunctions?: Record<string, A2uiRendererFunction>;
    /** ADR-0234 — lista cerrada (`SignerGrants.rendererFunctions`) que
     *  autoriza qué `callRendererFunction` puede invocar el agente. */
    allowedRendererFunctions?: string[] | "*";
    /** ADR-0233/0234 — registry de catálogos custom firmados y validación
     *  de `allowedParents`/`allowedChildren`. */
    catalogRegistry?: CatalogRegistry;
    /** Capa de presentación opcional (`@elurjs/universal-ui`) sobre A2UI estándar. */
    designAdapter?: A2uiDesignAdapter;
    /** Callback push para mensajes renderer→agente (respuestas RPC,
     *  `callAgentFunction`, `error`). Opcional; `takeOutbound()` drena
     *  la cola en modo pull. */
    onOutbound?: (msg: Record<string, unknown>) => void;
    /** Generador de callIds (tests deterministas). */
    nextCallId?: () => string;
};

export type A2uiRenderer = {
    /** Aplica un mensaje del stream; devuelve los diagnósticos nuevos. */
    apply(msg: unknown): Diagnostic[];
    /** Versión del dialecto que la superficie declaró (null si no existe). */
    specVersion(surfaceId: string): A2uiSpec | null;
    /** v1.0 — invoca una función del agente: encola `callAgentFunction`
     *  y devuelve el callId; la respuesta llega por
     *  `agentFunctionResponse` → `onAgentResult`. */
    callAgentFunction(
        surfaceId: string, call: string, args: Record<string, unknown>,
    ): string | null;
    /** Registra el receptor de `agentFunctionResponse` (una sola). */
    onAgentResult(
        cb: (callId: string, ok: boolean, payload: unknown) => void,
    ): void;
    /** Drena la cola de mensajes renderer→agente pendientes. */
    takeOutbound(): Record<string, unknown>[];
    /** Envelope SDUI materializado del estado vigente (null sin root). */
    envelope(surfaceId: string): SduiEnvelope | null;
    /** Snapshot del data model de la superficie (sendDataModel). */
    model(surfaceId: string): Record<string, unknown> | null;
    /** ADR-0207 — signals planas del model, sin re-traducir componentes.
     *  Es la fuente para snapshot completo del model. */
    dataSignals(surfaceId: string): Record<string, unknown> | null;
    /** Drena el delta incremental (claves cambiadas y borradas bajo el
     *  `path` parcheado) del último `updateDataModel` en O(|subárbol|). */
    takeDataDelta(surfaceId: string): A2uiDataDelta | null;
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

export const A2UI_VERSIONS =
    ["v0.9", "v0.9.1", "v1.0", "0.9", "0.9.1", "1.0"] as const;
export const A2UI_BASIC_CATALOG =
    "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
export const A2UI_BASIC_CATALOG_V1 =
    "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const KNOWN_CATALOGS = new Set([A2UI_BASIC_CATALOG, A2UI_BASIC_CATALOG_V1]);

/** Versión → dialecto. El campo `version` del mensaje manda; si falta
 *  se infiere de la URL del catálogo; sin pistas, 0.9 (retrocompatible). */
function detectSpec(msg: A2uiMessage): A2uiSpec {
    const v = String(msg.version ?? "");
    if (v === "1.0" || v === "v1.0") return "1.0";
    const cat = String(msg.createSurface?.catalogId ?? "");
    if (/v1(_0|\b)|v1\.0/.test(cat)) return "1.0";
    return "0.9";
}

/** Clave mixin del envelope de componente según dialecto: v1.0 lleva
 *  prefijo `@` (`@checks`, `@accessibility`, `@metadata`, `@catalogId`). */
function mx(c: A2uiComponent, spec: A2uiSpec, name: string): unknown {
    return spec === "1.0" ? c["@" + name] : c[name];
}

/** Desescapa el prefijo `@@` → `@` en claves literales (v1.0). */
function unescapeAt(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(unescapeAt);
    if (v !== null && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v as object)) {
            out[k.startsWith("@@") ? k.slice(1) : k] = unescapeAt(x);
        }
        return out;
    }
    return v;
}
export const A2UI_COMPONENTS = [
    "Text", "Row", "Column", "Card", "Button", "Image", "Divider",
    "List", "CheckBox", "TextField", "Slider", "DateTimeInput",
    "Tabs", "Modal", "ChoicePicker", "Icon",
] as const;

const SUPPORTED_VERSIONS = new Set<string>(A2UI_VERSIONS);
const BASIC_CATALOG = A2UI_BASIC_CATALOG;

export type A2uiMutationStatus = "idle" | "pending" | "success" | "error";

export interface A2uiMutationSpec {
    /** Identificador lógico de la mutación (default: `action.event.name`). */
    id: string;
    /** JSON Pointer raíz donde se publican `/status`, `/pending` y `/error`
     *  (default: `/__mutations/<id>`). */
    statusPath: string;
    /** Parches optimistas `{ "/path": valor }` aplicados al instante y revertidos
     *  automáticamente si la mutación falla o expira. */
    optimistic?: Record<string, unknown>;
    /** Timeout opcional en ms para rollback automático si el servidor no confirma. */
    timeoutMs?: number;
    /** Deshabilitar el botón mientras `pending === true` (default: `true`). */
    disableWhilePending?: boolean;
}

function normalizeMutationSpec(
    raw: unknown,
    eventName: string,
): A2uiMutationSpec | null {
    if (raw === undefined || raw === null || raw === false) return null;
    if (raw === true) {
        const id = eventName.replace(/[^A-Za-z0-9_-]/g, "_");
        return {
            id,
            statusPath: `/__mutations/${id}`,
            disableWhilePending: true,
        };
    }
    if (typeof raw !== "object" || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const id = typeof o.id === "string" && o.id.length > 0
        ? o.id
        : eventName.replace(/[^A-Za-z0-9_-]/g, "_");
    let statusPath = typeof o.statusPath === "string" && o.statusPath.length > 0
        ? o.statusPath
        : `/__mutations/${id}`;
    if (!statusPath.startsWith("/")) statusPath = "/" + statusPath;
    const optimistic = o.optimistic && typeof o.optimistic === "object" && !Array.isArray(o.optimistic)
        ? (o.optimistic as Record<string, unknown>)
        : undefined;
    const timeoutMs = typeof o.timeoutMs === "number" && o.timeoutMs > 0
        ? o.timeoutMs
        : undefined;
    const disableWhilePending = o.disableWhilePending !== false;
    return {
        id,
        statusPath,
        ...(optimistic ? { optimistic } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        disableWhilePending,
    };
}

/** Acciones que el host debe registrar en `IntentContext.actions` —
 *  `a2ui.action` recibe `{name, surface, ...contexto resuelto}`;
 *  `a2ui.function` recibe `{call, args}` con args crudos (la
 *  interpolación ${/path} de formatString se resuelve a concat/ref,
 *  pero args arbitrarios de functionCall viajan sin resolver). */
export function a2uiActions(handlers: {
    onAction?: (a: Record<string, unknown>) => unknown;
    onFunction?: (a: Record<string, unknown>) => unknown;
}): Record<string, (args: Record<string, unknown>) => void> {
    const out: Record<string, (args: Record<string, unknown>) => void> = {};
    if (handlers.onAction) {
        out["a2ui.action"] = handlers.onAction as (args: Record<string, unknown>) => void;
    }
    if (handlers.onFunction) {
        out["a2ui.function"] = handlers.onFunction as (args: Record<string, unknown>) => void;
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

/** Aplana un subárbol del model bajo `prefix` en `out` en O(|subárbol|). */
function flattenSubtree(
    v: unknown,
    prefix: string,
    out: Record<string, unknown>,
): void {
    if (prefix.length > 0) out[prefix] = v;
    if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
            flattenSubtree(v[i], prefix.length > 0 ? prefix + "." + i : String(i), out);
        }
    } else if (v !== null && typeof v === "object") {
        const entries = Object.entries(v);
        for (let i = 0; i < entries.length; i++) {
            const [k, x] = entries[i];
            flattenSubtree(x, prefix.length > 0 ? prefix + "." + k : k, out);
        }
    }
}

function readAtPointer(
    model: Record<string, unknown>,
    segs: string[],
): { exists: boolean; value: unknown } {
    let cur: unknown = model;
    for (let i = 0; i < segs.length; i++) {
        if (cur === null || typeof cur !== "object") {
            return { exists: false, value: undefined };
        }
        const rec = cur as Record<string, unknown>;
        if (!Object.prototype.hasOwnProperty.call(rec, segs[i])) {
            return { exists: false, value: undefined };
        }
        cur = rec[segs[i]];
    }
    return { exists: true, value: cur };
}

/** Aplana el model a signals: cada path materializa — hojas con su
 *  valor, objetos/arrays como valor atómico bajo su nombre. */
function flattenModel(
    model: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    flattenSubtree(model, "", out);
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

// ADR-0225 — tokens del design system por defecto del dialecto. A2UI es
// semántico puro (sin style): el lowering materializa el aspecto, y debe
// ser idéntico en web/Android/Linux — de ahí acento único, caja unificada
// para campos y propagación explícita del color del label del botón
// (Android no hereda color entre Views como lo hace CSS).
const A2UI_ACCENT = "#2563EB";

function contrastOnHex(hex: string): string {
    const h = hex.trim().replace(/^#/, "");
    const full = h.length === 3
        ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2]
        : h.slice(0, 6);
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return "#FFFFFF";
    const r = parseInt(full.slice(0, 2), 16) / 255;
    const g = parseInt(full.slice(2, 4), 16) / 255;
    const b = parseInt(full.slice(4, 6), 16) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.58 ? "#0F172A" : "#FFFFFF";
}

function resolveSurfaceTheme(raw: unknown): ResolvedA2uiTheme {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {
            custom: false,
            accent: A2UI_ACCENT,
            buttonText: "#FFFFFF",
            cardBg: "#FFFFFF",
            captionColor: "#666666",
            fieldBg: "#FFFFFF",
            fieldBorder: "#64748B",
            dividerColor: "#808080",
        };
    }
    const t = raw as A2uiSurfaceTheme;
    const dark = t.colorScheme === "dark";
    const accent = typeof t.primaryColor === "string" && t.primaryColor
        ? t.primaryColor
        : typeof t.accentColor === "string" && t.accentColor
            ? t.accentColor
            : dark ? "#38BDF8" : A2UI_ACCENT;
    const bg = typeof t.backgroundColor === "string" && t.backgroundColor
        ? t.backgroundColor
        : dark ? "#0F172A" : undefined;
    const cardBg = typeof t.cardColor === "string" && t.cardColor
        ? t.cardColor
        : typeof t.surfaceColor === "string" && t.surfaceColor
            ? t.surfaceColor
            : dark ? "#1E293B" : "#FFFFFF";
    const border = typeof t.borderColor === "string" && t.borderColor
        ? t.borderColor
        : dark ? "#334155" : undefined;
    const textColor = typeof t.textColor === "string" && t.textColor
        ? t.textColor
        : dark ? "#F8FAFC" : undefined;
    const captionColor = typeof t.mutedTextColor === "string" && t.mutedTextColor
        ? t.mutedTextColor
        : dark ? "#94A3B8" : "#666666";
    const padding = typeof t.padding === "number" && Number.isFinite(t.padding) && t.padding >= 0
        ? t.padding : undefined;
    return {
        custom: true,
        accent,
        buttonText: contrastOnHex(accent),
        backgroundColor: bg,
        padding,
        cardBg,
        cardBorder: border,
        textColor,
        captionColor,
        fieldBg: dark ? "#0F172A" : "#FFFFFF",
        fieldBorder: border ?? "#64748B",
        dividerColor: border ?? "#808080",
    };
}

/** Propaga `color`/`fontWeight` de contraste a los Text descendientes sin
 *  color explícito — el label de un Button filled es ilegible oscuro
 *  sobre acento en Android, donde el color no hereda entre Views. */
function tintButtonTexts(node: RichNode, labelColor = "#FFFFFF"): void {
    if (node.type === "text") {
        const st = { ...(node.style as Record<string, unknown> | undefined) };
        if (st.color === undefined || st._a2uiThemeText === true) {
            st.color = labelColor;
        }
        delete st._a2uiThemeText;
        if (st.fontWeight === undefined) st.fontWeight = "500";
        node.style = st as never;
    }
    for (const ch of node.children ?? []) tintButtonTexts(ch, labelColor);
    if (node.then) tintButtonTexts(node.then, labelColor);
    if (node.else) tintButtonTexts(node.else, labelColor);
    if (node.fallback) tintButtonTexts(node.fallback, labelColor);
    for (const branch of Object.values(node.cases ?? {})) {
        tintButtonTexts(branch, labelColor);
    }
}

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
    /** ADR-0233/0234 — registry opcional de catálogos custom y jerarquía. */
    catalogRegistry?: CatalogRegistry;
    /** Capa de presentación no-invasiva (`@elurjs/universal-ui`). */
    designAdapter?: A2uiDesignAdapter;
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
            const key = ctx.surface.spec === "1.0" ? "@path" : "path";
            parts.push(dynToExpr({ [key]: p }, ctx, "formatString") ??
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
    const v1 = ctx.surface.spec === "1.0";
    // Claves directivas por dialecto: 0.9 → path/call; 1.0 → @path/@call
    // (@index extra). En 1.0 un `{path}`/`{call}` plano es LITERAL.
    const pathKey = v1 ? "@path" : "path";
    const callKey = v1 ? "@call" : "call";
    if (v1) {
        for (const k of Object.keys(o)) {
            if (k.startsWith("@") && !k.startsWith("@@") &&
                k !== "@path" && k !== "@call" && k !== "@index") {
                ctx.diags.push(diagnostic("sdui.a2ui.directive", "schema",
                    "warn", `directiva desconocida "${k}" en ${where} ` +
                    "— objeto tratado como literal"));
                break;
            }
        }
        if (o["@index"] !== undefined) {
            if (!ctx.rowFields) {
                ctx.diags.push(diagnostic("sdui.a2ui.directive", "schema",
                    "warn", `@index fuera de template de colección ` +
                    `(${where}) — sin valor`));
                return null;
            }
            ctx.rowFields.add("@index");
            return { ref: "@index" };
        }
    }
    const rawPath = o[pathKey];
    if (typeof rawPath === "string") {
        const p = rawPath;
        if (p.startsWith("/")) return { ref: a2uiSignalName(p) };
        // Relativo — dentro de template de lista es campo de fila.
        const leaf = p.split("/").map(unescapeSeg).pop() ?? p;
        if (ctx.rowFields) {
            ctx.rowFields.add(leaf);
            return { ref: leaf };
        }
        return { ref: leaf };
    }
    const rawCall = o[callKey];
    if (typeof rawCall === "string") {
        const args = (o.args ?? {}) as Record<string, unknown>;
        switch (rawCall) {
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
                const allowed = new Set(["value", "decimals", "grouping"]);
                for (const optKey of Object.keys(args)) {
                    if (!allowed.has(optKey)) {
                        ctx.diags.push(diagnostic("sdui.a2ui.func",
                            "schema", "warn",
                            `formatNumber: arg desconocido "${optKey}" en ${where} (válidos: value, decimals, grouping)`));
                    }
                }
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
                const allowed = new Set(["value", "currency", "decimals", "grouping"]);
                for (const optKey of Object.keys(args)) {
                    if (!allowed.has(optKey)) {
                        ctx.diags.push(diagnostic("sdui.a2ui.func",
                            "schema", "warn",
                            `formatCurrency: arg desconocido "${optKey}" en ${where} (válidos: value, currency, decimals, grouping)`));
                    }
                }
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
                    `${rawCall} (${where}) — se sirve args.value crudo`));
                return dynToExpr(args.value, ctx, where);
        }
    }
    // 1.0 — todo lo demás (incluido `{path}`/`{call}` planos) es
    // literal; las claves `@@x` se desescapan a `@x`.
    if (v1) return { lit: unescapeAt(o) };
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
        const pk = ctx.surface.spec === "1.0" ? "@path" : "path";
        for (const [k, v] of Object.entries(context as object)) {
            if (v !== null && typeof v === "object" &&
                typeof (v as Record<string, unknown>)[pk] === "string") {
                const e = dynToExpr(v, ctx, `action.${name}.${k}`);
                if (e !== null && typeof e === "object") args[k] = e;
                else args[k] = { lit: e };
            } else {
                args[k] = { lit: unescapeAt(v) };
            }
        }
    }
    return args;
}

function a2uiPermissionToIntent(
    rawPerm: unknown,
    ctx: TranslateCtx,
    where: string,
): Intent | null {
    if (!rawPerm || typeof rawPerm !== "object" || Array.isArray(rawPerm)) return null;
    const p = rawPerm as Record<string, unknown>;
    const action: PermissionActionKind | null =
        p.action === "check" || p.action === "request" || p.action === "openSettings"
            ? p.action
            : null;
    if (!action) {
        ctx.diags.push(diagnostic("sdui.a2ui.permission", "schema", "warn",
            `${where}.permission requiere action: "check" | "request" | "openSettings"`));
        return null;
    }
    const name = typeof p.name === "string" && p.name.trim()
        ? p.name.trim()
        : (typeof p.permission === "string" && p.permission.trim() ? p.permission.trim() : undefined);
    if (action !== "openSettings" && !name) {
        ctx.diags.push(diagnostic("sdui.a2ui.permission", "schema", "warn",
            `${where}.permission.${action} requiere name/permission`));
        return null;
    }
    let statusSignal: string | undefined;
    const rawPath = typeof p.statusPath === "string" ? p.statusPath.trim() : "";
    if (rawPath) {
        const norm = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
        statusSignal = a2uiSignalName(norm);
        if (!(statusSignal in ctx.locals)) ctx.locals[statusSignal] = "prompt";
        ctx.boundPaths.set(statusSignal, norm);
    }
    const spec: PermissionIntentSpec = {
        action,
        ...(name ? { name } : {}),
        ...(statusSignal ? { statusSignal } : {}),
        ...(p.abortIfDenied === true ? { abortIfDenied: true } : {}),
    };
    return { permission: spec };
}

function actionToDo(
    action: unknown, surfaceId: string, ctx: TranslateCtx, where = "Button",
): Intent[] | undefined {
    if (action === undefined || action === null) return undefined;
    if (typeof action !== "object" || Array.isArray(action)) {
        ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
            "warn", `${where}.action inválida — use {event:{name,context?}}, {functionCall:{call,args?}} o {permission:{action,name?}}`));
        return undefined;
    }
    const a = action as Record<string, unknown>;
    const prefixIntents: Intent[] = [];
    const reqPerm: PermissionRequirement | null = normalizePermissionRequirement(a.requiresPermission);
    if (reqPerm) {
        let statusSignal: string | undefined;
        if (reqPerm.statusPath) {
            statusSignal = a2uiSignalName(reqPerm.statusPath);
            if (!(statusSignal in ctx.locals)) ctx.locals[statusSignal] = "prompt";
            ctx.boundPaths.set(statusSignal, reqPerm.statusPath);
        }
        prefixIntents.push({
            permission: {
                action: reqPerm.mode === "check" ? "check" : "request",
                name: reqPerm.permission,
                ...(statusSignal ? { statusSignal } : {}),
                abortIfDenied: true,
            },
        });
    }
    if (a.permission !== undefined && a.permission !== null) {
        const pi = a2uiPermissionToIntent(a.permission, ctx, where);
        if (pi) return [...prefixIntents, pi];
        return undefined;
    }
    if (a.module !== undefined && a.module !== null && typeof a.module === "object") {
        const modObj = a.module as {
            call?: unknown;
            args?: unknown;
            resultPath?: unknown;
            statusPath?: unknown;
            onResultEvent?: unknown;
        };
        const call = typeof modObj.call === "string" ? modObj.call.trim() : "";
        const dot = call.lastIndexOf(".");
        if (dot < 1 || dot === call.length - 1) {
            ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
                "warn", `${where}.action.module.call debe tener forma "modulo.comando" (recibido: "${call}")`));
            return undefined;
        }
        const emitArgs: Record<string, Expr> = {
            call: { lit: call },
            args: { lit: unescapeAt(modObj.args ?? {}) },
            surface: { lit: surfaceId },
        };
        if (typeof modObj.resultPath === "string" && modObj.resultPath.trim().length > 0) {
            const rp = modObj.resultPath.trim();
            const norm = rp.startsWith("/") ? rp : `/${rp}`;
            const sig = a2uiSignalName(norm);
            if (!(sig in ctx.locals)) ctx.locals[sig] = null;
            ctx.boundPaths.set(sig, norm);
            emitArgs.resultPath = { lit: norm };
        }
        if (typeof modObj.statusPath === "string" && modObj.statusPath.trim().length > 0) {
            const sp = modObj.statusPath.trim();
            const norm = sp.startsWith("/") ? sp : `/${sp}`;
            const sig = a2uiSignalName(norm);
            const errSig = a2uiSignalName(`${norm}Error`);
            if (!(sig in ctx.locals)) ctx.locals[sig] = "idle";
            if (!(errSig in ctx.locals)) ctx.locals[errSig] = null;
            ctx.boundPaths.set(sig, norm);
            emitArgs.statusPath = { lit: norm };
        }
        if (typeof modObj.onResultEvent === "string" && modObj.onResultEvent.trim().length > 0) {
            emitArgs.onResultEvent = { lit: modObj.onResultEvent.trim() };
        }
        return [...prefixIntents, { emit: "a2ui.module", args: emitArgs }];
    }
    if (a.event !== undefined && a.event !== null && typeof a.event === "object") {
        const ev = a.event as {
            name?: unknown; context?: unknown; userMessage?: unknown;
        };
        if (typeof ev.name !== "string") {
            ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
                "warn", "action.event sin name — ignorado"));
            return undefined;
        }
        const args = actionArgs(ev.name, ev.context, surfaceId, ctx);
        // v1.0 — `userMessage` (DynamicString) acompaña al evento.
        const um = dynToExpr(ev.userMessage, ctx, `action.${ev.name}.userMessage`);
        if (um !== null) {
            args.userMessage = typeof um === "object" ? um : { lit: um };
        }
        const mut = normalizeMutationSpec(a.mutation, ev.name);
        if (mut) {
            args.__mutation = { lit: mut };
            // Pre-registrar signals del ciclo idle → pending → success | error
            // para que bindings en el árbol (`status`, `pending`, `error`) existan desde el primer mount.
            const base = mut.statusPath.replace(/\/+$/, "");
            const statusSig = a2uiSignalName(`${base}/status`);
            const pendingSig = a2uiSignalName(`${base}/pending`);
            const errorSig = a2uiSignalName(`${base}/error`);
            if (!(statusSig in ctx.locals)) ctx.locals[statusSig] = "idle";
            if (!(pendingSig in ctx.locals)) ctx.locals[pendingSig] = false;
            if (!(errorSig in ctx.locals)) ctx.locals[errorSig] = null;
        }
        return [...prefixIntents, { emit: "a2ui.action", args }];
    }
    if (a.functionCall !== undefined && a.functionCall !== null && typeof a.functionCall === "object") {
        // `call`/`args`/`catalogId` de FunctionCall son campos de
        // mensaje — sin prefijo en 1.0. Los args se resuelven por nivel
        // (directivas dinámicas dentro de objetos viajan literales).
        const fc = a.functionCall as { call?: unknown; args?: unknown };
        if (typeof fc.call !== "string") {
            ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
                "warn", "action.functionCall sin call — ignorado"));
            return undefined;
        }
        return [...prefixIntents, {
            emit: "a2ui.function",
            args: {
                call: { lit: fc.call },
                args: { lit: unescapeAt(fc.args ?? null) },
            },
        }];
    }
    ctx.diags.push(diagnostic("sdui.a2ui.action", "schema",
        "warn",
        `${where}.action sin "event", "functionCall", "permission" ni "module" (${Object.keys(a).join(",") || "vacío"})`));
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
/** Path de un binding two-way (`value:{path}`/`{"@path"}` — write-back,
 *  campo de binding, no directiva de lectura: se aceptan ambas formas). */
function bindingPath(v: unknown): string | undefined {
    if (v === null || typeof v !== "object") return undefined;
    const o = v as Record<string, unknown>;
    const p = o.path ?? o["@path"];
    return typeof p === "string" ? p : undefined;
}

function bindValue(
    node: RichNode, valuePath: string | undefined,
    evName: "input" | "change", evField: "text" | "checked" | "progress",
    ctx: TranslateCtx,
): void {
    if (valuePath === undefined || !valuePath.startsWith("/")) return;
    const sig = a2uiSignalName(valuePath);
    ctx.boundPaths.set(sig, valuePath);
    // null (path ausente en el dataModel) no debe pintar el literal
    // "null" en campos de texto — coalesce a "" solo para bindings de
    // texto; progress/checked conservan el ref directo (numérico/bool).
    const valueExpr: Expr = evField === "text"
        ? {
            if: [
                { neq: [{ ref: sig }, null] },
                { ref: sig },
                { lit: "" },
            ],
        } as never
        : ({ ref: sig } as never);
    node.props = { ...node.props, value: { expr: valueExpr } };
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
    const severities: Array<"error" | "warning" | "info"> = [];
    const codes: Array<string | undefined> = [];
    for (const raw of checks) {
        if (raw === null || typeof raw !== "object") {
            exprs.push(null);
            messages.push("");
            severities.push("error");
            codes.push(undefined);
            continue;
        }
        const c = raw as {
            call?: unknown; args?: unknown; message?: unknown;
            valid?: unknown; severity?: unknown; code?: unknown;
        };
        let expr: Expr | null = null;
        if (ctx.surface.spec === "1.0") {
            // v1.0 — el check es un DynamicBoolean (`@call`/`@path`) o
            // un ValidationResult literal (`{valid,code,message,severity}`).
            if (typeof c.valid === "boolean") {
                expr = { lit: c.valid };
            } else {
                const e = dynToExpr(c, ctx, where);
                if (e !== null && typeof e === "object" &&
                    !("lit" in e)) {
                    expr = e as Expr;
                }
            }
        } else if (typeof c.call === "string") {
            const e = dynToExpr(
                { call: c.call, args: c.args }, ctx,
                `${where}.${c.call}`,
            );
            if (e !== null && typeof e === "object") expr = e as Expr;
        }
        if (expr === null) {
            ctx.diags.push(diagnostic("sdui.a2ui.check", "schema",
                "warn", `check no soportado en ${where}: ` +
                `${String(c.call ?? (raw as object)["@call" as keyof object] ?? c.valid)} — ignorado`));
            exprs.push(null);
            messages.push("");
            severities.push("error");
            codes.push(undefined);
            continue;
        }
        exprs.push(expr);
        const msgVal = dynToExpr(c.message, ctx, `${where}.message`);
        const sev = c.severity === "warning" || c.severity === "info"
            ? c.severity : "error";
        const codeStr = typeof c.code === "string" && c.code.length > 0
            ? c.code : undefined;
        severities.push(sev);
        codes.push(codeStr);
        const baseMsg = typeof msgVal === "string" ? msgVal : "Valor inválido";
        messages.push(codeStr ? `[${codeStr}] ${baseMsg}` : baseMsg);
    }
    const valid = exprs.filter((e): e is Expr => e !== null);
    if (valid.length === 0) return root;
    const errorExprs = exprs.filter((e, i): e is Expr => e !== null && severities[i] === "error");
    const invalidList = errorExprs.length > 0 ? errorExprs : valid;
    const invalid: Expr = invalidList.length === 1
        ? { not: invalidList[0] }
        : { or: invalidList.map((e) => ({ not: e })) };
    const firstCode = codes.find((cd) => cd !== undefined);
    invalidTarget.props = {
        ...(invalidTarget.props ?? {}),
        invalid: { expr: invalid },
        ...(firstCode ? { hint: firstCode } : {}),
    };

    let message: RichNode = { type: "text", text: "" };
    for (let i = exprs.length - 1; i >= 0; i--) {
        const expr = exprs[i];
        if (expr === null) continue;
        const sevColor = severities[i] === "warning"
            ? "#D97706"
            : severities[i] === "info"
                ? "#2563EB"
                : "#b00020";
        message = {
            when: { not: expr },
            then: {
                type: "text",
                text: messages[i],
                props: { live: "polite" } as never,
                style: { color: sevColor, fontSize: 12 },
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

export const A2UI_ICON_NAMES = Object.keys(ICON_GLYPHS);

const COMMON_COMPONENT_KEYS = new Set([
    "id", "component", "weight",
    "accessibility", "@accessibility",
    "checks", "@checks",
    "metadata", "@metadata",
    "catalogId", "@catalogId",
]);

const COMPONENT_PROP_KEYS: Readonly<Record<string, readonly string[]>> = {
    Text: ["text", "variant"],
    Row: ["children", "child", "justify", "align", "gap"],
    Column: ["children", "child", "justify", "align", "gap"],
    Card: ["child"],
    Button: ["child", "action", "variant"],
    Image: ["url", "fit", "description", "variant"],
    Divider: ["axis"],
    List: ["children", "child", "axis", "direction", "justify", "align", "gap"],
    CheckBox: ["label", "value"],
    TextField: ["label", "placeholder", "value", "variant", "rows"],
    Slider: ["value", "minValue", "maxValue", "steps", "label"],
    DateTimeInput: ["label", "value", "type", "mode", "enableDate", "enableTime"],
    Tabs: ["tabs"],
    Modal: ["trigger", "content"],
    ChoicePicker: ["label", "options", "value", "variant", "displayStyle", "filterable"],
    Icon: ["name"],
};

/** Esquema normativo del catálogo básico A2UI para `sdui_catalog` (MCP/CLI):
 *  mensajes, bindings por versión, acciones, iconos y props por componente. */
export const A2UI_CATALOG_SPEC = {
    messages: {
        createSurface: "{ version?: \"0.9\"|\"1.0\", createSurface: { surfaceId: string, catalogId: string, sendDataModel?: boolean, dataModel?: object, components?: A2uiComponent[] /* inline en v1.0 */, metadata?: { theme?: { colorScheme?: \"light\"|\"dark\", primaryColor?: string, backgroundColor?: string, cardColor?: string, textColor?: string, mutedTextColor?: string, borderColor?: string, padding?: number } } } }",
        updateComponents: "{ version?: \"0.9\"|\"1.0\", updateComponents: { surfaceId: string, components: Array<{ id: string, component: string, ...props }> /* el nodo id:\"root\" monta la superficie */ } }",
        updateDataModel: "{ version?: \"0.9\"|\"1.0\", updateDataModel: { surfaceId: string, path?: \"/json/pointer\", value?: any /* requerido en v1.0; null borra en v1.0, omitir borra en v0.9 */ } }",
        deleteSurface: "{ deleteSurface: { surfaceId: string } }",
        callRendererFunction: "{ version: \"1.0\", callRendererFunction: { surfaceId?: string, callId: string, functionCall: { call: string, args?: object } } }",
        agentFunctionResponse: "{ version: \"1.0\", agentFunctionResponse: { callId: string, value?: any, error?: { code?: string, message?: string } } }",
    },
    dynamicValues: {
        "0.9": {
            pathBinding: "{ path: \"/user/name\" }",
            functionCall: "{ call: \"formatString\"|\"formatNumber\"|\"formatCurrency\"|\"formatDate\"|\"pluralize\"|\"and\"|\"or\"|\"not\"|\"required\"|\"numeric\"|\"email\"|\"regex\"|\"length\", args: object }",
        },
        "1.0": {
            pathBinding: "{ \"@path\": \"/user/name\" } /* {path} sin @ es literal en v1.0 */",
            functionCall: "{ \"@call\": \"formatString\"|..., args: object }",
        },
    },
    actions: {
        event: "{ event: { name: string, context?: Record<string, DynamicValue | literal>, userMessage?: DynamicString } } /* emite a2ui.action leída con sdui_actions */",
        functionCall: "{ functionCall: { call: string, args?: object } } /* emite a2ui.function */",
    },
    mixins: {
        common: ["id", "component", "weight"],
        "0.9": ["accessibility", "checks", "metadata", "catalogId"],
        "1.0": ["@accessibility", "@checks", "@metadata", "@catalogId"],
    },
    icons: A2UI_ICON_NAMES,
    componentSchemas: {
        Text: { required: ["text"], props: { text: "DynamicString", variant: ["h1", "h2", "h3", "h4", "h5", "body", "caption"] } },
        Row: { required: ["children"], props: { children: "string[] | { path: string, componentId: string }", justify: Object.keys(JUSTIFY), align: Object.keys(ALIGN), gap: "number?" } },
        Column: { required: ["children"], props: { children: "string[] | { path: string, componentId: string }", justify: Object.keys(JUSTIFY), align: Object.keys(ALIGN), gap: "number?" } },
        Card: { required: ["child"], props: { child: "string (id de componente)" } },
        Button: { required: ["child"], props: { child: "string (id de Text/Row/...)", action: "{ event: { name, context? } } | { functionCall: { call, args? } }", variant: ["primary", "borderless"] } },
        Image: { required: ["url"], props: { url: "DynamicString", description: "DynamicString (alt/a11y)", fit: ["contain", "cover", "fill", "none", "scaleDown"] } },
        Divider: { required: [], props: { axis: ["horizontal", "vertical"] } },
        List: { required: ["children"], props: { children: "string[] (scrollable estático) | { path: \"/items\", componentId: \"tplId\" } (lista virtual)", axis: ["vertical", "horizontal"], gap: "number?" } },
        CheckBox: { required: ["label", "value"], props: { label: "DynamicString", value: "{ path: \"/bool\" } | { \"@path\": \"/bool\" }" } },
        TextField: { required: ["label"], props: { label: "DynamicString", placeholder: "DynamicString (v1.0)", value: "{ path: \"/str\" } | { \"@path\": \"/str\" }", variant: ["shortText", "longText", "number", "obscured"], rows: "number? (longText)" } },
        Slider: { required: ["value"], props: { value: "{ path: \"/num\" } | { \"@path\": \"/num\" }", minValue: "DynamicNumber (default 0)", maxValue: "DynamicNumber (default 100)", label: "DynamicString?" } },
        DateTimeInput: { required: ["value"], props: { label: "DynamicString?", value: "{ path: \"/iso\" } | { \"@path\": \"/iso\" }", type: ["date", "time", "datetime"] } },
        Tabs: { required: ["tabs"], props: { tabs: "Array<{ title: DynamicString, child: string }>" } },
        Modal: { required: ["trigger", "content"], props: { trigger: "string (id de Button)", content: "string (id de contenido)" } },
        ChoicePicker: { required: ["options"], props: { label: "DynamicString?", options: "Array<{ label: DynamicString, value: string }>", value: "{ path: \"/arr\" } | string[]", variant: ["mutuallyExclusive", "multipleSelection"], displayStyle: ["checkbox", "chips"], filterable: "boolean?" } },
        Icon: { required: ["name"], props: { name: "IconName | DynamicString" } },
    },
} as const;

/** Recoge los paths relativos que un template de lista usa como campos
 *  de fila (primera pasada — el translate real los re-registra). */
function collectRowFields(
    rootId: string, ctx: TranslateCtx, out: Set<string>,
): void {
    const c = ctx.surface.components[rootId];
    if (!c) return;
    const pk = ctx.surface.spec === "1.0" ? "@path" : "path";
    const stack: unknown[] = [c];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n === null || typeof n !== "object") continue;
        if (Array.isArray(n)) {
            for (const x of n) stack.push(x);
            continue;
        }
        const o = n as Record<string, unknown>;
        const rp = o[pk];
        if (typeof rp === "string" && !rp.startsWith("/")) {
            const leaf = rp.split("/").map(unescapeSeg).pop();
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

/** `@accessibility`/`accessibility` del envelope → props semánticas
 *  (`label` ya viaja por update-semantics en los cuatro hosts). */
function applyA11y(
    node: RichNode, c: A2uiComponent | undefined,
    ctx: TranslateCtx, where: string,
): void {
    if (!c) return;
    const a = mx(c, ctx.surface.spec, "accessibility");
    if (a === null || typeof a !== "object") return;
    const ax = a as { label?: unknown; description?: unknown; role?: unknown };
    const label = dynToExpr(ax.label, ctx, `${where}.@accessibility.label`);
    const props: Record<string, unknown> = { ...(node.props ?? {}) };
    if (label !== null) props.label = dynProp(label);
    if (typeof ax.description === "string") props.description = ax.description;
    if (typeof ax.role === "string") props.role = ax.role;
    node.props = props;
}

function nodeFor(
    id: string, ctx: TranslateCtx, depth: number,
): RichNode | null {
    const n = nodeForRaw(id, ctx, depth);
    if (!n) return null;
    const raw = ctx.surface.components[id];
    applyA11y(n, raw, ctx, id);
    if (ctx.designAdapter?.enhanceNode && raw) {
        return ctx.designAdapter.enhanceNode(n, {
            surfaceId: ctx.surface.surfaceId,
            componentId: id,
            component: String(raw.component ?? ""),
            raw,
            spec: ctx.surface.spec,
            isRoot: id === "root" && depth === 0,
            theme: {
                primaryColor: ctx.surface.theme.accent,
                backgroundColor: ctx.surface.theme.backgroundColor,
                dark: ctx.surface.theme.backgroundColor
                    ? contrastOnHex(ctx.surface.theme.backgroundColor) === "#FFFFFF"
                    : false,
            },
        });
    }
    return n;
}

function nodeForRaw(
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
    const spec = ctx.surface.spec;
    // Resolución estricta de catálogo: override del componente → default
    // de superficie → error. Un catálogo ajeno no renderiza en falso.
    const catOverride = mx(c, spec, "catalogId");
    if (typeof catOverride === "string" && catOverride.length > 0) {
        if (!KNOWN_CATALOGS.has(catOverride) &&
            catOverride !== ctx.surface.catalogId) {
            ctx.diags.push(diagnostic("sdui.a2ui.catalog", "capability",
                "warn", `catálogo desconocido en ${id}: ${catOverride} ` +
                "— fallback declarativo"));
            return unsupported(ctx, `${String(kind)}@${catOverride}`, id);
        }
        const catSpec = /v1(_0|\b)|v1\.0/.test(catOverride) ? "1.0" : "0.9";
        if (catSpec !== spec) {
            ctx.diags.push(diagnostic("sdui.a2ui.catalog", "schema",
                "warn", `${id}: @catalogId ${catOverride} de otra ` +
                `versión que la superficie (${spec}) — error de mezcla`));
            return unsupported(ctx, `${String(kind)}@${catOverride}`, id);
        }
    }
    const node: RichNode = { id, type: "column" };

    // Propiedades comunes de layout de fila/columna.
    const layoutStyle = (): Record<string, unknown> => {
        const st: Record<string, unknown> = {};
        const j = JUSTIFY[String(c.justify ?? "")];
        const a = ALIGN[String(c.align ?? "")];
        if (j) st.justifyContent = j;
        if (a) st.alignItems = a;
        if (typeof c.gap === "number" && Number.isFinite(c.gap)) st.gap = c.gap;
        return st;
    };
    const weight = typeof c.weight === "number" ? { flex: c.weight } : {};

    const knownProps = COMPONENT_PROP_KEYS[kind];
    if (knownProps) {
        for (const key of Object.keys(c)) {
            if (!COMMON_COMPONENT_KEYS.has(key) && !knownProps.includes(key)) {
                ctx.diags.push(diagnostic(
                    "sdui.a2ui.prop", "schema", "warn",
                    `${kind} (${id}): prop desconocida "${key}" — ignorada en A2UI`,
                    {
                        nodeId: id,
                        expected: knownProps.join(","),
                        hint: `props válidas de ${kind}: ${knownProps.join(", ")}`,
                    },
                ));
            }
        }
    }

    const thm = ctx.surface.theme;
    const fieldStyle = (): Record<string, unknown> => ({
        borderWidth: 1,
        borderColor: thm.fieldBorder,
        borderRadius: 8,
        backgroundColor: thm.fieldBg,
        paddingInline: 12,
        paddingBlock: 8,
        ...(thm.textColor ? { color: thm.textColor } : {}),
    });

    switch (kind) {
        case "Text": {
            node.type = "text";
            node.text = dynProp(
                dynToExpr(c.text, ctx, `${id}.text`)) as never;
            const variant = String(c.variant ?? "body");
            const baseVar = VARIANT_STYLE[variant] ?? {};
            node.style = {
                ...baseVar,
                ...(variant === "caption"
                    ? { color: thm.captionColor }
                    : thm.textColor
                        ? { color: thm.textColor, _a2uiThemeText: true }
                        : {}),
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
                backgroundColor: thm.cardBg,
                ...(thm.cardBorder ? { borderWidth: 1, borderColor: thm.cardBorder } : {}),
                ...weight,
            };
            break;
        }
        case "Button": {
            node.type = "button";
            const child = c.child !== undefined
                ? nodeFor(String(c.child), ctx, depth + 1) : null;
            if (child) tintButtonTexts(child, thm.buttonText);
            node.children = child ? [child] : [];
            const intents = actionToDo(c.action, ctx.surface.surfaceId, ctx, `Button(${id})`);
            if (intents) node.events = { press: { do: intents } };
            if (c.action && typeof c.action === "object" && !Array.isArray(c.action)) {
                const actObj = c.action as Record<string, unknown>;
                const evName = actObj.event && typeof actObj.event === "object" &&
                    typeof (actObj.event as { name?: unknown }).name === "string"
                    ? (actObj.event as { name: string }).name
                    : id;
                const mut = normalizeMutationSpec(actObj.mutation, evName);
                if (mut && mut.disableWhilePending !== false) {
                    const base = mut.statusPath.replace(/\/+$/, "");
                    node.props = {
                        ...(node.props ?? {}),
                        disabled: { expr: { ref: a2uiSignalName(`${base}/pending`) } },
                    };
                }
            }
            node.style = {
                padding: 12, minHeight: 44, minWidth: 44,
                justifyContent: "center", alignItems: "center",
                backgroundColor: thm.accent, borderRadius: 999,
                ...weight,
            };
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
                ? { width: 1, alignSelf: "stretch", backgroundColor: thm.dividerColor }
                : { height: 1, alignSelf: "stretch", backgroundColor: thm.dividerColor };
            Object.assign(node.style, weight);
            break;
        }
        case "List": {
            const ch = childrenOf(c, ctx, depth);
            const horiz = String(c.axis ?? c.direction ?? "vertical") === "horizontal";
            if (ch.list) {
                node.type = "list";
                node.list = ch.list;
                if (horiz) node.props = { horizontal: true };
            } else {
                // List estática = contenedor scrollable.
                node.type = "scroll-view";
                node.children = ch.children ?? [];
                if (horiz) node.props = { horizontal: true };
            }
            node.style = {
                ...(horiz ? { flexDirection: "row" } : {}),
                ...layoutStyle(),
                ...weight,
            };
            break;
        }
        case "CheckBox": {
            node.type = "row";
            const lblVal = dynToExpr(c.label, ctx, `${id}.label`);
            const lblProp = lblVal !== null ? dynProp(lblVal) : id;
            // `variant` convierte el switch en casilla nativa (web,
            // Android y Linux la materializan desde ADR-0195/P1).
            const sw: RichNode = {
                type: "switch",
                style: { width: 44, height: 44, accentColor: thm.accent },
                props: { variant: "checkbox", label: lblProp },
            };
            const vp = bindingPath(c.value);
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
                text: dynProp(lblVal),
                ...(thm.textColor ? { style: { color: thm.textColor } } : {}),
            };
            node.children = [sw, lbl];
            node.style = { minHeight: 44, alignItems: "center", gap: 8, ...weight };
            return withChecks(node, sw, mx(c, spec, "checks"), ctx, id);
        }
        case "TextField": {
            node.type = "text-input";
            node.props = {};
            // v1.0 — `placeholder` prop dedicado; `label` queda como
            // accesible. En 0.9 el label alimenta placeholder y label a11y.
            const ph = dynToExpr(
                spec === "1.0" ? (c.placeholder ?? c.label) : c.label,
                ctx, `${id}.placeholder`);
            node.props.placeholder = dynProp(ph) as never;
            const rawLbl = c.label !== undefined
                ? dynToExpr(c.label, ctx, `${id}.label`)
                : ph;
            node.props.label = rawLbl !== null ? dynProp(rawLbl) : id;
            if (spec === "1.0" && c.value === undefined) {
                ctx.diags.push(diagnostic("sdui.a2ui.field", "schema",
                    "warn", `TextField ${id}: value requerido en v1.0`));
            }
            const v = String(c.variant ?? "shortText");
            if (v === "number") node.props.keyboard = "number";
            if (v === "obscured") node.props.keyboard = "password";
            let minH = 44;
            if (v === "longText") {
                node.props.multiline = true;
                const rows = typeof c.rows === "number" && c.rows > 0 ? c.rows : 3;
                if (typeof c.rows === "number" && c.rows > 0) {
                    node.props.rows = c.rows;
                }
                minH = Math.max(44, rows * 22 + 16);
            }
            const vp = bindingPath(c.value);
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            node.style = { minHeight: minH, ...fieldStyle(), ...weight };
            return withChecks(node, node, mx(c, spec, "checks"), ctx, id);
        }
        case "Slider": {
            node.type = "slider";
            const mn = dynToExpr(c.minValue, ctx, `${id}.min`);
            const mxv = dynToExpr(c.maxValue, ctx, `${id}.max`);
            const sLbl = c.label !== undefined
                ? dynToExpr(c.label, ctx, `${id}.label`) : null;
            const stepNum = typeof c.steps === "number" && isFinite(c.steps) && c.steps > 0
                ? c.steps : undefined;
            node.props = {
                min: (mn === null ? 0 : dynProp(mn)) as never,
                max: (mxv === null ? 100 : dynProp(mxv)) as never,
                label: sLbl !== null ? dynProp(sLbl) : id,
                ...(stepNum !== undefined ? { step: stepNum } : {}),
            };
            const vp = bindingPath(c.value);
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "progress", ctx);
            node.style = { minHeight: 44, accentColor: thm.accent, ...weight };
            return withChecks(node, node, mx(c, spec, "checks"), ctx, id);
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
            const dtLbl = dynToExpr(c.label, ctx, `${id}.label`);
            node.type = "text-input";
            node.props = {
                placeholder: dynProp(dtLbl) as never,
                label: dtLbl !== null ? dynProp(dtLbl) : id,
                keyboard,
            };
            const vp = bindingPath(c.value);
            bindValue(node,
                typeof vp === "string" ? vp : undefined,
                "input", "text", ctx);
            node.style = { minHeight: 44, ...fieldStyle(), ...weight };
            return withChecks(node, node, mx(c, spec, "checks"), ctx, id);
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
                    children: [{
                        type: "text",
                        text: title,
                        ...(thm.textColor
                            ? { style: { color: thm.textColor, _a2uiThemeText: true } }
                            : {}),
                    }],
                    style: { padding: 8, minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" },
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
                children: [{
                    type: "text",
                    text: "×",
                    ...(thm.textColor
                        ? { style: { color: thm.textColor, _a2uiThemeText: true } }
                        : {}),
                }],
                style: { padding: 8, minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" },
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
            const vp = bindingPath(c.value);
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
                    children: [{
                        type: "text",
                        text: label,
                        // Sin color el texto cae al default del sistema
                        // (oscuro, pensado para fondo claro) — ilegible
                        // sobre un theme oscuro en Android/Linux, donde no
                        // hay cascada que lo rescate.
                        ...(thm.textColor
                            ? { style: { color: thm.textColor, _a2uiThemeText: true } }
                            : {}),
                    }],
                    style: { padding: 8, minHeight: 44, minWidth: 44, justifyContent: "center" },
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
                        label: "Buscar",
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
                    style: { minHeight: 44 },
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
                style: {
                    fontSize: 20,
                    ...(thm.textColor ? { color: thm.textColor, _a2uiThemeText: true } : {}),
                    ...weight,
                },
            });
            if (typeof rawName === "string") {
                if (ctx.designAdapter?.resolveIcon) {
                    const resolved = ctx.designAdapter.resolveIcon(rawName, {
                        id,
                        color: thm.textColor,
                        size: 20,
                        label: rawName,
                    });
                    if (resolved) {
                        if (Object.keys(weight).length > 0) {
                            resolved.style = { ...(resolved.style ?? {}), ...weight };
                        }
                        return resolved;
                    }
                }
                node.type = "text";
                node.text = (ICON_GLYPHS[rawName] ?? "■") as never;
                node.props = { role: "img", label: rawName } as never;
                node.style = {
                    fontSize: 20,
                    ...(thm.textColor ? { color: thm.textColor, _a2uiThemeText: true } : {}),
                    ...weight,
                };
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
                const svgPathStr = String((rawName as { svgPath?: unknown }).svgPath ?? "");
                if (svgPathStr && ctx.designAdapter?.resolveIcon) {
                    const resolved = ctx.designAdapter.resolveIcon(
                        { svgPath: svgPathStr },
                        { id, color: thm.textColor, size: 20, label: "icon" },
                    );
                    if (resolved) {
                        if (Object.keys(weight).length > 0) {
                            resolved.style = { ...(resolved.style ?? {}), ...weight };
                        }
                        return resolved;
                    }
                }
                ctx.diags.push(diagnostic("sdui.a2ui.icon",
                    "capability", "warn",
                    `Icon ${id}: svgPath no portable aún — glifo genérico`));
                node.type = "text";
                node.text = "◆";
                node.props = { role: "img", label: "icon" } as never;
                node.style = {
                    fontSize: 20,
                    ...(thm.textColor ? { color: thm.textColor, _a2uiThemeText: true } : {}),
                    ...weight,
                };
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
        default: {
            if (ctx.catalogRegistry) {
                const catId = ctx.surface.catalogId ?? A2UI_BASIC_CATALOG_V1;
                const custom = ctx.catalogRegistry.resolve(catId, String(kind));
                if (custom) {
                    const childIds = Array.isArray(c.children)
                        ? (c.children as string[])
                        : (typeof c.child === "string" ? [c.child] : []);
                    const renderedChildren: RichNode[] = [];
                    for (const cid of childIds) {
                        const childComp = ctx.surface.components[cid];
                        if (childComp && typeof childComp.component === "string") {
                            const hDiag = ctx.catalogRegistry.validateParentChild(
                                catId, String(kind), childComp.component);
                            if (hDiag) ctx.diags.push(hDiag);
                        }
                        const cn = nodeFor(cid, ctx, depth + 1);
                        if (cn) renderedChildren.push(cn);
                    }
                    if (custom.render) {
                        const resolvedProps: Record<string, unknown> = {};
                        for (const [pk, pv] of Object.entries(c)) {
                            if (pk === "id" || pk === "component" || pk === "children" || pk === "child") {
                                resolvedProps[pk] = pv;
                                continue;
                            }
                            if (typeof pv === "string" && pv.includes("${")) {
                                resolvedProps[pk] = dynProp(interpFormatString(pv, ctx));
                            } else if (pv !== null && typeof pv === "object" && !Array.isArray(pv) &&
                                ("path" in (pv as object) || "@path" in (pv as object) ||
                                    "call" in (pv as object) || "@call" in (pv as object))) {
                                const ex = dynToExpr(pv, ctx, `${id}.${pk}`);
                                resolvedProps[pk] = ex !== null ? dynProp(ex) : pv;
                            } else {
                                resolvedProps[pk] = pv;
                            }
                        }
                        const rendered = custom.render(resolvedProps, renderedChildren);
                        const customIntents = c.action !== undefined
                            ? actionToDo(c.action, ctx.surface.surfaceId, ctx, String(kind))
                            : undefined;
                        return {
                            ...rendered,
                            id: rendered.id ?? id,
                            ...(customIntents
                                ? {
                                    events: {
                                        ...(rendered.events ?? {}),
                                        press: { do: customIntents },
                                    },
                                }
                                : {}),
                        };
                    }
                    if (custom.schema.fallback) {
                        return { ...custom.schema.fallback, id };
                    }
                }
            }
            return unsupported(ctx, String(kind), id);
        }
    }
    return node;
}

/** Crea el renderer — un estado por surfaceId, mensajes aplicados en
 *  orden de stream (el transporte garantiza el orden). v1.0: la cola
 *  `outbound` lleva las respuestas RPC y los `callAgentFunction`. */
export function createA2uiRenderer(opts?: A2uiRendererOpts): A2uiRenderer {
    const surfaces: Record<string, A2uiSurface> = {};
    const outbound: Record<string, unknown>[] = [];
    let callSeq = 0;
    const nextCallId = opts?.nextCallId ??
        (() => `call-${++callSeq}-${Date.now().toString(36)}`);
    let agentResultCb:
        ((callId: string, ok: boolean, payload: unknown) => void) | null =
        null;

    const pushOutbound = (m: Record<string, unknown>): void => {
        outbound.push(m);
        try {
            opts?.onOutbound?.(m);
        } catch {
            // El callback del host no puede romper el renderer.
        }
    };

    const replyError = (
        callId: string, code: string, message: string,
    ): void => {
        pushOutbound({
            error: { code, message, functionCallId: callId },
        });
    };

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
            const spec = detectSpec(m);
            if (!KNOWN_CATALOGS.has(cs.catalogId)) {
                diags.push(diagnostic("sdui.a2ui.catalog", "capability",
                    "warn", `catalogId no declarado como básico: ` +
                    `${cs.catalogId} — componentes desconocidos caen a ` +
                    "fallback"));
            }
            if (spec === "1.0" && cs.theme !== undefined) {
                diags.push(diagnostic("sdui.a2ui.theme", "schema",
                    "warn", "createSurface.theme eliminado en v1.0 — " +
                    "ignorado"));
            }
            const themeRaw = spec === "1.0"
                ? (cs.metadata as { theme?: unknown } | undefined)?.theme
                : cs.theme;
            surfaces[cs.surfaceId] = {
                surfaceId: cs.surfaceId,
                catalogId: cs.catalogId ?? "",
                spec,
                sendDataModel: cs.sendDataModel === true,
                theme: resolveSurfaceTheme(themeRaw),
                components: {},
                model: {},
                pendingDelta: null,
                boundPaths: {},
                ...(Array.isArray(cs.onMount) ? { onMount: cs.onMount } : {}),
                ...(Array.isArray(cs.onFocus) ? { onFocus: cs.onFocus } : {}),
                diags: [],
            };
            // v1.0 — el create puede traer la superficie completa.
            const s = surfaces[cs.surfaceId];
            for (const c of cs.components ?? []) {
                if (typeof c?.id === "string" &&
                    typeof c?.component === "string") {
                    s.components[c.id] = c;
                } else {
                    diags.push(diagnostic("sdui.a2ui.component", "schema",
                        "warn", "componente inline sin id/component " +
                        "— omitido"));
                }
            }
            if (cs.dataModel !== null && typeof cs.dataModel === "object") {
                modelPatch(s.model, "/", cs.dataModel);
            }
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
            if (s.spec === "1.0" && !("value" in ud)) {
                diags.push(diagnostic("sdui.a2ui.data", "schema",
                    "warn", "updateDataModel sin value en v1.0 — " +
                    "mensaje rechazado"));
                return diags;
            }
            // v1.0: `value:null` borra la entrada (spec); 0.9 conserva
            // el set de null. `undefined` borra en ambos.
            const effectiveVal = (s.spec === "1.0" && ud.value === null)
                ? undefined
                : ud.value;
            const path = ud.path;
            const changed: Record<string, unknown> = {};
            const removed: string[] = [];

            if (path === undefined || path === "/" || path === "") {
                // Sustitución completa del modelo raíz.
                const oldFlat = flattenModel(s.model);
                modelPatch(s.model, path, effectiveVal);
                const newFlat = flattenModel(s.model);
                for (const [k, v] of Object.entries(newFlat)) changed[k] = v;
                for (const k of Object.keys(oldFlat)) {
                    if (!(k in newFlat)) removed.push(k);
                }
            } else {
                // Parcheo incremental O(profundidad + |subárbol|):
                // nunca recorre claves hermanas del modelo.
                const segs = path.split("/").slice(1).map(unescapeSeg);
                const targetName = segs.filter((seg) => seg.length > 0).join(".");
                const oldEntry = readAtPointer(s.model, segs);
                const oldFlat: Record<string, unknown> = {};
                if (oldEntry.exists) {
                    flattenSubtree(oldEntry.value, targetName, oldFlat);
                }

                modelPatch(s.model, path, effectiveVal);

                if (effectiveVal !== undefined) {
                    flattenSubtree(effectiveVal, targetName, changed);
                }
                // Actualizar referencias de ancestros en O(profundidad)
                let cur: unknown = s.model;
                let ancPrefix = "";
                for (let i = 0; i < segs.length - 1; i++) {
                    if (cur === null || typeof cur !== "object") break;
                    const seg = segs[i];
                    cur = (cur as Record<string, unknown>)[seg];
                    ancPrefix = ancPrefix.length > 0 ? `${ancPrefix}.${seg}` : seg;
                    changed[ancPrefix] = cur;
                }
                for (const k of Object.keys(oldFlat)) {
                    if (!(k in changed)) removed.push(k);
                }
            }

            if (!s.pendingDelta) {
                s.pendingDelta = { changed: {}, removed: new Set<string>() };
            }
            for (const [k, v] of Object.entries(changed)) {
                s.pendingDelta.changed[k] = v;
                s.pendingDelta.removed.delete(k);
            }
            for (let i = 0; i < removed.length; i++) {
                delete s.pendingDelta.changed[removed[i]];
                s.pendingDelta.removed.add(removed[i]);
            }
            return diags;
        }
        if (m.requestPermission) {
            // Mensaje push del agente manejado en vivo por `mountA2uiSurface` (ADR-0242);
            // no modifica estructura ni genera diagnóstico de mensaje desconocido.
            return diags;
        }
        if (m.deleteSurface) {
            delete surfaces[m.deleteSurface.surfaceId];
            return diags;
        }
        if (m.callRendererFunction) {
            const rf = m.callRendererFunction;
            const callId = String(rf.callId ?? "");
            const name = rf.functionCall?.call;
            if (opts?.allowedRendererFunctions !== undefined &&
                typeof name === "string") {
                const allow = opts.allowedRendererFunctions;
                const permitted = allow === "*" || allow.includes(name);
                if (!permitted) {
                    if (callId) {
                        replyError(callId, "FUNCTION_UNAUTHORIZED",
                            `función "${name}" denegada por SignerGrants.rendererFunctions`);
                    }
                    diags.push(diagnostic("sdui.grant.renderer_function",
                        "intent-auth", "error",
                        `callRendererFunction "${name}" fuera de grants`));
                    return diags;
                }
            }
            const fn = typeof name === "string"
                ? opts?.rendererFunctions?.[name] : undefined;
            if (!callId || typeof name !== "string" || !fn) {
                if (callId) {
                    replyError(callId, "INVALID_FUNCTION_CALL",
                        `función del renderer no registrada: ` +
                        `${String(name ?? "?")}`);
                }
                diags.push(diagnostic("sdui.a2ui.rpc", "schema", "warn",
                    `callRendererFunction inválido: ${String(name)} ` +
                    `(${callId})`));
                return diags;
            }
            const args = (rf.functionCall.args ?? {}) as
                Record<string, unknown>;
            try {
                const r = fn(args);
                if (r !== null && typeof r === "object" &&
                    typeof (r as Promise<unknown>).then === "function") {
                    (r as Promise<unknown>).then(
                        (value) => pushOutbound({
                            rendererFunctionResponse: {
                                callId, value: value ?? null,
                            },
                        }),
                        (e) => replyError(callId, "FUNCTION_ERROR",
                            String(e)),
                    );
                } else {
                    pushOutbound({
                        rendererFunctionResponse: {
                            callId, value: r ?? null,
                        },
                    });
                }
            } catch (e) {
                replyError(callId, "FUNCTION_ERROR", String(e));
            }
            return diags;
        }
        if (m.agentFunctionResponse) {
            const r = m.agentFunctionResponse;
            const callId = String(r.callId ?? "");
            try {
                agentResultCb?.(callId, r.error === undefined,
                    r.error === undefined ? r.value : r.error);
            } catch {
                // callback del host — no puede romper el stream.
            }
            if (!agentResultCb) {
                diags.push(diagnostic("sdui.a2ui.rpc", "schema", "warn",
                    `agentFunctionResponse sin receptor (${callId})`));
            }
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
            catalogRegistry: opts?.catalogRegistry,
            designAdapter: opts?.designAdapter,
        };
        const root = s.components.root !== undefined
            ? nodeFor("root", ctx, 0) : null;
        // La traducción puede emitir avisos (refs rotas, componentes sin
        // materialización) — quedan consultables, nunca se descartan.
        s.diags = diags;
        if (!root) {
            return null;
        }
        if (s.theme.custom) {
            const rst = { ...(root.style as Record<string, unknown> | undefined) };
            if (s.theme.backgroundColor && rst.backgroundColor === undefined) {
                rst.backgroundColor = s.theme.backgroundColor;
            }
            if (s.theme.padding !== undefined && rst.padding === undefined) {
                rst.padding = s.theme.padding;
            }
            root.style = rst as never;
        }
        const stripInternal = (n: RichNode): void => {
            if (n.style && "_a2uiThemeText" in n.style) {
                const copy = { ...(n.style as Record<string, unknown>) };
                delete copy._a2uiThemeText;
                n.style = copy as never;
            }
            for (const ch of n.children ?? []) stripInternal(ch);
            if (n.then) stripInternal(n.then);
            if (n.else) stripInternal(n.else);
            if (n.default) stripInternal(n.default);
            for (const br of Object.values(n.cases ?? {})) stripInternal(br);
            const rt = (n.list as { renderItem?: unknown } | undefined)?.renderItem;
            if (rt && typeof rt === "object") stripInternal(rt as RichNode);
        };
        stripInternal(root);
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
        const onMountIntents: Intent[] = [];
        for (const a of s.onMount ?? []) {
            const list = actionToDo(a, s.surfaceId, ctx, "createSurface.onMount");
            if (list) onMountIntents.push(...list);
        }
        const onFocusIntents: Intent[] = [];
        for (const a of s.onFocus ?? []) {
            const list = actionToDo(a, s.surfaceId, ctx, "createSurface.onFocus");
            if (list) onFocusIntents.push(...list);
        }
        for (const [k, v] of Object.entries(ctx.locals)) {
            if (!(k in signals)) signals[k] = v;
        }
        s.boundPaths = Object.fromEntries(boundPaths);
        return {
            sdui: 1,
            signals,
            doc: {
                root,
                ...(onMountIntents.length > 0 ? { onMount: onMountIntents } : {}),
                ...(onFocusIntents.length > 0 ? { onFocus: onFocusIntents } : {}),
            },
            profile: "a2ui",
        };
    };

    return {
        apply,
        envelope,
        specVersion: (id) => surfaces[id]?.spec ?? null,
        callAgentFunction: (surfaceId, call, args) => {
            if (!surfaces[surfaceId]) return null;
            const callId = nextCallId();
            pushOutbound({
                callAgentFunction: {
                    surfaceId, callId,
                    functionCall: { call, args },
                },
            });
            return callId;
        },
        onAgentResult: (cb) => {
            agentResultCb = cb;
        },
        takeOutbound: () => outbound.splice(0, outbound.length),
        model: (id) => surfaces[id]?.model ?? null,
        dataSignals: (id) => {
            const s = surfaces[id];
            return s ? flattenModel(s.model) : null;
        },
        takeDataDelta: (id) => {
            const s = surfaces[id];
            if (!s || !s.pendingDelta) return null;
            const out: A2uiDataDelta = {
                changed: s.pendingDelta.changed,
                removed: Array.from(s.pendingDelta.removed),
            };
            s.pendingDelta = null;
            return out;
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
