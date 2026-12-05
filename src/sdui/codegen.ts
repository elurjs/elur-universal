// src/sdui/codegen.ts — puente bidireccional IA ↔ Código (ADR-0237 §A8):
// `ejectEnvelopeToTs` / `ejectA2uiToTs` (SDUI/A2UI → TypeScript idiomático
// y directamente ejecutable con `` ui`...` `` usando `@press`/`@input`,
// `signal`, `elurMachine` y `elurExpr`) y `promoteUiSourceToEnvelope`
// (subconjunto declarativo de `` ui`...` `` → `SduiEnvelope` v2, fail-closed
// ante lógica imperativa).
// Equivalencia verificada estructural y conductualmente vía
// `compareBehavior` / `simulateEnvelope`.
// 100 % DOM-free.

import type { IRNodeType } from "../ir/schema";
import { createA2uiRenderer, type A2uiMessage } from "./a2ui";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { mountEnvelope, SDUI_VERSION, type SduiEnvelope } from "./envelope";
import type { Expr } from "./expr";
import {
    compareBehavior,
    type BehavioralComparison,
    type SimulatedEvent,
} from "./feedback";
import type { Intent } from "./intents";
import type { RichNode, RichValue } from "./lower";

export type EjectOpts = {
    componentName?: string;
    includeImports?: boolean;
};

export type EquivalenceResult = {
    equivalent: boolean;
    structuralEquivalent: boolean;
    behavioralEquivalent: boolean;
    behavior: BehavioralComparison;
    code: string;
    diagnostics: Diagnostic[];
};

function identSafe(raw: string): string {
    const clean = raw.replace(/[^A-Za-z0-9_$]/g, "_");
    return /^[0-9]/.test(clean) ? `_${clean}` : (clean || "screen");
}

