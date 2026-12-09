// src/sdui/oracle.ts — oráculo de layout para el bucle del agente
// (ADR-0182 P2 / ADR-0239): convierte un `IRDocument` (ya bajado del
// dialecto) a la entrada del `layout_oracle` host-side/WASM — el MISMO
// motor Taffy 0.14 detrás de `native/layout/elur_layout.h` que usan los
// hosts nativos. DOM-free: la conversión corre en el bundle embebido y en
// los carriles de paridad; el binario/WASM lo invoca el CLI o el servidor.
//
// CONTRATO del oráculo:
//   - Rects de CAJAS fieles (estilos → Taffy 1:1); rects marcados `est`
//     usan la medida de texto ESTIMADA de abajo — el host real remide
//     las vistas hoja (requestLeafRemeasure) con fuentes de plataforma,
//     el oráculo no tiene fuentes. Un `est` es guía, no certificación.
//   - Bindings resueltos al valor vigente de la signal (como el mount
//     inicial). Worklets/dragFx/scrollFx no viajan al oráculo (marcador
//     estructural runtime).
//   - `display:none` resuelto viaja tal cual — Taffy le da 0×0, mismo
//     contrato que el host (montado pero oculto, ADR-0182 when).
//
// Estimación de texto (documentada, no font-shaping): ancho ≈
// len × fontSize × 0.52 (avance medio latín), lineH = lineHeight ||
// fontSize × 1.25, wrap por líneas enteras hasta maxLines. Margen
// típico ±20%: las reglas de layout que lo usan avisan con severidad
// warn y el rect sale marcado est:true.

import type { Binding, IRNode, IRNodeType } from "../ir/schema";
import { expandFlex, TEXT_BEARING, TEXT_INHERITED_KEYS } from "../style/textInherit";
import { diagnostic, type Diagnostic } from "./diagnostics";

export type OracleRect = {
    x: number;
    y: number;
    w: number;
    h: number;
    /** Tamaño real del contenido calculado por Taffy (`elur_layout_get_content_size`, `+content`). */
    cw?: number;
    ch?: number;
};

export type OracleNode = {
    /** id del IRNode o `n<N>` autogenerado (DFS estable). */
    id: string;
    type: IRNodeType;
    parent: string | null;
    /** Texto resuelto (si el nodo lo lleva). */
    text?: string;
    /** El rect usa medida de texto estimada — no certificación. */
    est?: boolean;
    /** ADR-0226 — widget nativo sin dimensiones explícitas ni hijos: el
     *  oráculo no conoce su medida de plataforma (omite zero-size/touch
     *  sobre ejes 0 derivados). */
    unmeasured?: boolean;
    interactive: boolean;
    /** props.label/accessible para el carril a11y. */
    label?: string;
    accessible: boolean;
    /** fontSize efectivo tras herencia tipográfica (ADR-0127). */
    fontSize?: number;
    /** fontWeight efectivo tras herencia tipográfica (para umbral WCAG AA de texto grande). */
    fontWeight?: number | string;
    /** Color de texto efectivo (si fue declarado explícitamente en el nodo o ancestro). */
    color?: string;
    /** Color de fondo efectivo (del propio nodo o ancestro opaco más cercano). */
    backgroundColor?: string;
    /** Color de fondo declarado directamente en este nodo (para distinguir botones/tabs). */
    ownBackgroundColor?: string;
    /** Borde declarado en el nodo (para WCAG 1.4.11 non-text contrast y tab active check). */
    borderColor?: string;
    borderBottomWidth?: number;
    borderBottomColor?: string;
    /** Posicionamiento y capa para solapes inteligentes (`position: "absolute"`). */
    position?: string;
    zIndex?: number;
    overflow?: string;
    /** Semántica UI (tablist/tab/dialog) y estado seleccionado para reglas de diseño. */
    role?: string;
    selected?: boolean;
    /** Metadatos de layout para reglas Taffy Grid, ritmo 4pt y SafeArea. */
    gridTemplateColumns?: string;
    gap?: number;
    padding?: number;
    margin?: number;
    safeArea?: string;
    /** Métricas estimadas de texto (cuando `est === true`) para detectar truncamiento/compresión. */
    estW?: number;
    lineH?: number;
    maxLines?: number;
    /** display resuelto ("none" → rect 0×0, montado pero oculto). */
    display?: string;
    /** scroll-view/list: eje en que recorta a sus hijos ("x" si
     *  horizontal, "y" si vertical — el default del host). */
    scroll?: "x" | "y";
};

export type OracleInputOptions = {
    /** Escala tipográfica (ej. `1.35` para Dynamic Type iOS / Font Scaling Android). */
    fontScale?: number;
    /** Evalúa el layout en modo RTL (`layout root W H rtl`). */
    rtl?: boolean;
    /** Solicita `contentSize` real de Taffy (`+content` → `cw ch`). */
    includeContentSize?: boolean;
};

export type OracleInput = {
    /** Líneas `node`/`layout` para yoga_oracle. */
    lines: string[];
    /** Metadatos por nodo en el mismo orden que `lines`. */
    nodes: OracleNode[];
    diags: Diagnostic[];
};

const INTERACTIVE_TYPES = new Set<IRNodeType>([
    "button", "text-input", "switch", "slider",
]);

/** Valor por defecto declarado del estimador — no viene del host
 *  (fontScale/idioma del usuario lo cambian; es guía, ver cabecera). */
const DEFAULT_FONT_SIZE = 16;
const LINE_HEIGHT_RATIO = 1.25;
const MIN_TOUCH = 44;
const MIN_TOUCH_SPACING = 8;
const MIN_LEGIBLE = 12;

const NARROW_GLYPHS = new Set("ilItfj1.,:;|'!".split(""));
const WIDE_GLYPHS = new Set("MWmw@%#&".split(""));

/** Estimador determinista de ancho de texto por categoría de glifo y peso
 *  (reduce el error típico de ±20% a ~±7% sin depender de fuentes nativas). */