function stableJson(v: unknown): string {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(",")}}`;
}

/** Extrae el mapa de eventos → lista de intents de un `RichNode`,
 *  soportando el formato canónico `node.events` (`{ do }` o `{ handler }`
 *  resuelto vía `doc.handlers`) y el formato legacy `node.on`. */
function extractNodeEvents(
    node: RichNode,
    docHandlers?: Record<string, unknown>,
): Record<string, Intent[]> {
    const out: Record<string, Intent[]> = {};
    if (node.events && typeof node.events === "object") {
        const keys = Object.keys(node.events);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const ev = node.events[k] as
                | { do?: Intent[]; handler?: string }
                | undefined;
            if (!ev || typeof ev !== "object") continue;
            if (Array.isArray(ev.do)) {
                out[k] = ev.do;
            } else if (typeof ev.handler === "string" && docHandlers) {
                const h = docHandlers[ev.handler] as
                    | { do?: Intent[]; intents?: Intent[] }
                    | undefined;
                if (Array.isArray(h?.do)) out[k] = h.do;
                else if (Array.isArray(h?.intents)) out[k] = h.intents;
            }
        }
    }
    const legacyOn = node.on as
        | Record<string, { intents?: Intent[]; do?: Intent[] } | undefined>
        | undefined;
    if (legacyOn && typeof legacyOn === "object") {
        const keys = Object.keys(legacyOn);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (out[k]) continue;
            const spec = legacyOn[k];
            if (Array.isArray(spec?.do)) out[k] = spec.do;
            else if (Array.isArray(spec?.intents)) out[k] = spec.intents;
        }
    }
    return out;
}

function collectEmits(
    node: RichNode | undefined,
    docHandlers: Record<string, unknown> | undefined,
    out: Set<string>,
): void {
    if (!node || typeof node !== "object") return;
    const evs = extractNodeEvents(node, docHandlers);
    const evNames = Object.keys(evs);
    for (let i = 0; i < evNames.length; i++) {
        const intents = evs[evNames[i]];
        for (let j = 0; j < intents.length; j++) {
            const it = intents[j] as Record<string, unknown>;
            if (typeof it?.emit === "string") out.add(it.emit);
        }
    }
    if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
            collectEmits(node.children[i], docHandlers, out);
        }
    }
    if (node.then) collectEmits(node.then, docHandlers, out);
    if (node.else) collectEmits(node.else, docHandlers, out);
    if (node.cases) {
        const ks = Object.keys(node.cases);
        for (let i = 0; i < ks.length; i++) collectEmits(node.cases[ks[i]], docHandlers, out);
    }
    if (node.default) collectEmits(node.default, docHandlers, out);
    if (node.list?.renderItem && typeof node.list.renderItem === "object") {
        collectEmits(node.list.renderItem as RichNode, docHandlers, out);
    }
}

const BINARY_OP_TO_JS: Record<string, string> = {
    add: "+",
    sub: "-",
    mul: "*",
    div: "/",
    mod: "%",
    eq: "===",
    neq: "!==",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">=",
    and: "&&",
    or: "||",
};

type EjectCtx = {
    signalNames: Set<string>;
    machineNames: Set<string>;
    allScopeNames: string[];
    docHandlers?: Record<string, unknown>;
    usesElurExpr: boolean;
    usesElurMachine: boolean;
};

function scopeObjJs(ctx: EjectCtx): string {
    if (ctx.allScopeNames.length === 0) return "{}";
    return `{ ${ctx.allScopeNames.map((n) => identSafe(n)).join(", ")} }`;
}

function isBareSignalRef(expr: unknown, signalNames: Set<string>): string | null {
    if (
        expr &&
        typeof expr === "object" &&
        !Array.isArray(expr) &&
        typeof (expr as { ref?: unknown }).ref === "string" &&
        Object.keys(expr as object).length === 1 &&
        signalNames.has((expr as { ref: string }).ref)
    ) {
        return (expr as { ref: string }).ref;
    }
    return null;
}

function formatExprToJs(expr: unknown, ctx: EjectCtx): string {
    if (
        expr === null ||
        typeof expr === "string" ||
        typeof expr === "number" ||
        typeof expr === "boolean"
    ) {
        return JSON.stringify(expr);
    }
    if (typeof expr === "object") {
        const o = expr as Record<string, unknown>;
        const keys = Object.keys(o);
        if (keys.length === 1 && "lit" in o) {
            return JSON.stringify(o.lit);
        }
        if (keys.length === 1 && typeof o.ref === "string") {
            const refName = o.ref;
            if (ctx.signalNames.has(refName)) {
                return `${identSafe(refName)}.value`;
            }
            if (refName === "event") {
                return "e";
            }
            ctx.usesElurExpr = true;
            return `elurExpr(${JSON.stringify(expr)}, ${scopeObjJs(ctx)})`;
        }
        if (keys.length === 1 && "not" in o) {
            return `!(${formatExprToJs(o.not, ctx)})`;
        }
        if (keys.length === 1 && keys[0] in BINARY_OP_TO_JS && Array.isArray(o[keys[0]])) {
            const args = o[keys[0]] as unknown[];
            const op = BINARY_OP_TO_JS[keys[0]];
            if (args.length === 2) {
                const a = formatExprToJs(args[0], ctx);
                const b = formatExprToJs(args[1], ctx);
                return `(${a} ${op} ${b})`;
            }
        }
    }
    ctx.usesElurExpr = true;
    return `elurExpr(${JSON.stringify(expr)}, ${scopeObjJs(ctx)})`;
}

function unwrapRichExpr(v: RichValue): { isExpr: boolean; expr: unknown } {
    if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if ("expr" in o && Object.keys(o).length === 1) {
            return { isExpr: true, expr: o.expr };
        }
        if (typeof o.ref === "string" && Object.keys(o).length === 1) {
            return { isExpr: true, expr: o };
        }
    }
    return { isExpr: false, expr: v };
}

/** Formatea un valor reactivo para interpolar dentro de `` ui`...` ``:
 *  - `{ expr: { ref: "sig" } }` → `${sig}` (Signal directo, reactivo)
 *  - `{ expr: <derivada> }` → `${() => <js>}` (thunk reactivo en `ui.ts`) */
function formatReactiveSlotJs(expr: unknown, ctx: EjectCtx): string {
    const bare = isBareSignalRef(expr, ctx.signalNames);
    if (bare !== null) return identSafe(bare);
    return `() => ${formatExprToJs(expr, ctx)}`;
}

function formatRichValue(v: RichValue, ctx: EjectCtx): string {
    const unwrapped = unwrapRichExpr(v);
    if (unwrapped.isExpr) {
        return `\${${formatReactiveSlotJs(unwrapped.expr, ctx)}}`;
    }
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    return `\${${JSON.stringify(v)}}`;
}

function formatAttrValue(v: unknown, ctx: EjectCtx): string {
    const unwrapped = unwrapRichExpr(v);
    if (unwrapped.isExpr) {
        return `\${${formatReactiveSlotJs(unwrapped.expr, ctx)}}`;
    }
    if (typeof v === "string") return JSON.stringify(v);
    return `\${${JSON.stringify(v)}}`;
}

function formatStyleAttr(style: Record<string, unknown>, ctx: EjectCtx): string {
    const entries = Object.entries(style);
    const hasReactive = entries.some(([, val]) => unwrapRichExpr(val).isExpr);
    if (!hasReactive) {
        return `style=\${${JSON.stringify(style)}}`;
    }
    const parts = entries.map(([k, val]) => {
        const u = unwrapRichExpr(val);
        const jsVal = u.isExpr ? formatReactiveSlotJs(u.expr, ctx) : JSON.stringify(val);
        return `${JSON.stringify(k)}: ${jsVal}`;
    });
    return `style=\${{ ${parts.join(", ")} }}`;
}

function intentUsesEvent(it: Record<string, unknown>): boolean {
    if (typeof it.from === "string" && it.from.startsWith("event")) return true;
    const raw = JSON.stringify(it);
    return raw.includes('"ref":"event"');
}

function formatFromPath(path: string): string | null {
    if (!path.startsWith("event.")) return null;
    const segs = path.split(".").slice(1);
    if (segs.every((s) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s))) {
        return `(e as any)?.${segs.join("?.")}`;
    }
    return null;
}

function formatIntentToJs(it: Record<string, unknown>, ctx: EjectCtx): string | null {
    if (typeof it.set === "string") {
        const sigVar = identSafe(it.set);
        if (typeof it.from === "string") {
            const fromJs = formatFromPath(it.from);
            if (fromJs && ctx.signalNames.has(it.set)) {
                return `${sigVar}.value = ${fromJs}`;
            }
        }
        if (ctx.signalNames.has(it.set)) {
            const valJs = formatExprToJs(it.value ?? null, ctx);
            return `${sigVar}.value = ${valJs}`;
        }
        return null;
    }
    if (typeof it.emit === "string") {
        return `props.onEmit?.(${JSON.stringify(it.emit)}, ${JSON.stringify(it.args ?? {})})`;
    }
    if (typeof it.nav === "string") {
        return `props.onNav?.(${JSON.stringify(it.nav)})`;
    }
    if (it.nav && typeof it.nav === "object") {
        return `props.onNav?.(${JSON.stringify(it.nav)})`;
    }
    if (it.send && typeof it.send === "object") {
        const s = it.send as { machine?: string; event?: string };
        if (typeof s.machine === "string" && typeof s.event === "string") {
            const mIdent = identSafe(s.machine);
            if (ctx.machineNames.has(s.machine)) {
                return `${mIdent}.send(${JSON.stringify(s.event)}); props.onSend?.(${JSON.stringify(s.machine)}, ${JSON.stringify(s.event)})`;
            }
            return `props.onSend?.(${JSON.stringify(s.machine)}, ${JSON.stringify(s.event)})`;
        }
    }
    if (typeof it.module === "string") {
        return `props.onModule?.(${JSON.stringify(it.module)}, ${JSON.stringify(it.args ?? {})})`;
    }
    return null;
}

function renderNodeToUi(
    node: RichNode,
    indent: string,
    ctx: EjectCtx,
): string {
    // Wrapper condicional `when`: baja a `display` reactivo (mismo contrato
    // que `lower.ts` mode:"live", sin backticks anidados).
    if (node.when !== undefined && node.then) {
        const condJs = formatExprToJs(node.when, ctx);
        const thenBlock = `${indent}<view style=\${{ "display": () => (${condJs}) ? "flex" : "none" }}>\n` +
            `${renderNodeToUi(node.then, indent + "  ", ctx)}\n${indent}</view>`;
        if (node.else) {
            const elseBlock = `${indent}<view style=\${{ "display": () => (${condJs}) ? "none" : "flex" }}>\n` +
                `${renderNodeToUi(node.else, indent + "  ", ctx)}\n${indent}</view>`;
            return `${indent}<column>\n${thenBlock}\n${elseBlock}\n${indent}</column>`;
        }
        return thenBlock;
    }

    const tag = node.type || "view";
    const attrs: string[] = [];
    if (node.id) attrs.push(`id=${JSON.stringify(node.id)}`);
    if (node.style && Object.keys(node.style).length > 0) {
        attrs.push(formatStyleAttr(node.style as Record<string, unknown>, ctx));
    }
    if (node.props) {
        const pks = Object.keys(node.props);
        for (let i = 0; i < pks.length; i++) {
            const k = pks[i];
            attrs.push(`${k}=${formatAttrValue(node.props[k], ctx)}`);
        }
    }
    const evMap = extractNodeEvents(node, ctx.docHandlers);
    const evNames = Object.keys(evMap);
    for (let i = 0; i < evNames.length; i++) {
        const evName = evNames[i];
        const intents = evMap[evName];
        const stmts: string[] = [];
        let needsEventArg = false;
        for (let j = 0; j < intents.length; j++) {
            const it = intents[j] as Record<string, unknown>;
            if (intentUsesEvent(it)) needsEventArg = true;
            const stmt = formatIntentToJs(it, ctx);
            if (stmt) stmts.push(stmt);
        }
        const body = stmts.length > 0 ? stmts.join("; ") : "/* noop */";
        const param = needsEventArg ? "(e: unknown)" : "()";
        // Sintaxis nativa real del parser `ui`: `@evento=${fn}` (ADR-0025 / ui.ts).
        attrs.push(`@${evName}=\${${param} => { ${body}; }}`);
    }

    const openAttr = attrs.length > 0 ? " " + attrs.join(" ") : "";
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const hasText = node.text !== undefined;

    if (!hasChildren && !hasText) {
        return `${indent}<${tag}${openAttr} />`;
    }
    if (!hasChildren && hasText) {
        const txt = typeof node.text === "string"
            ? node.text
            : formatRichValue(node.text!, ctx);
        return `${indent}<${tag}${openAttr}>${txt}</${tag}>`;
    }
    const inner: string[] = [];
    if (hasText) {
        const txt = typeof node.text === "string"
            ? node.text
            : formatRichValue(node.text!, ctx);
        inner.push(`${indent}  ${txt}`);
    }
    for (let i = 0; i < (node.children?.length ?? 0); i++) {
        inner.push(renderNodeToUi(node.children![i], indent + "  ", ctx));
    }
    return `${indent}<${tag}${openAttr}>\n${inner.join("\n")}\n${indent}</${tag}>`;
}

/** Convierte un `SduiEnvelope` a código TypeScript idiomático y directamente
 *  ejecutable en Elur (`signal`, `ui\`...\``, `@press`/`@input`, `elurMachine`,
 *  `elurExpr`, interfaz de emits) listo para versionar en Git. */
export function ejectEnvelopeToTs(env: SduiEnvelope, opts?: EjectOpts): string {
    const name = identSafe(opts?.componentName ?? env.docId ?? "EjectedScreen");
    const includeImports = opts?.includeImports !== false;
    const docHandlers = env.doc?.handlers as Record<string, unknown> | undefined;
    const emits = new Set<string>();
    collectEmits(env.doc.root, docHandlers, emits);

    const signalKeys = Object.keys(env.signals ?? {});
    const machineKeys = Object.keys(env.doc.machines ?? {});
    const allScopeNames = [...signalKeys, ...machineKeys];
    const ctx: EjectCtx = {
        signalNames: new Set<string>(allScopeNames),
        machineNames: new Set<string>(machineKeys),
        allScopeNames,
        docHandlers,
        usesElurExpr: false,
        usesElurMachine: machineKeys.length > 0,
    };

    const renderedTree = env.doc.root
        ? renderNodeToUi(env.doc.root, "      ", ctx)
        : "";

    const imports = ["signal", "ui"];
    if (ctx.usesElurMachine) imports.push("elurMachine");
    if (ctx.usesElurExpr) imports.push("elurExpr");

    const lines: string[] = [];
    lines.push(`// Generado por \`elur sdui eject\` (ADR-0237) — docId: ${env.docId ?? "screen"}`);
    if (includeImports) {
        lines.push(`import { ${imports.join(", ")} } from "@elurjs/universal";`);
        lines.push("");
    }
    if (emits.size > 0) {
        const union = [...emits].sort().map((e) => JSON.stringify(e)).join(" | ");
        lines.push(`export type ${name}Emit = ${union};`);
    }
    lines.push(`export interface ${name}Props {`);
    lines.push(`    onEmit?: (name: ${emits.size > 0 ? `${name}Emit` : "string"}, args: Record<string, unknown>) => void;`);
    lines.push(`    onNav?: (path: string | Record<string, unknown>) => void;`);
    lines.push(`    onSend?: (machine: string, event: string) => void;`);
    lines.push(`    onModule?: (cmd: string, args: Record<string, unknown>) => void;`);
    lines.push(`}`);
    lines.push("");
    lines.push(`export function ${name}(props: ${name}Props = {}) {`);
    for (let i = 0; i < signalKeys.length; i++) {
        const k = signalKeys[i];
        lines.push(`    const ${identSafe(k)} = signal(${JSON.stringify(env.signals![k])});`);
    }
    for (let i = 0; i < machineKeys.length; i++) {
        const k = machineKeys[i];
        lines.push(`    const ${identSafe(k)} = elurMachine(${JSON.stringify(k)}, ${JSON.stringify(env.doc.machines![k])});`);
    }
    if (signalKeys.length > 0 || machineKeys.length > 0) lines.push("");
    lines.push("    const view = ui`");
    if (renderedTree) lines.push(renderedTree);
    lines.push("    `;");
    lines.push("");
    const retKeys = allScopeNames.map((k) => identSafe(k));
    lines.push(
        retKeys.length > 0
            ? `    return { view, signals: { ${retKeys.join(", ")} } };`
            : `    return { view };`,
    );
    lines.push("}");
    return lines.join("\n") + "\n";
}