export function estimateTextWidth(
    text: string,
    fontSize: number,
    fontWeight?: number | string,
    letterSpacing = 0,
    tabularNums = false,
): number {
    if (!text) return 1;
    const isBold = fontWeight === "bold" || Number(fontWeight) >= 600;
    const weightMul = isBold ? 1.06 : 1.0;
    let total = 0;
    for (const ch of text) {
        const cp = ch.codePointAt(0) ?? 32;
        let factor: number;
        if (ch === " ") {
            factor = 0.28;
        } else if (cp >= 0x2e80) {
            factor = 1.0;
        } else if (tabularNums && ch >= "0" && ch <= "9") {
            factor = 0.58;
        } else if (NARROW_GLYPHS.has(ch)) {
            factor = 0.30;
        } else if (WIDE_GLYPHS.has(ch)) {
            factor = 0.82;
        } else if (ch >= "A" && ch <= "Z") {
            factor = 0.66;
        } else {
            factor = 0.53;
        }
        total += fontSize * factor * weightMul + letterSpacing;
    }
    return Math.max(1, total);
}

function isBinding(v: unknown): v is Binding {
    return !!v && typeof v === "object" &&
        typeof (v as { kind?: unknown }).kind === "string";
}

function resolveBound(
    v: unknown,
    signals: Record<string, { value?: unknown }>,
): unknown {
    if (isBinding(v)) {
        if (v.kind === "signal" || v.kind === "computed") {
            return signals[v.signal]?.value;
        }
        return undefined;
    }
    return v;
}

/** Resuelve el campo `text` del IRNode — el formato wire de
 *  `TextBinding`/`Binding` (schema.ts): string, `{binding:{kind:"signal"|
 *  "computed"|"template"}, initial}`. Duplicar `resolveText` del
 *  reconciler aquí arrastraría el reconciler entero al bundle SDUI. */
function resolveNodeText(
    text: unknown,
    signals: Record<string, { value?: unknown }>,
): string | undefined {
    if (typeof text === "string") return text;
    if (!text || typeof text !== "object") return undefined;
    const b = (text as { binding?: Binding }).binding;
    if (!b) {
        const init = (text as { initial?: unknown }).initial;
        return typeof init === "string" ? init : undefined;
    }
    if (b.kind === "signal" || b.kind === "computed") {
        const v = signals[b.signal]?.value;
        return v == null ? "" : String(v);
    }
    if (b.kind === "template") {
        let out = "";
        const parts = b.parts ?? [];
        const exprs = b.expressions ?? [];
        for (let i = 0; i < parts.length; i++) {
            out += parts[i];
            if (i < exprs.length) {
                const v = signals[exprs[i].signal]?.value;
                out += v == null ? "" : String(v);
            }
        }
        return out;
    }
    return undefined;
}

const ORACLE_STRUCTURED_KEYS = new Set([
    "gridTemplateColumns", "gridTemplateRows",
    "gridAutoColumns", "gridAutoRows", "gridAutoFlow",
    "gridColumn", "gridRow",
    "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd",
]);

function hasTopLevelComma(s: string): boolean {
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === "(") depth++;
        else if (ch === ")" && depth > 0) depth--;
        else if (ch === "," && depth === 0) return true;
    }
    return false;
}

/** Prop serializable para la línea `k=v` del oráculo: escalares resueltos sin
 *  caracteres que rompan el protocolo (`=` o saltos de línea; las claves CSS
 *  Grid permiten espacios y comas balanceadas dentro de paréntesis como
 *  `repeat(3, 1fr)` o `minmax(120px, 1fr)`). */
function oracleProp(k: string, v: unknown): string | null {
    if (typeof v !== "number" && typeof v !== "string") return null;
    if (typeof v === "string") {
        if (/[=\r\n]/.test(v)) return null;
        if (ORACLE_STRUCTURED_KEYS.has(k)) {
            if (hasTopLevelComma(v)) return null;
            return `${k}=${v.trim()}`;
        }
        if (/[,=\s]/.test(v)) return null;
    }
    return `${k}=${String(v)}`;
}

/** Convierte el árbol IR a entrada del yoga_oracle. `signals` resuelve
 *  bindings al valor vigente (mount inicial). Nodos tipo `list` con
 *  `renderItem` template se recorren una vez (la ventana real la posee
 *  el host — el oráculo ve la fila 0 como muestra). */