/** Materializa mensajes A2UI y emite su código TypeScript equivalente. */
export function ejectA2uiToTs(
    messages: readonly A2uiMessage[],
    opts?: EjectOpts & { surfaceId?: string },
): { ok: boolean; code?: string; envelope?: SduiEnvelope; diagnostics: Diagnostic[] } {
    const r = createA2uiRenderer();
    const diags: Diagnostic[] = [];
    for (let i = 0; i < messages.length; i++) {
        const res = r.apply(messages[i]);
        for (let j = 0; j < res.length; j++) diags.push(res[j]);
    }
    const sid = opts?.surfaceId ?? r.surfaces()[0];
    if (!sid) {
        return {
            ok: false,
            diagnostics: [
                ...diags,
                diagnostic("sdui.eject.no_surface", "schema", "error",
                    "no se encontró ninguna superficie A2UI materializable"),
            ],
        };
    }
    const env = r.envelope(sid);
    const transDiags = r.envelopeDiagnostics(sid);
    if (!env) {
        return { ok: false, diagnostics: [...diags, ...transDiags] };
    }
    return {
        ok: true,
        envelope: env,
        code: ejectEnvelopeToTs(env, {
            componentName: opts?.componentName ?? sid,
            includeImports: opts?.includeImports,
        }),
        diagnostics: [...diags, ...transDiags],
    };
}

// ---------------------------------------------------------------------------
// Promote: subconjunto declarativo de `ui\`...\`` → SduiEnvelope v2
// ---------------------------------------------------------------------------

export type PromoteResult = {
    ok: boolean;
    envelope?: SduiEnvelope;
    diagnostics: Diagnostic[];
};

const IMPERATIVE_FORBIDDEN: Array<{ re: RegExp; hint: string }> = [
    { re: /\b(?:window|document|localStorage|fetch)\b/, hint: "reemplaza efectos imperativos de host por `emit` o módulos declarativos" },
    { re: /\b(?:while|for)\s*\(/, hint: "usa `<list>` declarativo en lugar de bucles imperativos" },
    { re: /\b(?:eval|new\s+Function)\b/, hint: "evaluación dinámica prohibida en SDUI" },
];

function extractMatchingDelim(
    src: string,
    openIdx: number,
    openCh: string,
    closeCh: string,
): { content: string; end: number } | null {
    let depth = 0;
    let inStr: string | null = null;
    for (let i = openIdx; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            if (ch === "\\" && i + 1 < src.length) {
                i++;
                continue;
            }
            if (ch === inStr) inStr = null;
            continue;
        }
        if (ch === "\"" || ch === "'" || ch === "`") {
            inStr = ch;
            continue;
        }
        if (ch === openCh) depth++;
        else if (ch === closeCh) {
            depth--;
            if (depth === 0) return { content: src.slice(openIdx + 1, i), end: i };
        }
    }
    return null;
}

function extractMatchingBrace(src: string, openIdx: number): { content: string; end: number } | null {
    return extractMatchingDelim(src, openIdx, "{", "}");
}

function parseJsonLiteral(raw: string): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(raw.trim()) };
    } catch {
        try {
            const normalized = raw.trim().replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, "$1\"$2\":")
                .replace(/'([^'\\]*)'/g, "\"$1\"");
            return { ok: true, value: JSON.parse(normalized) };
        } catch {
            return { ok: false };
        }
    }
}

/** Divide una cadena por un separador de 1 carácter respetando paréntesis,
 *  llaves, corchetes y literales de cadena. */
function splitTopLevel(src: string, sep: string): string[] {
    const out: string[] = [];
    let depthParen = 0;
    let depthBrace = 0;
    let depthBracket = 0;
    let inStr: string | null = null;
    let start = 0;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            if (ch === "\\" && i + 1 < src.length) {
                i++;
                continue;
            }
            if (ch === inStr) inStr = null;
            continue;
        }
        if (ch === "\"" || ch === "'" || ch === "`") {
            inStr = ch;
            continue;
        }
        if (ch === "(") depthParen++;
        else if (ch === ")") depthParen--;
        else if (ch === "{") depthBrace++;
        else if (ch === "}") depthBrace--;
        else if (ch === "[") depthBracket++;
        else if (ch === "]") depthBracket--;
        else if (ch === sep && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
            out.push(src.slice(start, i));
            start = i + 1;
        }
    }
    out.push(src.slice(start));
    return out;
}

const PRECEDENCE_LEVELS: Array<Array<{ token: string; op: string }>> = [
    [{ token: "||", op: "or" }],
    [{ token: "&&", op: "and" }],
    [
        { token: "===", op: "eq" },
        { token: "!==", op: "neq" },
        { token: "==", op: "eq" },
        { token: "!=", op: "neq" },
    ],
    [
        { token: "<=", op: "lte" },
        { token: ">=", op: "gte" },
        { token: "<", op: "lt" },
        { token: ">", op: "gt" },
    ],
    [
        { token: "+", op: "add" },
        { token: "-", op: "sub" },
    ],
    [
        { token: "*", op: "mul" },
        { token: "/", op: "div" },
        { token: "%", op: "mod" },
    ],
];

function stripOuterParens(s: string): string {
    let cur = s.trim();
    while (cur.startsWith("(") && cur.endsWith(")")) {
        const m = extractMatchingDelim(cur, 0, "(", ")");
        if (m && m.end === cur.length - 1) {
            cur = m.content.trim();
        } else {
            break;
        }
    }
    return cur;
}

/** Parsea una expresión JS declarativa (`count.value + 1`, `!flag.value`,
 *  `() => ...`, literales JSON o `elurExpr(expr, scope)`) al AST `Expr`. */
function parseJsExprToSdui(
    raw: string,
    signalNames: Set<string>,
): { ok: true; expr: Expr } | { ok: false } {
    let s = stripOuterParens(raw);
    if (!s) return { ok: false };

    // Desenvuelve thunk reactivo `() => <expr>` usado por `ui`
    const thunkMatch = /^\(\s*\)\s*=>\s*([\s\S]+)$/.exec(s);
    if (thunkMatch) {
        s = stripOuterParens(thunkMatch[1]);
    }

    if (s.startsWith("elurExpr(") && s.endsWith(")")) {
        const inner = s.slice("elurExpr(".length, -1);
        const parts = splitTopLevel(inner, ",");
        const parsed = parseJsonLiteral(parts[0] ?? "");
        return parsed.ok ? { ok: true, expr: parsed.value as Expr } : { ok: false };
    }

    for (let lvl = 0; lvl < PRECEDENCE_LEVELS.length; lvl++) {
        const ops = PRECEDENCE_LEVELS[lvl];
        let depthParen = 0;
        let depthBrace = 0;
        let depthBracket = 0;
        let inStr: string | null = null;
        for (let i = s.length - 1; i >= 0; i--) {
            const ch = s[i];
            if (inStr) {
                if (ch === inStr && s[i - 1] !== "\\") inStr = null;
                continue;
            }
            if (ch === "\"" || ch === "'" || ch === "`") {
                inStr = ch;
                continue;
            }
            if (ch === ")") depthParen++;
            else if (ch === "(") depthParen--;
            else if (ch === "}") depthBrace++;
            else if (ch === "{") depthBrace--;
            else if (ch === "]") depthBracket++;
            else if (ch === "[") depthBracket--;
            if (depthParen !== 0 || depthBrace !== 0 || depthBracket !== 0) continue;

            for (let oi = 0; oi < ops.length; oi++) {
                const { token, op } = ops[oi];
                const startIdx = i - token.length + 1;
                if (startIdx <= 0) continue;
                if (s.slice(startIdx, i + 1) !== token) continue;
                const prevCh = s[startIdx - 1];
                const nextCh = s[i + 1];
                if ((token === "<" || token === ">") && nextCh === "=") continue;
                if (token === "-" && (prevCh === undefined || /[+\-*/%(,=!<>&|]/.test(prevCh.trim()))) continue;
                if ((token === "==" || token === "!=") && (prevCh === "=" || nextCh === "=")) continue;

                const lhsStr = s.slice(0, startIdx).trim();
                const rhsStr = s.slice(i + 1).trim();
                if (!lhsStr || !rhsStr) continue;
                const lhs = parseJsExprToSdui(lhsStr, signalNames);
                const rhs = parseJsExprToSdui(rhsStr, signalNames);
                if (lhs.ok && rhs.ok) {
                    return { ok: true, expr: { [op]: [lhs.expr, rhs.expr] } as Expr };
                }
            }
        }
    }

    if (s.startsWith("!") && !s.startsWith("!=")) {
        const inner = parseJsExprToSdui(s.slice(1), signalNames);
        if (inner.ok) return { ok: true, expr: { not: inner.expr } as Expr };
    }

    const sigValMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\.value$/.exec(s);
    if (sigValMatch) {
        return { ok: true, expr: { ref: sigValMatch[1] } as Expr };
    }
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s) && signalNames.has(s)) {
        return { ok: true, expr: { ref: s } as Expr };
    }

    const lit = parseJsonLiteral(s);
    if (lit.ok) {
        return { ok: true, expr: lit.value as Expr };
    }

    return { ok: false };
}

/** Parsea un objeto `style` que puede mezclar literales y valores reactivos
 *  (`{ padding: 16, opacity: op, color: () => ... }`). */