export function irToOracleInput(
    root: IRNode,
    signals: Record<string, { value?: unknown }>,
    viewport: { w: number; h: number },
    opts?: OracleInputOptions,
): OracleInput {
    const fontScale = opts?.fontScale && opts.fontScale > 0 ? opts.fontScale : 1;
    const lines: string[] = [];
    const nodes: OracleNode[] = [];
    const diags: Diagnostic[] = [];
    let auto = 0;

    const walk = (
        node: IRNode,
        parent: string | null,
        inherited: Record<string, unknown>,
        inheritedBg?: string,
    ): void => {
        if (!node || typeof node !== "object") return;
        const id = node.id ?? `n${auto++}`;

        // Herencia tipográfica vigente (ADR-0127) — mismo recorrido que
        // el bake del downleveler: las claves heredables viajan al hijo.
        const style = (node.style ?? {}) as Record<string, unknown>;
        const eff: Record<string, unknown> = { ...inherited };
        for (const k of TEXT_INHERITED_KEYS) {
            if (style[k] !== undefined) eff[k] = resolveBound(style[k], signals);
        }
        const rawBg = resolveBound(style.backgroundColor, signals);
        const effBg = mergeBackgroundColor(
            typeof rawBg === "string" ? rawBg : undefined,
            inheritedBg,
        );

        const display = resolveBound(style.display, signals);
        const text = TEXT_BEARING.has(node.type)
            ? resolveNodeText(node.text, signals)
            : undefined;

        const props: string[] = [];
        for (const [k, raw] of Object.entries(style)) {
            const v = resolveBound(raw, signals);
            if ((k === "gridTemplateColumns" || k === "gridTemplateRows") &&
                typeof v === "string" && /\b(?:subgrid|masonry)\b/i.test(v)) {
                diags.push(diagnostic(
                    "sdui.oracle.unsupported_grid_feature", "capability", "error",
                    `style.${k}="${v}" usa CSS Grid Level 2 (subgrid/masonry), no soportado por Taffy 0.14 — declara pistas explícitas de CSS Grid Level 1`,
                    { nodeId: id, hint: "usa pistas explícitas (px, fr, %, repeat, minmax, auto-fit)" }));
                continue;
            }
            const p = v === undefined ? null : oracleProp(k, v);
            if (p) props.push(p);
            else if (isBinding(raw)) {
                diags.push(diagnostic(
                    "sdui.oracle.binding", "layout", "info",
                    `style.${k} ligado a signal ausente o no escalar — se omite`,
                    { nodeId: id }));
            }
        }
        // El tipo `row` materializa flexDirection:row en los aplicadores
        // (create-node); un style explícito gana — igual que el reconciler.
        if (node.type === "row" && style.flexDirection === undefined) {
            props.push("flexDirection=row");
        }

        const rawFontSize = Number(eff.fontSize) > 0
            ? Number(eff.fontSize) : DEFAULT_FONT_SIZE;
        const fontSize = rawFontSize * fontScale;
        const maxLines = Number(
            (node.props as { maxLines?: unknown; numberOfLines?: unknown } | undefined)
                ?.maxLines ??
            (node.props as { numberOfLines?: unknown } | undefined)
                ?.numberOfLines) || 0;

        // Medida intrínseca estimada para todo text con contenido:
        // Taffy la consulta en las dimensiones sin constraint explícita
        // (AT_MOST envuelve, EXACTLY gana) — igual que la remedia de
        // vistas hoja del host. width:40 + texto largo → N líneas.
        let est: boolean | undefined;
        let estW: number | undefined;
        let lineH: number | undefined;
        let unmeasured: boolean | undefined;
        const hasChildren = (node.children?.length ?? 0) > 0;
        const effWeight = (typeof eff.fontWeight === "number" || typeof eff.fontWeight === "string")
            ? eff.fontWeight : undefined;
        const tabularNums = resolveBound(style.fontVariant, signals) === "tabular-nums" ||
            resolveBound(style.tabularNums, signals) === true;
        if ((node.type === "text" || (node.type === "button" && !hasChildren)) &&
            text !== undefined) {
            const ls = Number(eff.letterSpacing) || 0;
            estW = estimateTextWidth(text, fontSize, effWeight, ls, tabularNums);
            const effLh = Number(eff.lineHeight);
            // ADR-0140: `lineHeight` <= 4 es multiplicador unitless CSS (`lh × fontSize`);
            // valores > 4 (legacy px) se escalan por `fontScale`.
            lineH = effLh > 0
                ? (effLh <= 4 ? effLh * fontSize : effLh * fontScale)
                : fontSize * LINE_HEIGHT_RATIO;
            props.unshift(
                `measure=${r2(estW)}x${r2(lineH)}x${r2(lineH)}x${maxLines}`);
            est = true;
        } else if (
            ((node.type === "button" && !hasChildren) ||
                node.type === "text-input" ||
                node.type === "switch" || node.type === "slider" ||
                node.type === "image" || node.type === "platform-view") &&
            style.width === undefined && style.height === undefined &&
            style.minWidth === undefined && style.minHeight === undefined &&
            style.flex === undefined && style.flexGrow === undefined) {
            unmeasured = true;
            diags.push(diagnostic(
                "sdui.oracle.unmeasured", "layout", "info",
                `${node.type} sin width/height — su tamaño de plataforma ` +
                `no lo conoce el oráculo`, { nodeId: id }));
        }

        const interactive = INTERACTIVE_TYPES.has(node.type) ||
            (!!node.events && Object.keys(node.events).length > 0);
        const label = typeof (node.props as { label?: unknown })?.label === "string"
            ? (node.props as { label: string }).label : undefined;
        const accessible =
            (node.props as { accessible?: unknown })?.accessible !== false;
        const role = typeof (node.props as { role?: unknown })?.role === "string"
            ? (node.props as { role: string }).role : undefined;
        const rawSel = resolveBound((node.props as { selected?: unknown })?.selected, signals);
        const selected = typeof rawSel === "boolean" ? rawSel : undefined;
        const scroll = node.type === "scroll-view" || node.type === "list"
            ? (resolveBound(
                (node.props as { horizontal?: unknown } | undefined)?.horizontal,
                signals) === true ? "x" as const : "y" as const)
            : undefined;

        const effColor = typeof eff.color === "string" ? eff.color : undefined;
        const rawPos = resolveBound(style.position, signals);
        const rawZ = resolveBound(style.zIndex, signals);
        const rawOverflow = resolveBound(style.overflow, signals);
        const rawBorderColor = resolveBound(style.borderColor, signals);
        const rawBorderBottomW = resolveBound(style.borderBottomWidth, signals);
        const rawBorderBottomC = resolveBound(style.borderBottomColor, signals);
        const rawGridCols = resolveBound(style.gridTemplateColumns, signals);
        const rawGap = resolveBound(style.gap, signals);
        const rawPadding = resolveBound(style.padding, signals);
        const rawMargin = resolveBound(style.margin, signals);
        const rawSafeArea = resolveBound(style.safeArea, signals);

        lines.push(
            `node ${id} ${parent ?? "-"} ${props.join(",")}`.trimEnd());
        nodes.push({
            id, type: node.type, parent,
            text, est, unmeasured, interactive, label, accessible,
            fontSize: TEXT_BEARING.has(node.type) ? fontSize : undefined,
            fontWeight: TEXT_BEARING.has(node.type) ? effWeight : undefined,
            color: TEXT_BEARING.has(node.type) ? effColor : undefined,
            backgroundColor: effBg,
            ownBackgroundColor: typeof rawBg === "string" ? rawBg : undefined,
            borderColor: typeof rawBorderColor === "string" ? rawBorderColor : undefined,
            borderBottomWidth: typeof rawBorderBottomW === "number" ? rawBorderBottomW : undefined,
            borderBottomColor: typeof rawBorderBottomC === "string" ? rawBorderBottomC : undefined,
            position: typeof rawPos === "string" ? rawPos : undefined,
            zIndex: typeof rawZ === "number" ? rawZ : undefined,
            overflow: typeof rawOverflow === "string" ? rawOverflow : undefined,
            role,
            selected,
            gridTemplateColumns: typeof rawGridCols === "string" ? rawGridCols : undefined,
            gap: typeof rawGap === "number" ? rawGap : undefined,
            padding: typeof rawPadding === "number" ? rawPadding : undefined,
            margin: typeof rawMargin === "number" ? rawMargin : undefined,
            safeArea: typeof rawSafeArea === "string" ? rawSafeArea : undefined,
            estW,
            lineH,
            maxLines: maxLines > 0 ? maxLines : undefined,
            display: typeof display === "string" ? display : undefined,
            scroll,
        });

        // Strict flex smells — la misma regla que el reconciler emite por
        // console.warn en runtime (reconciler.warnLayoutSmells): sin ella
        // el autor la descubría solo en el stderr del host nativo.
        {
            const parentStyle = expandFlex({ ...style });
            const isRow = parentStyle.flexDirection
                ? parentStyle.flexDirection === "row"
                : node.type === "row";
            if (isRow) {
                for (const c of node.children ?? []) {
                    if (!c || typeof c !== "object") continue;
                    const cs = c.style
                        ? expandFlex({ ...(c.style as Record<string, unknown>) })
                        : undefined;
                    if (parentStyle.flexWrap === "wrap" && cs &&
                        "flexBasis" in cs && !("flexShrink" in cs)) {
                        diags.push(diagnostic(
                            "sdui.oracle.flexstrict", "layout", "warn",
                            `hijo de row+wrap con flexBasis=${cs.flexBasis} ` +
                            "sin flexShrink — con L1 no encoge; en Android desborda " +
                            "(declare flexShrink o use `flex`)",
                            { nodeId: c.id ?? id }));
                    }
                    const ct = typeof c.text === "string" ? c.text : "";
                    if (c.type === "text" && ct.length > 32 &&
                        (!cs || !("flexShrink" in cs))) {
                        diags.push(diagnostic(
                            "sdui.oracle.flexstrict", "layout", "warn",
                            `texto largo (${ct.length} chars) dentro de row ` +
                            "sin flexShrink — con L1 desborda en vez de encoger",
                            { nodeId: c.id ?? id }));
                    }
                }
            }
        }

        for (const c of node.children ?? []) walk(c, id, eff, effBg);
        if (node.list && typeof node.list.renderItem === "object") {
            // Fila template — muestra del item 0 (la ventana real es del host).
            walk(node.list.renderItem as IRNode, id, eff, effBg);
        }
    };

    walk(root, null, {}, undefined);
    const rootId = nodes[0]?.id ?? "root";
    const flags = [
        opts?.rtl ? "rtl" : null,
        opts?.includeContentSize ? "+content" : null,
    ].filter(Boolean).join(" ");
    lines.push(`layout ${rootId} ${viewport.w} ${viewport.h}${flags ? " " + flags : ""}`);
    return { lines, nodes, diags };
}

/** Parsea la salida `id x y w h [cw ch]` del binario a rects por id (100% retrocompatible). */
export function parseOracleRects(out: string): Record<string, OracleRect> {
    const rects: Record<string, OracleRect> = {};
    for (const line of out.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        const p = t.split(/\s+/);
        if (p.length < 5) continue;
        const rect: OracleRect = { x: +p[1], y: +p[2], w: +p[3], h: +p[4] };
        if (p.length >= 7) {
            rect.cw = +p[5];
            rect.ch = +p[6];
        }
        rects[p[0]] = rect;
    }
    return rects;
}

function r2(n: number): number {
    return Math.round(n * 100) / 100;
}

function visible(n: OracleNode, r: OracleRect | undefined): r is OracleRect {
    return !!r && n.display !== "none" && (r.w > 0.5 || r.h > 0.5);
}

/** Reglas de layout sobre rects ya calculados — desborde por viewport,
 *  solapes entre hermanos visibles, tamaño cero con contenido. */
export function layoutRules(
    nodes: OracleNode[],
    rects: Record<string, OracleRect>,
    viewport: { w: number; h: number },
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const byId = new Map<string, OracleNode>();
    for (const n of nodes) byId.set(n.id, n);
    const clipped = (n: OracleNode): Set<"x" | "y"> => {
        const s = new Set<"x" | "y">();
        for (let p = n.parent; p;) {
            const a = byId.get(p);
            if (!a) break;
            if (a.scroll) s.add(a.scroll);
            p = a.parent;
        }
        return s;
    };
    for (const n of nodes) {
        const r = rects[n.id];
        if (!visible(n, r)) continue;
        // El borde lejano en el eje de scroll de un ancestro no es
        // desborde: el contenedor lo recorta y es alcanzable con scroll.
        // Los bordes negativos sí lo son — el contenido antes del
        // origen es inalcanzable.
        const clip = clipped(n);
        if (r.x < -0.5 || r.y < -0.5 ||
            (!clip.has("x") && r.x + r.w > viewport.w + 0.5) ||
            (!clip.has("y") && r.y + r.h > viewport.h + 0.5)) {
            diags.push(diagnostic(
                "sdui.layout.overflow", "layout", "error",
                `nodo desborda el viewport (${r2(r.x)},${r2(r.y)} ` +
                `${r2(r.w)}×${r2(r.h)} vs ${viewport.w}×${viewport.h})`,
                {
                    nodeId: n.id,
                    hint: "restrinja width/height o aloje bajo scroll-view"
                }));
        }
        if (!n.unmeasured && (n.text || n.interactive) && (r.w < 1 || r.h < 1)) {
            diags.push(diagnostic(
                "sdui.layout.zero-size", "layout", "warn",
                "nodo visible con área <1pt y contenido/interacción",
                { nodeId: n.id }));
        }
        // Detección de texto truncado (maxLines) o caja insuficiente para las líneas envueltas.
        if (n.est && n.text && n.text.length > 0 && n.estW && n.lineH && r.w > 0.5 && r.h > 0.5) {
            const neededLines = n.estW <= r.w + 0.5
                ? 1
                : Math.max(1, Math.ceil((n.estW - 0.5) / Math.max(1, r.w)));
            if (n.maxLines && neededLines > n.maxLines) {
                diags.push(diagnostic(
                    "sdui.layout.text-truncated", "layout", "warn",
                    `texto truncado por maxLines=${n.maxLines} (necesita ~${neededLines} líneas en ${r2(r.w)}pt)`,
                    { nodeId: n.id, hint: "amplíe width, reduzca el copy o aumente maxLines" }));
            } else {
                const effLines = n.maxLines ? Math.min(neededLines, n.maxLines) : neededLines;
                const neededH = effLines * n.lineH;
                if (r.h + 1 < neededH * 0.85) {
                    diags.push(diagnostic(
                        "sdui.layout.text-cramped", "layout", "warn",
                        `caja ${r2(r.w)}×${r2(r.h)}pt insuficiente para el texto (~${effLines} líneas, requiere ~${r2(neededH)}pt)`,
                        { nodeId: n.id, hint: "elimine height fijo o aumente height/width del nodo" }));
                }
            }
        }
        if (n.overflow === "hidden" && !n.scroll &&
            ((r.cw !== undefined && r.cw > r.w + 1) ||
                (r.ch !== undefined && r.ch > r.h + 1))) {
            diags.push(diagnostic(
                "sdui.layout.clipped-by-parent", "layout", "warn",
                `contenido real (${r2(r.cw ?? r.w)}×${r2(r.ch ?? r.h)}pt) excede contenedor overflow:hidden (${r2(r.w)}×${r2(r.h)}pt)`,
                { nodeId: n.id, hint: "use minWidth: 0, flexShrink: 1, scroll-view o display: grid con minmax(0, 1fr)" }));
        }
        if (n.parent) {
            const pNode = byId.get(n.parent);
            const pr = rects[n.parent];
            if (pNode && pr && visible(pNode, pr) && !pNode.scroll &&
                n.position !== "absolute" && pNode.overflow === "hidden" &&
                (r.x < -1 || r.y < -1 || r.x + r.w > pr.w + 1 || r.y + r.h > pr.h + 1)) {
                diags.push(diagnostic(
                    "sdui.layout.clipped-by-parent", "layout", "warn",
                    `hijo ${n.id} excede los límites de su padre ${pNode.id} (${r2(r.w)}×${r2(r.h)} vs ${r2(pr.w)}×${r2(pr.h)})`,
                    { nodeId: n.id, hint: "ajuste minWidth: 0, maxLines o envuelva en scroll-view" }));
            }
        }
        if (n.gridTemplateColumns) {
            const tracks = n.gridTemplateColumns.trim().split(/\s+/);
            if (tracks.length > 1 && tracks.every((t) => /^\d+(?:\.\d+)?px$/i.test(t))) {
                const sumPx = tracks.reduce((acc, t) => acc + parseFloat(t), 0);
                const gaps = (tracks.length - 1) * (n.gap ?? 0);
                const limit = Math.min(viewport.w, r.w > 0.5 ? r.w : viewport.w);
                if (sumPx + gaps > limit + 1) {
                    diags.push(diagnostic(
                        "sdui.layout.grid-track-overflow", "layout", "warn",
                        `pistas Grid fijas (${r2(sumPx + gaps)}pt) superan ancho disponible (${r2(limit)}pt)`,
                        { nodeId: n.id, hint: "reemplace pistas fijas en px por fr o repeat(auto-fit, minmax(156px, 1fr))" }));
                }
            }
        }
    }
    // Solapes entre hermanos visibles — consciente de position:"absolute" (badges/scrims).
    const siblings = new Map<string, OracleNode[]>();
    for (const n of nodes) {
        if (!n.parent || !visible(n, rects[n.id])) continue;
        let arr = siblings.get(n.parent);
        if (!arr) siblings.set(n.parent, (arr = []));
        arr.push(n);
    }
    for (const sibs of siblings.values()) {
        for (let i = 0; i < sibs.length; i++) {
            for (let j = i + 1; j < sibs.length; j++) {
                const na = sibs[i]!, nb = sibs[j]!;
                const a = rects[na.id]!, b = rects[nb.id]!;
                const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                if (ix > 0.5 && iy > 0.5) {
                    const aAbs = na.position === "absolute";
                    const bAbs = nb.position === "absolute";
                    if (!aAbs && !bAbs) {
                        diags.push(diagnostic(
                            "sdui.layout.overlap", "layout", "warn",
                            `hermanos solapados: ${na.id} ∩ ${nb.id}`,
                            { nodeId: nb.id }));
                    } else if (aAbs !== bAbs) {
                        const absNode = aAbs ? na : nb;
                        const flowNode = aAbs ? nb : na;
                        const flowRect = aAbs ? b : a;
                        const flowArea = Math.max(1, flowRect.w * flowRect.h);
                        const coveredRatio = (ix * iy) / flowArea;
                        if (flowNode.interactive && absNode.role !== "dialog" && coveredRatio > 0.25) {
                            diags.push(diagnostic(
                                "sdui.layout.occluded-interactive", "layout", "warn",
                                `overlay absoluto ${absNode.id} cubre ${Math.round(coveredRatio * 100)}% del control interactivo ${flowNode.id}`,
                                { nodeId: absNode.id, hint: "reubique el overlay o añada margen para no tapar controles" }));
                        }
                    }
                }
            }
        }
    }
    return diags;
}