function parseStyleObject(
    raw: string,
    signalNames: Set<string>,
): { ok: true; value: Record<string, unknown> } | { ok: false } {
    const lit = parseJsonLiteral(raw);
    if (lit.ok && lit.value && typeof lit.value === "object" && !Array.isArray(lit.value)) {
        return { ok: true, value: lit.value as Record<string, unknown> };
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return { ok: false };
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return { ok: true, value: {} };
    const out: Record<string, unknown> = {};
    const pairs = splitTopLevel(inner, ",").map((p) => p.trim()).filter(Boolean);
    for (let i = 0; i < pairs.length; i++) {
        const colonIdx = pairs[i].indexOf(":");
        if (colonIdx < 0) return { ok: false };
        const rawKey = pairs[i].slice(0, colonIdx).trim();
        const rawVal = pairs[i].slice(colonIdx + 1).trim();
        const keyLit = parseJsonLiteral(rawKey);
        const key = keyLit.ok && typeof keyLit.value === "string"
            ? keyLit.value
            : (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(rawKey) ? rawKey : null);
        if (!key) return { ok: false };
        const valLit = parseJsonLiteral(rawVal);
        if (valLit.ok) {
            out[key] = valLit.value;
        } else {
            const parsed = parseJsExprToSdui(rawVal, signalNames);
            if (!parsed.ok) return { ok: false };
            out[key] = { expr: parsed.expr };
        }
    }
    return { ok: true, value: out };
}

/** Parsea el cuerpo de `() => { ... }` / `(e) => { ... }` preservando el orden
 *  exacto de los intents y fallando cerrado ante cualquier sentencia imperativa. */
function parseOnHandlerExpr(
    expr: string,
    signalNames: Set<string>,
): { ok: true; intents: Intent[] } | { ok: false; unsupportedStmt: string } {
    const trimmed = expr.trim();
    const arrowIdx = trimmed.indexOf("=>");
    let body = arrowIdx >= 0 ? trimmed.slice(arrowIdx + 2).trim() : trimmed;
    if (body.startsWith("{") && body.endsWith("}")) {
        const inner = extractMatchingBrace(body, 0);
        if (inner && inner.end === body.length - 1) {
            body = inner.content.trim();
        }
    }
    if (!body || body === "/* noop */") {
        return { ok: true, intents: [] };
    }

    const stmts = splitTopLevel(body, ";")
        .map((st) => st.trim())
        .filter((st) => st.length > 0 && st !== "/* noop */");

    const intents: Intent[] = [];
    for (let i = 0; i < stmts.length; i++) {
        const st = stmts[i];

        // 1. props.onEmit?.("name", args) / onEmit("name", args)
        const emitCall = /^(?:props\.)?onEmit(?:\?\.)?\(([\s\S]*)\)$/.exec(st);
        if (emitCall) {
            const parts = splitTopLevel(emitCall[1], ",").map((p) => p.trim()).filter(Boolean);
            const nameLit = parts[0] ? parseJsonLiteral(parts[0]) : { ok: false as const };
            if (!nameLit.ok || typeof nameLit.value !== "string") {
                return { ok: false, unsupportedStmt: st };
            }
            let argsObj: Record<string, unknown> = {};
            if (parts[1]) {
                const argsLit = parseJsonLiteral(parts[1]);
                if (!argsLit.ok || typeof argsLit.value !== "object" || argsLit.value === null) {
                    return { ok: false, unsupportedStmt: st };
                }
                argsObj = argsLit.value as Record<string, unknown>;
            }
            intents.push({ emit: nameLit.value, args: argsObj } as Intent);
            continue;
        }

        // 2. props.onNav?.("/ruta") / props.onNav?.({...})
        const navCall = /^(?:props\.)?onNav(?:\?\.)?\(([\s\S]*)\)$/.exec(st);
        if (navCall) {
            const target = parseJsonLiteral(navCall[1]);
            if (target.ok && (typeof target.value === "string" || (target.value && typeof target.value === "object"))) {
                intents.push({ nav: target.value } as Intent);
                continue;
            }
            return { ok: false, unsupportedStmt: st };
        }

        // 3a. machine.send("event") (transición local en componente TS)
        const localSend = /^([A-Za-z_$][A-Za-z0-9_$]*)\.send\(([\s\S]*)\)$/.exec(st);
        if (localSend) {
            const ev = parseJsonLiteral(localSend[2]);
            if (ev.ok && typeof ev.value === "string") {
                const mName = localSend[1];
                const evName = ev.value;
                // Si la siguiente sentencia es el callback espejo `props.onSend?.(mName, evName)`,
                // colapsamos ambas en un único intent `{ send }`.
                const nextSt = stmts[i + 1];
                if (nextSt) {
                    const mirror = /^(?:props\.)?onSend(?:\?\.)?\(([\s\S]*)\)$/.exec(nextSt);
                    if (mirror) {
                        const mp = splitTopLevel(mirror[1], ",").map((p) => p.trim());
                        const mm = mp[0] ? parseJsonLiteral(mp[0]) : { ok: false as const };
                        const me = mp[1] ? parseJsonLiteral(mp[1]) : { ok: false as const };
                        if (mm.ok && mm.value === mName && me.ok && me.value === evName) {
                            i++;
                        }
                    }
                }
                intents.push({ send: { machine: mName, event: evName } } as Intent);
                continue;
            }
            return { ok: false, unsupportedStmt: st };
        }

        // 3b. props.onSend?.("machine", "event")
        const sendCall = /^(?:props\.)?onSend(?:\?\.)?\(([\s\S]*)\)$/.exec(st);
        if (sendCall) {
            const parts = splitTopLevel(sendCall[1], ",").map((p) => p.trim());
            const m = parts[0] ? parseJsonLiteral(parts[0]) : { ok: false as const };
            const ev = parts[1] ? parseJsonLiteral(parts[1]) : { ok: false as const };
            if (m.ok && typeof m.value === "string" && ev.ok && typeof ev.value === "string") {
                intents.push({ send: { machine: m.value, event: ev.value } } as Intent);
                continue;
            }
            return { ok: false, unsupportedStmt: st };
        }

        // 4. props.onModule?.("mod.cmd", args)
        const modCall = /^(?:props\.)?onModule(?:\?\.)?\(([\s\S]*)\)$/.exec(st);
        if (modCall) {
            const parts = splitTopLevel(modCall[1], ",").map((p) => p.trim()).filter(Boolean);
            const cmd = parts[0] ? parseJsonLiteral(parts[0]) : { ok: false as const };
            if (!cmd.ok || typeof cmd.value !== "string") {
                return { ok: false, unsupportedStmt: st };
            }
            let argsObj: Record<string, unknown> = {};
            if (parts[1]) {
                const argsLit = parseJsonLiteral(parts[1]);
                if (!argsLit.ok || typeof argsLit.value !== "object" || argsLit.value === null) {
                    return { ok: false, unsupportedStmt: st };
                }
                argsObj = argsLit.value as Record<string, unknown>;
            }
            intents.push({ module: cmd.value, args: argsObj } as Intent);
            continue;
        }

        // 5. sig.value = (e as any)?.data?.text | <expr>
        const setAssign = /^([A-Za-z_$][A-Za-z0-9_$]*)\.value\s*=\s*([\s\S]+)$/.exec(st);
        if (setAssign) {
            const rhsTrim = setAssign[2].trim();
            const evPathMatch = /^\(?\s*e(?:\s+as\s+any)?\s*\)?\??\.([A-Za-z0-9_$.?]+)$/.exec(rhsTrim);
            if (evPathMatch) {
                const cleanPath = "event." + evPathMatch[1].replace(/\?\./g, ".");
                intents.push({ set: setAssign[1], from: cleanPath } as unknown as Intent);
                continue;
            }
            const rhs = parseJsExprToSdui(rhsTrim, signalNames);
            if (rhs.ok) {
                intents.push({ set: setAssign[1], value: rhs.expr } as Intent);
                continue;
            }
            return { ok: false, unsupportedStmt: st };
        }

        // Cualquier otra sentencia imperativa falla cerrado
        return { ok: false, unsupportedStmt: st };
    }

    return { ok: true, intents };
}

/** Analiza un archivo/fragmento TypeScript con `signal(...)` y `ui\`...\``
 *  y lo promueve a un `SduiEnvelope` v2 semilla. Fail-closed ante lógica
 *  imperativa no serializable. Soporta `@evento` (canónico de `ui`) y
 *  `on:evento` (compatibilidad). */
export function promoteUiSourceToEnvelope(
    source: string,
    opts?: { docId?: string; aud?: string; seq?: number },
): PromoteResult {
    const diags: Diagnostic[] = [];

    for (let i = 0; i < IMPERATIVE_FORBIDDEN.length; i++) {
        if (IMPERATIVE_FORBIDDEN[i].re.test(source)) {
            diags.push(diagnostic(
                "sdui.promote.unsupported_imperative",
                "schema",
                "error",
                `código imperativo no promovible a SDUI: ${IMPERATIVE_FORBIDDEN[i].re.source}`,
                { hint: IMPERATIVE_FORBIDDEN[i].hint },
            ));
        }
    }
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    const signals: Record<string, unknown> = {};
    const sigRe = /\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*signal\(([^)]+)\)/g;
    let sm: RegExpExecArray | null;
    while ((sm = sigRe.exec(source)) !== null) {
        const parsed = parseJsonLiteral(sm[2]);
        if (!parsed.ok) {
            diags.push(diagnostic("sdui.promote.signal_init", "schema", "error",
                `valor inicial no literal en signal "${sm[1]}"`,
                { hint: "usa un literal JSON serializable en signal(...)" }));
        } else {
            signals[sm[1]] = parsed.value;
        }
    }

    const machines: Record<string, { initial: string; states: Record<string, { on?: Record<string, unknown> }> }> = {};
    const machRe = /\bconst\s+[A-Za-z_$][A-Za-z0-9_$]*\s*=\s*elurMachine\(/g;
    let mm: RegExpExecArray | null;
    while ((mm = machRe.exec(source)) !== null) {
        const parenStart = mm.index + mm[0].length - 1;
        const m = extractMatchingDelim(source, parenStart, "(", ")");
        if (!m) continue;
        const parts = splitTopLevel(m.content, ",");
        const nameLit = parts[0] ? parseJsonLiteral(parts[0]) : { ok: false as const };
        const specLit = parts[1] ? parseJsonLiteral(parts.slice(1).join(",")) : { ok: false as const };
        if (nameLit.ok && typeof nameLit.value === "string" && specLit.ok && specLit.value && typeof specLit.value === "object") {
            machines[nameLit.value] = specLit.value as (typeof machines)[string];
        }
    }

    const signalNames = new Set<string>([...Object.keys(signals), ...Object.keys(machines)]);

    const uiStart = source.indexOf("ui`");
    if (uiStart < 0) {
        diags.push(diagnostic("sdui.promote.no_ui_template", "schema", "error",
            "no se encontró ninguna plantilla ui`...` en el código fuente"));
        return { ok: false, diagnostics: diags };
    }
    const uiEnd = source.indexOf("`", uiStart + 3);
    if (uiEnd < 0) {
        diags.push(diagnostic("sdui.promote.unterminated_template", "schema", "error",
            "plantilla ui`...` sin cierre `"));
        return { ok: false, diagnostics: diags };
    }

    const tpl = source.slice(uiStart + 3, uiEnd);
    let pos = 0;
    const len = tpl.length;

    const skipWs = () => {
        while (pos < len && /\s/.test(tpl[pos])) pos++;
    };

    const parseNode = (): RichNode | null => {
        skipWs();
        if (pos >= len || tpl[pos] !== "<") return null;
        pos++; // '<'
        if (tpl[pos] === "/") return null;
        const tagStart = pos;
        while (pos < len && /[A-Za-z0-9_-]/.test(tpl[pos])) pos++;
        const type = tpl.slice(tagStart, pos);
        if (!type) return null;

        const node: RichNode = { type: type as IRNodeType };
        const props: Record<string, unknown> = {};
        const events: Record<string, { do: Intent[] }> = {};

        while (pos < len) {
            skipWs();
            if (tpl[pos] === "/" && tpl[pos + 1] === ">") {
                pos += 2;
                if (Object.keys(props).length > 0) node.props = props;
                if (Object.keys(events).length > 0) node.events = events;
                return node;
            }
            if (tpl[pos] === ">") {
                pos++;
                break;
            }
            const attrStart = pos;
            while (pos < len && /[A-Za-z0-9_:@.-]/.test(tpl[pos])) pos++;
            const attrName = tpl.slice(attrStart, pos);
            if (!attrName) {
                pos++;
                continue;
            }
            skipWs();
            let rawVal: unknown = true;
            if (tpl[pos] === "=") {
                pos++;
                skipWs();
                if (tpl[pos] === "\"" || tpl[pos] === "'") {
                    const q = tpl[pos++];
                    const vs = pos;
                    while (pos < len && tpl[pos] !== q) {
                        if (tpl[pos] === "\\") pos++;
                        pos++;
                    }
                    rawVal = tpl.slice(vs, pos);
                    if (pos < len) pos++;
                } else if (tpl[pos] === "$" && tpl[pos + 1] === "{") {
                    const br = extractMatchingBrace(tpl, pos + 1);
                    if (!br) {
                        diags.push(diagnostic("sdui.promote.unclosed_expr", "schema", "error",
                            `expresión \${...} sin cierre en atributo "${attrName}"`));
                        return null;
                    }
                    pos = br.end + 1;
                    const isAtEvent = attrName.startsWith("@");
                    const isLegacyOn = attrName.startsWith("on:");
                    if (isAtEvent || isLegacyOn) {
                        const evName = isAtEvent ? attrName.slice(1).split(".")[0] : attrName.slice(3);
                        const parsedOn = parseOnHandlerExpr(br.content, signalNames);
                        if (parsedOn.ok) {
                            if (parsedOn.intents.length > 0) {
                                events[evName] = { do: parsedOn.intents };
                            }
                        } else {
                            diags.push(diagnostic("sdui.promote.unsupported_handler", "schema", "error",
                                `handler imperativo en "${attrName}" no traducible a intents SDUI: ${parsedOn.unsupportedStmt}`,
                                { hint: "usa @press=${() => { props.onEmit?.('nombre', {}); props.onNav?.('/ruta'); sig.value = expr; }}" }));
                        }
                        continue;
                    }
                    if (attrName === "style") {
                        const parsedStyle = parseStyleObject(br.content, signalNames);
                        if (parsedStyle.ok) {
                            rawVal = parsedStyle.value;
                        } else {
                            diags.push(diagnostic("sdui.promote.unsupported_expr", "schema", "error",
                                `estilo dinámico no serializable en "style"`));
                            continue;
                        }
                    } else {
                        const lit = parseJsonLiteral(br.content);
                        if (lit.ok) {
                            rawVal = lit.value;
                        } else {
                            const parsedExpr = parseJsExprToSdui(br.content, signalNames);
                            if (parsedExpr.ok) {
                                rawVal = { expr: parsedExpr.expr };
                            } else {
                                diags.push(diagnostic("sdui.promote.unsupported_expr", "schema", "error",
                                    `expresión dinámica no serializable en "${attrName}"`));
                                continue;
                            }
                        }
                    }
                }
            }
            if (attrName === "id" && typeof rawVal === "string") {
                node.id = rawVal;
            } else if (attrName === "style" && rawVal && typeof rawVal === "object") {
                node.style = rawVal as Record<string, unknown>;
            } else {
                props[attrName] = rawVal;
            }
        }

        if (Object.keys(props).length > 0) node.props = props;
        if (Object.keys(events).length > 0) node.events = events;

        const children: RichNode[] = [];
        let textBuf = "";
        while (pos < len) {
            if (tpl[pos] === "<" && tpl[pos + 1] === "/") {
                pos += 2;
                const closeStart = pos;
                while (pos < len && tpl[pos] !== ">") pos++;
                const closeTag = tpl.slice(closeStart, pos).trim();
                if (pos < len) pos++;
                if (closeTag !== type) {
                    diags.push(diagnostic("sdui.promote.mismatched_tag", "schema", "error",
                        `cierre </${closeTag}> no coincide con <${type}>`));
                }
                break;
            }
            if (tpl[pos] === "<") {
                const child = parseNode();
                if (child) children.push(child);
                else break;
            } else if (tpl[pos] === "$" && tpl[pos + 1] === "{") {
                const br = extractMatchingBrace(tpl, pos + 1);
                if (!br) break;
                pos = br.end + 1;
                const inner = br.content.trim();
                if (textBuf.trim() === "" && children.length === 0) {
                    const parsedExpr = parseJsExprToSdui(inner, signalNames);
                    if (parsedExpr.ok) {
                        node.text = { expr: parsedExpr.expr };
                        continue;
                    }
                }
                textBuf += inner;
            } else {
                textBuf += tpl[pos++];
            }
        }

        const trimmed = textBuf.trim();
        if (trimmed && node.text === undefined) node.text = trimmed;
        if (children.length > 0) node.children = children;
        return node;
    };

    const root = parseNode();
    if (!root || diags.some((d) => d.severity === "error")) {
        if (!root && diags.length === 0) {
            diags.push(diagnostic("sdui.promote.empty_template", "schema", "error",
                "la plantilla ui`...` no contiene ningún nodo raíz"));
        }
        return { ok: false, diagnostics: diags };
    }

    const envelope: SduiEnvelope = {
        sdui: SDUI_VERSION,
        seq: opts?.seq ?? 1,
        ...(opts?.docId ? { docId: opts.docId } : {}),
        ...(opts?.aud ? { aud: opts.aud } : {}),
        ...(Object.keys(signals).length > 0 ? { signals } : {}),
        doc: {
            root,
            ...(Object.keys(machines).length > 0 ? { machines: machines as NonNullable<SduiEnvelope["doc"]["machines"]> } : {}),
        },
    };
    return { ok: true, envelope, diagnostics: diags };
}

function resolveIrVal(
    val: unknown,
    signals: Record<string, { value: unknown }>,
): unknown {
    if (val && typeof val === "object" && !Array.isArray(val)) {
        const o = val as {
            kind?: string;
            signal?: string;
            binding?: { kind?: string; signal?: string };
            initial?: unknown;
        };
        if (o.kind === "signal" && typeof o.signal === "string") {
            const sig = signals[o.signal];
            return {
                __binding: "signal",
                value: sig ? sig.value : undefined,
            };
        }
        if (o.binding && o.binding.kind === "signal" && typeof o.binding.signal === "string") {
            const sig = signals[o.binding.signal];
            return {
                __binding: "text-signal",
                initial: o.initial,
                value: sig ? sig.value : undefined,
            };
        }
    }
    return val;
}

function summarizeIrTree(
    node: unknown,
    signals: Record<string, { value: unknown }>,
): unknown {
    if (!node || typeof node !== "object") return null;
    const n = node as {
        id?: string;
        type?: string;
        text?: unknown;
        props?: Record<string, unknown>;
        style?: Record<string, unknown>;
        events?: Record<string, unknown>;
        children?: unknown[];
    };
    const propsSummary: Record<string, unknown> = {};
    if (n.props) {
        for (const k of Object.keys(n.props).sort()) {
            propsSummary[k] = resolveIrVal(n.props[k], signals);
        }
    }
    const styleSummary: Record<string, unknown> = {};
    if (n.style) {
        for (const k of Object.keys(n.style).sort()) {
            styleSummary[k] = resolveIrVal(n.style[k], signals);
        }
    }
    const eventKeys = n.events ? Object.keys(n.events).sort() : [];
    return {
        type: n.type,
        id: n.id,
        text: resolveIrVal(n.text, signals),
        props: propsSummary,
        style: styleSummary,
        events: eventKeys,
        children: Array.isArray(n.children)
            ? n.children.map((c) => summarizeIrTree(c, signals))
            : [],
    };
}

/** Verifica equivalencia **estructural, sintáctica de `ui` y conductual** del
 *  round-trip `envelope → eject → promote → IR + simulateEnvelope` (ADR-0237 §A8).
 *  Rechaza sintaxis de eventos incompatible con `` ui`...` `` (`on:evento`)
 *  así como cualquier pérdida silenciosa de señales, emits o navegación. */
export function checkEjectPromoteEquivalence(
    env: SduiEnvelope,
    events?: readonly SimulatedEvent[],
): EquivalenceResult {
    const code = ejectEnvelopeToTs(env);
    const diagnostics: Diagnostic[] = [];

    // Guardrail: el parser real `ui` solo registra eventos con `@evento=${...}`.
    // Un atributo `on:evento=${...}` se ejecutaría como computed al montar.
    if (/\bon:[A-Za-z0-9_-]+\s*=\s*\$\{/.test(code)) {
        diagnostics.push(diagnostic(
            "sdui.equivalence.invalid_ui_event_syntax",
            "schema",
            "error",
            "el código TS exportado contiene `on:<evento>` en vez de `@<evento>`, lo cual ejecuta el handler al montar en `ui`",
        ));
    }

    const promoted = promoteUiSourceToEnvelope(code, {
        docId: env.docId,
        aud: env.aud,
        seq: env.seq,
    });
    diagnostics.push(...promoted.diagnostics);

    if (!promoted.ok || !promoted.envelope) {
        return {
            equivalent: false,
            structuralEquivalent: false,
            behavioralEquivalent: false,
            behavior: {
                equivalent: false,
                probesRun: 0,
                changes: [],
                regressions: [],
            },
            code,
            diagnostics,
        };
    }

    const origIr = mountEnvelope(env, {});
    const promIr = mountEnvelope(promoted.envelope, {});
    const origSummary = {
        signals: env.signals ?? {},
        root: summarizeIrTree(origIr.document.root, origIr.signals),
    };
    const promSummary = {
        signals: promoted.envelope.signals ?? {},
        root: summarizeIrTree(promIr.document.root, promIr.signals),
    };
    const structuralEquivalent = stableJson(origSummary) === stableJson(promSummary);

    const behavior = compareBehavior(env, promoted.envelope, events);
    const behavioralEquivalent = behavior.equivalent;

    if (!structuralEquivalent) {
        diagnostics.push(diagnostic(
            "sdui.equivalence.structure_mismatch",
            "schema",
            "error",
            "el round-trip eject→promote alteró la estructura IR, props, estilos, eventos o señales",
        ));
    }
    if (!behavioralEquivalent) {
        for (let i = 0; i < behavior.changes.length; i++) {
            diagnostics.push(diagnostic(
                "sdui.equivalence.behavior_mismatch",
                "schema",
                "error",
                behavior.changes[i].summary,
                { nodeId: behavior.changes[i].nodeId },
            ));
        }
    }

    const hasSyntaxError = diagnostics.some((d) => d.rule === "sdui.equivalence.invalid_ui_event_syntax");
    return {
        equivalent: !hasSyntaxError && structuralEquivalent && behavioralEquivalent,
        structuralEquivalent,
        behavioralEquivalent,
        behavior,
        code,
        diagnostics,
    };
}