/** Valida intrusiones de nodos interactivos o de texto en zonas de SafeArea (notch / home bar). */
export function safeAreaRules(
    nodes: OracleNode[],
    rects: Record<string, OracleRect>,
    viewport: { w: number; h: number },
    insets: { top: number; bottom: number } = { top: 59, bottom: 34 },
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const byId = new Map<string, OracleNode>();
    for (const n of nodes) byId.set(n.id, n);
    const hasSafeAncestor = (n: OracleNode): boolean => {
        for (let cur: OracleNode | undefined = n; cur; cur = cur.parent ? byId.get(cur.parent) : undefined) {
            if (cur.safeArea && cur.safeArea !== "none") return true;
        }
        return false;
    };
    const absPos = (n: OracleNode): { x: number; y: number } => {
        let x = 0;
        let y = 0;
        for (let cur: OracleNode | undefined = n; cur; cur = cur.parent ? byId.get(cur.parent) : undefined) {
            const cr = rects[cur.id];
            if (cr) {
                x += cr.x;
                y += cr.y;
            }
        }
        return { x, y };
    };
    for (const n of nodes) {
        const r = rects[n.id];
        if (!visible(n, r)) continue;
        if (!(n.interactive || n.text) || hasSafeAncestor(n)) continue;
        const abs = absPos(n);
        if (insets.top > 0 && abs.y < insets.top - 0.5 && abs.y + r.h > 0.5) {
            diags.push(diagnostic(
                "sdui.layout.safe-area-intrusion", "layout", "warn",
                `nodo ${n.id} invade safe-area superior (y=${r2(abs.y)} < ${insets.top}pt)`,
                { nodeId: n.id, hint: "añada safeArea:'top' o paddingTop equivalente a windowInsets.top" }));
        }
        if (insets.bottom > 0 && abs.y + r.h > viewport.h - insets.bottom + 0.5 && abs.y < viewport.h) {
            diags.push(diagnostic(
                "sdui.layout.safe-area-intrusion", "layout", "warn",
                `nodo ${n.id} invade safe-area inferior (bottom=${r2(abs.y + r.h)} > ${viewport.h - insets.bottom}pt)`,
                { nodeId: n.id, hint: "añada safeArea:'bottom' o paddingBottom equivalente a windowInsets.bottom" }));
        }
    }
    return diags;
}

function hasTextDescendant(id: string, nodes: OracleNode[]): boolean {
    const byParent = new Map<string, OracleNode[]>();
    for (const n of nodes) {
        if (!n.parent) continue;
        let a = byParent.get(n.parent);
        if (!a) byParent.set(n.parent, (a = []));
        a.push(n);
    }
    const stack = [...(byParent.get(id) ?? [])];
    while (stack.length) {
        const n = stack.pop()!;
        if (n.text) return true;
        stack.push(...(byParent.get(n.id) ?? []));
    }
    return false;
}

/** Reglas de accesibilidad — objetivo táctil mínimo (44pt, norma de
 *  plataforma), etiqueta en interactivos accesibles, legibilidad. */
export function a11yRules(
    nodes: OracleNode[],
    rects: Record<string, OracleRect>,
    opts?: { viewportWidth?: number },
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    for (const n of nodes) {
        const r = rects[n.id];
        if (!visible(n, r)) continue;
        const badTouchW = !(n.unmeasured && r.w < 1) && r.w < MIN_TOUCH;
        const badTouchH = !(n.unmeasured && r.h < 1) && r.h < MIN_TOUCH;
        if (n.interactive && (badTouchW || badTouchH)) {
            diags.push(diagnostic(
                "sdui.a11y.touch-target", "a11y", "warn",
                `objetivo táctil ${r2(r.w)}×${r2(r.h)} < ${MIN_TOUCH}pt`,
                {
                    nodeId: n.id,
                    hint: "suba minWidth/minHeight a ≥44 o envuelva con padding"
                }));
        }
        if (n.interactive && n.accessible && !n.label && !n.text &&
            !hasTextDescendant(n.id, nodes)) {
            diags.push(diagnostic(
                "sdui.a11y.label", "a11y", "warn",
                "interactivo accesible sin label ni texto descendiente",
                {
                    nodeId: n.id,
                    hint: "añada props.label o un hijo text"
                }));
        }
        if (n.fontSize !== undefined && n.fontSize < MIN_LEGIBLE && n.text) {
            diags.push(diagnostic(
                "sdui.a11y.legibility", "a11y", "warn",
                `fontSize ${n.fontSize} < ${MIN_LEGIBLE}`,
                { nodeId: n.id }));
        }
        if (n.text && n.color && n.backgroundColor) {
            const ratio = contrastRatio(n.color, n.backgroundColor);
            if (ratio !== null) {
                const fs = n.fontSize ?? DEFAULT_FONT_SIZE;
                const bold = n.fontWeight === "bold" || Number(n.fontWeight) >= 700;
                const isLarge = fs >= 18 || (bold && fs >= 14);
                const threshold = isLarge ? 3.0 : 4.5;
                if (ratio < threshold) {
                    diags.push(diagnostic(
                        "sdui.a11y.contrast", "a11y", "warn",
                        `contraste WCAG AA insuficiente: ${r2(ratio)}:1 < ${threshold}:1 (${n.color} sobre ${n.backgroundColor})`,
                        {
                            nodeId: n.id,
                            hint: `aumente contraste entre color y backgroundColor a ≥${threshold}:1`,
                        }));
                }
            }
        }
        if (n.type === "text-input" && n.borderColor && n.backgroundColor) {
            const ratio = contrastRatio(n.borderColor, n.backgroundColor);
            if (ratio !== null && ratio < 3.0) {
                diags.push(diagnostic(
                    "sdui.a11y.interactive-contrast", "a11y", "warn",
                    `contraste de borde de input insuficiente (WCAG 1.4.11): ${r2(ratio)}:1 < 3:1`,
                    { nodeId: n.id, hint: "use border.strong o border.focus con contraste ≥3:1" }));
            }
        }
    }
    if (opts?.viewportWidth !== undefined && opts.viewportWidth <= 600) {
        const byParent = new Map<string, OracleNode[]>();
        for (const n of nodes) {
            if (!n.parent || !n.interactive || n.role === "tab" || !visible(n, rects[n.id])) continue;
            let arr = byParent.get(n.parent);
            if (!arr) byParent.set(n.parent, (arr = []));
            arr.push(n);
        }
        for (const group of byParent.values()) {
            for (let i = 0; i < group.length; i++) {
                for (let j = i + 1; j < group.length; j++) {
                    const a = rects[group[i]!.id]!, b = rects[group[j]!.id]!;
                    const dx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
                    const dy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
                    const dist = Math.hypot(dx, dy);
                    if (dist > 0.5 && dist < MIN_TOUCH_SPACING - 0.5) {
                        diags.push(diagnostic(
                            "sdui.a11y.touch-spacing", "a11y", "warn",
                            `separación táctil insuficiente (${r2(dist)}pt < ${MIN_TOUCH_SPACING}pt) entre ${group[i]!.id} y ${group[j]!.id}`,
                            { nodeId: group[j]!.id, hint: "aumente gap del contenedor a ≥8pt en móvil" }));
                    }
                }
            }
        }
    }
    return diags;
}

/** Reglas de calidad visual y coherencia de Design System (`sdui.design.*`). */
export function designRules(
    nodes: OracleNode[],
    rects: Record<string, OracleRect>,
    viewport: { w: number; h: number },
): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const byParent = new Map<string, OracleNode[]>();
    for (const n of nodes) {
        if (!n.parent) continue;
        let arr = byParent.get(n.parent);
        if (!arr) byParent.set(n.parent, (arr = []));
        arr.push(n);
    }

    for (const n of nodes) {
        const r = rects[n.id];
        if (!visible(n, r)) continue;

        if (n.role === "tablist") {
            const tabs = (byParent.get(n.id) ?? []).filter((c) => c.role === "tab");
            const active = tabs.find((t) => t.selected === true);
            const inactive = tabs.find((t) => t.selected === false);
            if (active && inactive) {
                const activeChild = (byParent.get(active.id) ?? []).find((c) => c.type === "text");
                const inactiveChild = (byParent.get(inactive.id) ?? []).find((c) => c.type === "text");
                const sameBg = (active.ownBackgroundColor ?? "") === (inactive.ownBackgroundColor ?? "");
                const sameBorder = (active.borderBottomWidth ?? 0) === (inactive.borderBottomWidth ?? 0) &&
                    (active.borderBottomColor ?? "") === (inactive.borderBottomColor ?? "");
                const sameText = (activeChild?.color ?? "") === (inactiveChild?.color ?? "") &&
                    String(activeChild?.fontWeight ?? "") === String(inactiveChild?.fontWeight ?? "");
                if (sameBg && sameBorder && sameText) {
                    diags.push(diagnostic(
                        "sdui.design.tab-active-distinction", "layout", "warn",
                        `tablist ${n.id} no distingue visualmente la pestaña activa (${active.id}) de las inactivas`,
                        { nodeId: n.id, hint: "use pill elevada o borde inferior accent.solid en el tab activo" }));
                }
            }
        }

        const spacingVals: Array<[string, number | undefined]> = [
            ["padding", n.padding],
            ["gap", n.gap],
            ["margin", n.margin],
        ];
        for (const [k, v] of spacingVals) {
            if (v !== undefined && v > 2 && Number.isInteger(v) && v % 4 !== 0) {
                diags.push(diagnostic(
                    "sdui.design.spacing-rhythm", "layout", "info",
                    `${k}=${v} fuera de la grilla espacial 4pt`,
                    { nodeId: n.id, hint: "use múltiplos de 4 (4, 8, 12, 16, 20, 24)" }));
            }
        }

        if (n.type === "text" && n.text) {
            const bulletLines = n.text.split("\n").filter((l) => /^\s*[•*-]\s+/.test(l));
            if (bulletLines.length >= 4) {
                diags.push(diagnostic(
                    "sdui.design.flat-bullet-wall", "layout", "info",
                    `bloque de texto con ${bulletLines.length} viñetas planas concatenadas`,
                    { nodeId: n.id, hint: "use List + ElurListItem estructurado en lugar de texto plano con viñetas" }));
            }
            if (viewport.w >= 1024 && (n.fontSize ?? DEFAULT_FONT_SIZE) <= 17 &&
                n.text.length > 80 && r.w > 760) {
                diags.push(diagnostic(
                    "sdui.design.desktop-line-length", "layout", "info",
                    `párrafo demasiado ancho en desktop (${r2(r.w)}pt > 760pt)`,
                    { nodeId: n.id, hint: "acote el contenedor con maxWidth: 720–960 o use display:'grid'" }));
            }
        }
    }

    for (const [pid, children] of byParent.entries()) {
        const solidPrimaryBtns = children.filter((c) => {
            if (c.type !== "button" || c.role === "tab" || !visible(c, rects[c.id])) return false;
            const bg = c.ownBackgroundColor?.trim().toLowerCase();
            if (!bg || bg === "transparent" || bg === "#ffffff" || bg === "white" || bg.startsWith("rgba(")) {
                return false;
            }
            return true;
        });
        if (solidPrimaryBtns.length > 2) {
            diags.push(diagnostic(
                "sdui.design.primary-competition", "layout", "info",
                `${solidPrimaryBtns.length} botones primarios sólidos compitiendo en el mismo contenedor (${pid})`,
                { nodeId: pid, hint: "conserve 1 CTA primary y degrade acciones secundarias a tonal, outline o ghost" }));
        }
    }

    return diags;
}

/** Puntaje transparente de calidad visual/geométrica (0..100). */
export function computeDesignScore(diagnostics: readonly Diagnostic[]): number {
    let score = 100;
    for (const d of diagnostics) {
        if (d.severity === "error") score -= 15;
        else if (d.severity === "warn") score -= 6;
        else if (d.rule.startsWith("sdui.design.")) score -= 2;
    }
    return Math.max(0, Math.min(100, score));
}

export type ExtendedOracleChecks = {
    safeArea: { ok: boolean; warnings: number; diagnostics: Diagnostic[] };
    fontScale135: { ok: boolean; warnings: number; diagnostics: Diagnostic[] };
    rtlParity: { ok: boolean; warnings: number; diagnostics: Diagnostic[] };
    design: { score: number; infos: number; warnings: number; diagnostics: Diagnostic[] };
};

/** Ejecuta las pasadas extendidas del Oráculo Taffy (SafeArea, fontScale 1.35x, RTL y Design Rules). */
export function runExtendedOracleChecks(
    root: IRNode,
    signals: Record<string, { value?: unknown }>,
    evalRects: (program: string) => Record<string, OracleRect>,
    viewport: { w: number; h: number } = { w: 390, h: 844 },
    opts?: { insets?: { top: number; bottom: number }; fontScale?: number },
): ExtendedOracleChecks {
    const baseInput = irToOracleInput(root, signals, viewport, { includeContentSize: true });
    const baseRects = evalRects(baseInput.lines.join("\n"));

    const safeDiags = viewport.w <= 600
        ? safeAreaRules(baseInput.nodes, baseRects, viewport, opts?.insets ?? { top: 59, bottom: 34 })
        : [];

    const scale = opts?.fontScale ?? 1.35;
    const scaledInput = irToOracleInput(root, signals, viewport, { fontScale: scale, includeContentSize: true });
    const scaledRects = evalRects(scaledInput.lines.join("\n"));
    const scaledRaw = layoutRules(scaledInput.nodes, scaledRects, viewport);
    const baseErrIds = new Set(
        layoutRules(baseInput.nodes, baseRects, viewport)
            .filter((d) => d.rule === "sdui.layout.overflow" || d.rule === "sdui.layout.text-cramped" || d.rule === "sdui.layout.clipped-by-parent")
            .map((d) => `${d.rule}:${d.nodeId ?? ""}`),
    );
    const fontScaleDiags: Diagnostic[] = scaledRaw
        .filter((d) =>
            (d.rule === "sdui.layout.overflow" || d.rule === "sdui.layout.text-cramped" || d.rule === "sdui.layout.clipped-by-parent") &&
            !baseErrIds.has(`${d.rule}:${d.nodeId ?? ""}`),
        )
        .map((d) => diagnostic(
            "sdui.a11y.font-scale-break", "a11y", "warn",
            `con fontScale=${scale}x: ${d.message}`,
            { nodeId: d.nodeId, hint: "evite height fijo en botones/cards con texto; use minHeight y paddingBlock" },
        ));

    const rtlInput = irToOracleInput(root, signals, viewport, { rtl: true, includeContentSize: true });
    const rtlRects = evalRects(rtlInput.lines.join("\n"));
    const rtlRaw = layoutRules(rtlInput.nodes, rtlRects, viewport);
    const rtlDiags: Diagnostic[] = rtlRaw
        .filter((d) => (d.rule === "sdui.layout.overflow" || d.rule === "sdui.layout.overlap") &&
            !baseErrIds.has(`${d.rule}:${d.nodeId ?? ""}`))
        .map((d) => diagnostic(
            "sdui.layout.rtl-overflow", "layout", "warn",
            `en modo RTL: ${d.message}`,
            { nodeId: d.nodeId, hint: "sustituya paddingLeft/Right o marginLeft/Right físicos por propiedades lógicas (InlineStart/End)" },
        ));

    const designDiags = designRules(baseInput.nodes, baseRects, viewport);
    const designWarns = designDiags.filter((d) => d.severity === "warn").length;
    const designInfos = designDiags.filter((d) => d.severity === "info").length;

    return {
        safeArea: {
            ok: safeDiags.length === 0,
            warnings: safeDiags.length,
            diagnostics: safeDiags,
        },
        fontScale135: {
            ok: fontScaleDiags.length === 0,
            warnings: fontScaleDiags.length,
            diagnostics: fontScaleDiags,
        },
        rtlParity: {
            ok: rtlDiags.length === 0,
            warnings: rtlDiags.length,
            diagnostics: rtlDiags,
        },
        design: {
            score: computeDesignScore([...safeDiags, ...fontScaleDiags, ...rtlDiags, ...designDiags]),
            infos: designInfos,
            warnings: designWarns,
            diagnostics: designDiags,
        },
    };
}

type Rgba = { r: number; g: number; b: number; a: number };

const NAMED_COLORS: Record<string, Rgba> = {
    black: { r: 0, g: 0, b: 0, a: 1 },
    white: { r: 255, g: 255, b: 255, a: 1 },
    red: { r: 255, g: 0, b: 0, a: 1 },
    green: { r: 0, g: 128, b: 0, a: 1 },
    blue: { r: 0, g: 0, b: 255, a: 1 },
    gray: { r: 128, g: 128, b: 128, a: 1 },
    grey: { r: 128, g: 128, b: 128, a: 1 },
    yellow: { r: 255, g: 255, b: 0, a: 1 },
    orange: { r: 255, g: 165, b: 0, a: 1 },
    purple: { r: 128, g: 0, b: 128, a: 1 },
    transparent: { r: 0, g: 0, b: 0, a: 0 },
};

function parseCssColor(raw: string): Rgba | null {
    const s = raw.trim().toLowerCase();
    if (NAMED_COLORS[s]) return NAMED_COLORS[s];
    if (s.startsWith("#")) {
        const hex = s.slice(1);
        if (hex.length === 3 && /^[0-9a-f]{3}$/.test(hex)) {
            return {
                r: parseInt(hex[0] + hex[0], 16),
                g: parseInt(hex[1] + hex[1], 16),
                b: parseInt(hex[2] + hex[2], 16),
                a: 1,
            };
        }
        if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
            return {
                r: parseInt(hex.slice(0, 2), 16),
                g: parseInt(hex.slice(2, 4), 16),
                b: parseInt(hex.slice(4, 6), 16),
                a: 1,
            };
        }
        if (hex.length === 8 && /^[0-9a-f]{8}$/.test(hex)) {
            return {
                r: parseInt(hex.slice(0, 2), 16),
                g: parseInt(hex.slice(2, 4), 16),
                b: parseInt(hex.slice(4, 6), 16),
                a: parseInt(hex.slice(6, 8), 16) / 255,
            };
        }
        return null;
    }
    const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(s);
    if (!m) return null;
    return {
        r: Math.min(255, Math.max(0, Number(m[1]))),
        g: Math.min(255, Math.max(0, Number(m[2]))),
        b: Math.min(255, Math.max(0, Number(m[3]))),
        a: m[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(m[4]))),
    };
}

function blendOver(fg: Rgba, bg: Rgba): Rgba {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
        r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
        g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
        b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
        a,
    };
}

function mergeBackgroundColor(own?: string, inherited?: string): string | undefined {
    if (!own) return inherited;
    const c = parseCssColor(own);
    if (!c) return inherited;
    if (c.a <= 0.001) return inherited;
    if (c.a >= 0.999) return own;
    if (!inherited) return undefined;
    const p = parseCssColor(inherited);
    if (!p) return undefined;
    const blended = blendOver(c, p);
    return `rgb(${blended.r},${blended.g},${blended.b})`;
}

function relLuminance(c: Rgba): number {
    const lin = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** Calcula la relación de contraste WCAG 2.1 entre dos colores CSS (`1..21`),
 *  componiendo `fg` con alfa sobre `bg` cuando `bg` es opaco. */
export function contrastRatio(fgRaw: string, bgRaw: string): number | null {
    const fg = parseCssColor(fgRaw);
    const bg = parseCssColor(bgRaw);
    if (!fg || !bg || bg.a < 0.99) return null;
    const comp = fg.a < 0.999 ? blendOver(fg, bg) : fg;
    const l1 = relLuminance(comp);
    const l2 = relLuminance(bg);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
}
