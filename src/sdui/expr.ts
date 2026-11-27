// src/sdui/expr.ts — expression-AST del dialecto SDUI.
// ADR-0182 — vocabulario cerrado, total y determinista: `evalExpr` nunca
// lanza (errores de tipo → null) y no tiene IO/Date/random — el mismo
// AST evalúa idéntico en V8, QuickJS y Hermes. `validateExpr` es la
// verificación estática (forma + límites + refs); `evalExpr` defiende la
// profundidad en runtime por si el AST llegó sin validar.

import { diagnostic, type Diagnostic } from "./diagnostics";

export const EXPR_MAX_DEPTH = 24;
export const EXPR_MAX_NODES = 256;

export type Expr =
    | string | number | boolean | null
    | { lit: unknown }
    | { ref: string }
    | { not: Expr }
    | { and: Expr[] }
    | { or: Expr[] }
    | { eq: [Expr, Expr] }
    | { neq: [Expr, Expr] }
    | { lt: [Expr, Expr] }
    | { lte: [Expr, Expr] }
    | { gt: [Expr, Expr] }
    | { gte: [Expr, Expr] }
    | { add: Expr[] }
    | { sub: [Expr, Expr] }
    | { mul: Expr[] }
    | { div: [Expr, Expr] }
    | { mod: [Expr, Expr] }
    | { concat: Expr[] }
    /** ADR-0206 — concat de arrays (los escalares se anexan). */
    | { arrayConcat: Expr[] }
    | { if: [Expr, Expr, Expr] }
    /** ADR-0226 — clave o índice dinámico evaluado recursivamente. */
    | { get: [Expr, Expr] }
    /** ADR-0208 — validación A2UI (pura y total). */
    | { required: Expr }
    | { numeric: Expr }
    | { email: Expr }
    | { regex: [Expr, string] }
    | { length: { value: Expr; min?: number; max?: number } }
    /** ADR-0211 — formato A2UI; delega en el `format` inyectado en
     *  `evalExpr`/`mountEnvelope`, con fallback determinista si no hay. */
    | { formatNumber: { value: Expr; decimals?: number; grouping?: boolean } }
    | { formatCurrency: { value: Expr; currency: string; decimals?: number; grouping?: boolean } }
    | { formatDate: { value: Expr; format: string } }
    | { pluralize: { value: Expr; forms: Record<string, Expr> } }
    /** ADR-0206 — pertenencia: array (=== estricto) o substring string. */
    | { includes: [Expr, Expr] }
    | { len: Expr }
    | { min: Expr[] }
    | { max: Expr[] }
    | { abs: Expr }
    | { clamp: [Expr, Expr, Expr] }
    | { lerp: [Expr, Expr, Expr] }
    | { interpolate: [Expr, Expr, Expr, Expr, Expr] };

/** Resuelve un nombre a valor — signals por nombre más los locales del
 *  `do`-block (`result`, `event`). */
export type ExprRead = (name: string) => unknown;

/**
 * ADR-0211 — formatters opcionales para las funciones A2UI. El core no
 * depende de `@elurjs/i18n`: la app registra aquí sus funciones (por
 * ejemplo `formatNumber`/`formatDate`/`selectPlural` del paquete i18n)
 * y todos los `evalExpr` del proceso las usan. Sin registro, el fallback
 * es determinista y sin locale.
 */
export interface ExprFormatters {
    number?(
        value: number,
        opts: { decimals?: number; grouping?: boolean },
    ): string;
    currency?(
        value: number,
        opts: {
            currency: string; decimals?: number; grouping?: boolean;
        },
    ): string;
    date?(value: unknown, format: string): string;
    plural?(
        value: number,
        forms: Record<string, string>,
    ): string;
}

/** El formato se inyecta por evaluación (mount), nunca por estado
 *  global del proceso: mismo patrón que `actions`/`invoke`/`nav`. */
type FormattedRead = ExprRead & { __format?: ExprFormatters };

function numberValue(v: unknown): number | null {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "") {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

function groupDigits(
    int: string, sep: string, minGroup: number,
): string {
    if (int.length < 4 || int.length < 3 + minGroup) return int;
    let out = "";
    for (let i = 0; i < int.length; i++) {
        if (i > 0 && (int.length - i) % 3 === 0) out += sep;
        out += int[i];
    }
    return out;
}

/** Fallback determinista en-US-ish: punto decimal, coma de miles. */
export function fallbackFormatNumber(
    value: number, opts: { decimals?: number; grouping?: boolean } = {},
): string {
    const decimals = typeof opts.decimals === "number"
        ? Math.max(0, Math.floor(opts.decimals)) : undefined;
    const fixed = decimals === undefined
        ? String(value)
        : value.toFixed(decimals);
    if (opts.grouping === false) return fixed;
    const neg = fixed.startsWith("-");
    const body = neg ? fixed.slice(1) : fixed;
    const dot = body.indexOf(".");
    const int = dot < 0 ? body : body.slice(0, dot);
    const frac = dot < 0 ? "" : body.slice(dot);
    return (neg ? "-" : "") + groupDigits(int, ",", 1) + frac;
}

function truthy(v: unknown): boolean {
    return v !== null && v !== undefined && v !== false && v !== 0 && v !== "";
}

// ADR-0208 — regex acotada: patrón/entrada con tope y sin construcciones
// propensas a ReDoS (backrefs, lookaround, grupos cuantificados anidados).
const REGEX_MAX_PATTERN = 256;
const REGEX_MAX_INPUT = 4096;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function safeRegexTest(value: unknown, pattern: unknown): boolean {
    if (typeof value !== "string" || typeof pattern !== "string") {
        return false;
    }
    if (pattern.length === 0 || pattern.length > REGEX_MAX_PATTERN ||
        value.length > REGEX_MAX_INPUT) {
        return false;
    }
    if (/\(\?[=!<]/.test(pattern) || /\\[1-9]/.test(pattern) ||
        /\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)) {
        return false;
    }
    try {
        return new RegExp(pattern).test(value);
    } catch {
        return false;
    }
}

/** Corte interno de profundidad: aborta TODA la evaluación (propagando
 *  null por `not(null)=true` sería un falso verdadero). El wrapper
 *  público lo traduce a null — totalidad conservada. */
class DepthCut extends Error { }

/** Coerción estricta a número para las ops aritméticas: solo números
 *  finitos pasan; strings numéricos/booleanos NO coercen (el dialecto
 *  es total y sin coerciones implícitas — coherente con `eq`). */
function num(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function evalExpr(
    e: Expr | unknown,
    read: ExprRead,
    format?: ExprFormatters | null,
): unknown {
    const r: ExprRead = format
        ? Object.assign((name: string) => read(name),
            { __format: format })
        : read;
    try {
        return evalInner(e, r, 0);
    } catch (err) {
        if (err instanceof DepthCut) return null;
        throw err;
    }
}

function evalInner(e: unknown, read: ExprRead, depth: number): unknown {
    if (depth > EXPR_MAX_DEPTH) throw new DepthCut();
    if (e === null || e === undefined) return null;
    if (typeof e !== "object") return e;                    // literal escalar
    if (Array.isArray(e)) return null;                      // forma inválida
    const o = e as Record<string, unknown>;
    const d = depth + 1;

    if ("lit" in o) return o.lit;
    if ("ref" in o) return typeof o.ref === "string" ? read(o.ref) : null;
    if ("not" in o) return !truthy(evalInner(o.not, read, d));
    if ("and" in o && Array.isArray(o.and)) {
        return o.and.every((p) => truthy(evalInner(p, read, d)));
    }
    if ("or" in o && Array.isArray(o.or)) {
        return o.or.some((p) => truthy(evalInner(p, read, d)));
    }
    for (const k of ["eq", "neq", "lt", "lte", "gt", "gte"] as const) {
        if (k in o) {
            const pair = o[k];
            if (!Array.isArray(pair) || pair.length !== 2) return null;
            const a = evalInner(pair[0], read, d);
            const b = evalInner(pair[1], read, d);
            if (k === "eq") return a === b;
            if (k === "neq") return a !== b;
            const na = typeof a === "number" ? a : typeof a === "string" ? a : null;
            const nb = typeof b === "number" ? b : typeof b === "string" ? b : null;
            if (na === null || nb === null) return null;
            if (k === "lt") return na < nb;
            if (k === "lte") return na <= nb;
            if (k === "gt") return na > nb;
            return na >= nb;
        }
    }
    for (const k of ["add", "mul"] as const) {
        if (k in o) {
            const xs = o[k];
            if (!Array.isArray(xs)) return null;
            let acc = k === "add" ? 0 : 1;
            for (const x of xs) {
                const n = num(evalInner(x, read, d));
                if (n === null) return null;
                acc = k === "add" ? acc + n : acc * n;
            }
            return acc;
        }
    }
    for (const k of ["sub", "div", "mod"] as const) {
        if (k in o) {
            const pair = o[k];
            if (!Array.isArray(pair) || pair.length !== 2) return null;
            const a = num(evalInner(pair[0], read, d));
            const b = num(evalInner(pair[1], read, d));
            if (a === null || b === null) return null;
            if (k === "sub") return a - b;
            if (b === 0) return null;                        // total: no lanza
            return k === "div" ? a / b : a % b;
        }
    }
    if ("concat" in o && Array.isArray(o.concat)) {
        let out = "";
        for (const x of o.concat) {
            const v = evalInner(x, read, d);
            if (v === null || v === undefined || typeof v === "object") return null;
            out += String(v);
        }
        return out;
    }
    if ("arrayConcat" in o && Array.isArray(o.arrayConcat)) {
        const out: unknown[] = [];
        for (const x of o.arrayConcat) {
            const v = evalInner(x, read, d);
            if (v === null || v === undefined) continue;
            if (Array.isArray(v)) out.push(...v);
            else out.push(v);
        }
        return out;
    }
    if ("if" in o) {
        const t = o["if"];
        if (!Array.isArray(t) || t.length !== 3) return null;
        return truthy(evalInner(t[0], read, d))
            ? evalInner(t[1], read, d)
            : evalInner(t[2], read, d);
    }
    if ("required" in o) {
        const v = evalInner(o.required, read, d);
        if (v === null || v === undefined) return false;
        if (typeof v === "string") return v.trim().length > 0;
        if (Array.isArray(v)) return v.length > 0;
        return true;
    }
    if ("numeric" in o) {
        const v = evalInner(o.numeric, read, d);
        if (typeof v === "number") return Number.isFinite(v);
        if (typeof v !== "string" || v.trim() === "") return false;
        return Number.isFinite(Number(v));
    }
    if ("email" in o) {
        const v = evalInner(o.email, read, d);
        return typeof v === "string" && v.length <= 254 &&
            EMAIL_RE.test(v);
    }
    if ("regex" in o) {
        const pair = o.regex;
        if (!Array.isArray(pair) || pair.length !== 2) return false;
        return safeRegexTest(
            evalInner(pair[0], read, d), pair[1]);
    }
    if ("length" in o) {
        const cfg = o.length;
        if (cfg === null || typeof cfg !== "object") return false;
        const c = cfg as { value?: Expr; min?: unknown; max?: unknown };
        const v = evalInner(c.value, read, d);
        const n = typeof v === "string" || Array.isArray(v)
            ? v.length : null;
        if (n === null) return false;
        if (typeof c.min === "number" && n < c.min) return false;
        if (typeof c.max === "number" && n > c.max) return false;
        return true;
    }
    if ("formatNumber" in o) {
        const cfg = o.formatNumber as {
            value?: Expr; decimals?: number; grouping?: boolean;
        } | null;
        const raw = evalInner(cfg?.value, read, d);
        const n = numberValue(raw);
        if (n === null) return String(raw ?? "");
        const opts = {
            ...(typeof cfg?.decimals === "number"
                ? { decimals: cfg.decimals } : {}),
            ...(typeof cfg?.grouping === "boolean"
                ? { grouping: cfg.grouping } : {}),
        };
        try {
            const fmt = (read as FormattedRead).__format;
            if (fmt?.number) return fmt.number(n, opts);
        } catch {
            // fallback determinista
        }
        return fallbackFormatNumber(n, opts);
    }
    if ("formatCurrency" in o) {
        const cfg = o.formatCurrency as {
            value?: Expr; currency?: string;
            decimals?: number; grouping?: boolean;
        } | null;
        const raw = evalInner(cfg?.value, read, d);
        const n = numberValue(raw);
        if (n === null) return String(raw ?? "");
        const currency = typeof cfg?.currency === "string"
            ? cfg.currency : "";
        const opts = {
            ...(typeof cfg?.decimals === "number"
                ? { decimals: cfg.decimals } : {}),
            ...(typeof cfg?.grouping === "boolean"
                ? { grouping: cfg.grouping } : {}),
        };
        try {
            const fmt = (read as FormattedRead).__format;
            if (fmt?.currency) {
                return fmt.currency(n, { currency, ...opts });
            }
        } catch {
            // fallback
        }
        const body = fallbackFormatNumber(n, opts);
        return currency ? `${body} ${currency}` : body;
    }
    if ("formatDate" in o) {
        const cfg = o.formatDate as {
            value?: Expr; format?: string;
        } | null;
        const raw = evalInner(cfg?.value, read, d);
        try {
            const fmt = (read as FormattedRead).__format;
            if (fmt?.date) {
                return fmt.date(
                    raw, typeof cfg?.format === "string"
                        ? cfg.format : "yyyy-MM-dd");
            }
        } catch {
            // fallback
        }
        if (typeof raw === "number" && Number.isFinite(raw)) {
            const dte = new Date(raw);
            if (!Number.isNaN(dte.getTime())) {
                return dte.toISOString().slice(0, 10);
            }
        }
        return String(raw ?? "");
    }
    if ("pluralize" in o) {
        const cfg = o.pluralize as {
            value?: Expr; forms?: Record<string, Expr>;
        } | null;
        const raw = evalInner(cfg?.value, read, d);
        const n = numberValue(raw);
        if (n === null) return String(raw ?? "");
        const forms = cfg?.forms ?? {};
        const resolved: Record<string, string> = {};
        for (const [k, v] of Object.entries(forms)) {
            const x = evalInner(v, read, d);
            resolved[k] = x === null || x === undefined ? "" : String(x);
        }
        try {
            const fmt = (read as FormattedRead).__format;
            if (fmt?.plural) return fmt.plural(n, resolved);
        } catch {
            // fallback
        }
        if (n === 0 && "zero" in resolved) return resolved.zero;
        if (n === 1 && "one" in resolved) return resolved.one;
        return resolved.other ?? resolved.one ?? String(n);
    }
    if ("includes" in o) {
        const pair = o.includes;
        if (!Array.isArray(pair) || pair.length !== 2) return null;
        const haystack = evalInner(pair[0], read, d);
        const needle = evalInner(pair[1], read, d);
        if (Array.isArray(haystack)) {
            return haystack.some((x) => x === needle);
        }
        if (typeof haystack === "string") {
            return typeof needle === "string" && haystack.includes(needle);
        }
        return false;
    }
    if ("get" in o) {
        const t = o.get;
        if (!Array.isArray(t) || t.length !== 2) return null;
        const key = evalInner(t[1], read, d);
        if (typeof key !== "string" && typeof key !== "number") return null;
        if (typeof key === "number" && !Number.isFinite(key)) return null;
        if (typeof key === "string" &&
            (key === "__proto__" || key === "constructor" || key === "prototype")) {
            return null;
        }
        const obj = evalInner(t[0], read, d);
        if (obj === null || typeof obj !== "object") return null;
        if (Array.isArray(obj)) {
            const idx = typeof key === "number" ? key : Number(key);
            if (!Number.isInteger(idx) || idx < 0 || idx >= obj.length) return null;
            const v = obj[idx];
            return v === undefined ? null : v;
        }
        if (!Object.prototype.hasOwnProperty.call(obj, key)) return null;
        const v = (obj as Record<string | number, unknown>)[key];
        return v === undefined ? null : v;
    }
    if ("len" in o) {
        const v = evalInner(o.len, read, d);
        if (typeof v === "string" || Array.isArray(v)) return v.length;
        return null;
    }
    // ADR-0188 §aritmética — ops de interpolación: cubren el scroll-fx
    // típico (`clamp((scroll-a)/(b-a), 0, 1)`) como DATO, sin tocar
    // `src`/Function — menos presión sobre el validador de forma y un
    // firmante puede emitir fx sin grant `worklets`. Todas totales:
    // entrada no numérica → null, div por cero → null.
    for (const k of ["min", "max"] as const) {
        if (k in o) {
            const xs = o[k];
            if (!Array.isArray(xs) || xs.length === 0) return null;
            let acc: number | null = null;
            for (const x of xs) {
                const n = num(evalInner(x, read, d));
                if (n === null) return null;
                acc = acc === null ? n
                    : k === "min" ? Math.min(acc, n) : Math.max(acc, n);
            }
            return acc;
        }
    }
    if ("abs" in o) {
        const n = num(evalInner(o.abs, read, d));
        return n === null ? null : Math.abs(n);
    }
    if ("clamp" in o) {
        const t = o.clamp;
        if (!Array.isArray(t) || t.length !== 3) return null;
        const v = num(evalInner(t[0], read, d));
        const lo = num(evalInner(t[1], read, d));
        const hi = num(evalInner(t[2], read, d));
        if (v === null || lo === null || hi === null) return null;
        return Math.min(Math.max(v, lo), hi);
    }
    if ("lerp" in o) {
        const t = o.lerp;
        if (!Array.isArray(t) || t.length !== 3) return null;
        const a = num(evalInner(t[0], read, d));
        const b = num(evalInner(t[1], read, d));
        const tt = num(evalInner(t[2], read, d));
        if (a === null || b === null || tt === null) return null;
        return a + (b - a) * tt;
    }
    if ("interpolate" in o) {
        const t = o.interpolate;
        if (!Array.isArray(t) || t.length !== 5) return null;
        const x = num(evalInner(t[0], read, d));
        const x0 = num(evalInner(t[1], read, d));
        const x1 = num(evalInner(t[2], read, d));
        const y0 = num(evalInner(t[3], read, d));
        const y1 = num(evalInner(t[4], read, d));
        if (x === null || x0 === null || x1 === null ||
            y0 === null || y1 === null || x1 === x0) return null;
        return y0 + (x - x0) * (y1 - y0) / (x1 - x0);
    }
    return null;                                            // op desconocida
}

/** Recorre el AST: nodo único por objeto (la primera clave manda).
 *  El payload de `lit` es dato opaco — no es AST y no se recorre. */
function walkExpr(
    e: unknown,
    depth: number,
    count: { n: number },
    visit: (e: unknown) => void,
): void {
    if (e === null || typeof e !== "object" || Array.isArray(e)) return;
    count.n++;
    visit(e);
    const o = e as Record<string, unknown>;
    if ("lit" in o || depth >= EXPR_MAX_DEPTH) return;
    // Las ops con config ({value,…}) no son nodos Expr en su interior:
    // se recorre el `value` (y las `forms` de pluralize), no la config.
    const cfgOp = ["length", "formatNumber", "formatCurrency",
        "formatDate", "pluralize"].find((k) => k in o);
    if (cfgOp !== undefined && o[cfgOp] !== null &&
        typeof o[cfgOp] === "object" && !Array.isArray(o[cfgOp])) {
        const cfg = o[cfgOp] as Record<string, unknown>;
        if (cfg.value !== undefined) {
            walkExpr(cfg.value, depth + 1, count, visit);
        }
        if (cfgOp === "pluralize" && cfg.forms !== null &&
            typeof cfg.forms === "object") {
            for (const v of Object.values(cfg.forms)) {
                walkExpr(v, depth + 1, count, visit);
            }
        }
        return;
    }
    for (const v of Object.values(o)) {
        if (Array.isArray(v)) {
            for (const x of v) walkExpr(x, depth + 1, count, visit);
        } else {
            walkExpr(v, depth + 1, count, visit);
        }
    }
}

/** Operaciones admitidas en el AST `Expr` — fuente única para `validateExpr`
 *  y `sdui catalog` / `sdui_catalog` (MCP). */
export const EXPR_OPS = [
    "lit", "ref", "not", "and", "or", "eq", "neq",
    "lt", "lte", "gt", "gte", "add", "sub", "mul", "div", "mod",
    "concat", "arrayConcat", "if", "get", "includes", "len",
    "required", "numeric", "email", "regex", "length",
    "formatNumber", "formatCurrency", "formatDate", "pluralize",
    "min", "max", "abs", "clamp", "lerp", "interpolate",
] as const;

export const EXPR_SIGNATURES: Readonly<Record<(typeof EXPR_OPS)[number], string>> = {
    lit: "{ lit: any }",
    ref: "{ ref: \"signalName\" }",
    not: "{ not: Expr }",
    and: "{ and: Expr[] }",
    or: "{ or: Expr[] }",
    eq: "{ eq: [Expr, Expr] }",
    neq: "{ neq: [Expr, Expr] }",
    lt: "{ lt: [Expr, Expr] }",
    lte: "{ lte: [Expr, Expr] }",
    gt: "{ gt: [Expr, Expr] }",
    gte: "{ gte: [Expr, Expr] }",
    add: "{ add: Expr[] }",
    sub: "{ sub: [Expr, Expr] }",
    mul: "{ mul: Expr[] }",
    div: "{ div: [Expr, Expr] }",
    mod: "{ mod: [Expr, Expr] }",
    concat: "{ concat: Expr[] }",
    arrayConcat: "{ arrayConcat: Expr[] }",
    if: "{ if: [condExpr, thenExpr, elseExpr] }",
    get: "{ get: [objOrArrayExpr, keyOrIndexExpr] }",
    includes: "{ includes: [arrayOrStringExpr, itemOrSubstrExpr] }",
    len: "{ len: Expr }",
    required: "{ required: Expr }",
    numeric: "{ numeric: Expr }",
    email: "{ email: Expr }",
    regex: "{ regex: [valueExpr, \"pattern\"] }",
    length: "{ length: { value: Expr, min?: number, max?: number } }",
    formatNumber: "{ formatNumber: { value: Expr, decimals?: number, grouping?: boolean } }",
    formatCurrency: "{ formatCurrency: { value: Expr, currency: string, decimals?: number, grouping?: boolean } }",
    formatDate: "{ formatDate: { value: Expr, format: string } }",
    pluralize: "{ pluralize: { value: Expr, forms: { zero?: Expr, one?: Expr, other: Expr } } }",
    min: "{ min: Expr[] }",
    max: "{ max: Expr[] }",
    abs: "{ abs: Expr }",
    clamp: "{ clamp: [valueExpr, minExpr, maxExpr] }",
    lerp: "{ lerp: [aExpr, bExpr, tExpr] }",
    interpolate: "{ interpolate: [xExpr, x0Expr, x1Expr, y0Expr, y1Expr] }",
};

const CONFIG_OP_KEYS: Readonly<Record<string, readonly string[]>> = {
    length: ["value", "min", "max"],
    formatNumber: ["value", "decimals", "grouping"],
    formatCurrency: ["value", "currency", "decimals", "grouping"],
    formatDate: ["value", "format"],
    pluralize: ["value", "forms"],
};

const KNOWN_OPS = new Set<string>(EXPR_OPS);

/** Referencias `ref` del AST — para validar contra signals declaradas. */
export function collectRefs(e: unknown): string[] {
    const out: string[] = [];
    const count = { n: 0 };
    walkExpr(e, 0, count, (x) => {
        const r = (x as { ref?: unknown }).ref;
        if (typeof r === "string") out.push(r);
    });
    return out;
}

export function validateExpr(e: unknown, nodeId?: string): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const count = { n: 0 };
    walkExpr(e, 0, count, (x) => {
        const o = x as Record<string, unknown>;
        const keys = Object.keys(o);
        const known = keys.filter((k) => KNOWN_OPS.has(k));
        if (known.length === 0) {
            diags.push(diagnostic("sdui.expr.op", "schema", "error",
                `objeto sin op conocida (${keys.join(",") || "vacío"})`,
                { nodeId, hint: "ops: " + [...KNOWN_OPS].join(" ") }));
            return;
        }
        const k = known[0];
        const v = o[k];
        if (k === "ref" && typeof v !== "string") {
            diags.push(diagnostic("sdui.expr.ref", "schema", "error",
                "`ref` exige string", { nodeId, actual: typeof v }));
        }
        if (["eq", "neq", "lt", "lte", "gt", "gte", "sub", "div", "mod",
            "get", "includes"]
            .includes(k) && (!Array.isArray(v) || v.length !== 2)) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                `\`${k}\` exige par [a,b]`, { nodeId }));
        }
        if (k === "if" && (!Array.isArray(v) || v.length !== 3)) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`if` exige [cond, then, else]", { nodeId }));
        }
        if (["clamp", "lerp"].includes(k) &&
            (!Array.isArray(v) || v.length !== 3)) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                `\`${k}\` exige triple [a,b,c]`, { nodeId }));
        }
        if (k === "interpolate" && (!Array.isArray(v) || v.length !== 5)) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`interpolate` exige [x,x0,x1,y0,y1]", { nodeId }));
        }
        if (k === "regex" &&
            (!Array.isArray(v) || v.length !== 2 ||
                typeof v[1] !== "string")) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`regex` exige [valor, patrón:string]", { nodeId }));
        }
        if (k === "length" &&
            (v === null || typeof v !== "object" ||
                !("value" in (v as object)))) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`length` exige {value,min?,max?}", { nodeId }));
        }
        if (["formatNumber", "formatCurrency", "formatDate", "pluralize"]
            .includes(k) && (v === null || typeof v !== "object" ||
                !("value" in (v as object)))) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                `\`${k}\` exige {value,…}`, { nodeId }));
        }
        if (k === "formatCurrency" &&
            (v === null || typeof v !== "object" ||
                typeof (v as { currency?: unknown }).currency !== "string")) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`formatCurrency` exige currency:string", { nodeId }));
        }
        if (k === "formatDate" &&
            (v === null || typeof v !== "object" ||
                typeof (v as { format?: unknown }).format !== "string")) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`formatDate` exige format:string", { nodeId }));
        }
        if (k === "pluralize" &&
            (v === null || typeof v !== "object" ||
                (v as { forms?: unknown }).forms === null ||
                typeof (v as { forms?: unknown }).forms !== "object")) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                "`pluralize` exige forms:objeto", { nodeId }));
        }
        if (k in CONFIG_OP_KEYS && v !== null && typeof v === "object" && !Array.isArray(v)) {
            const allowed = CONFIG_OP_KEYS[k];
            for (const optKey of Object.keys(v as object)) {
                if (!allowed.includes(optKey)) {
                    diags.push(diagnostic(
                        "sdui.expr.option", "schema", "warn",
                        `opción desconocida en \`${k}\`: "${optKey}" — ignorada`,
                        {
                            nodeId,
                            expected: allowed.join(","),
                            hint: `forma: ${EXPR_SIGNATURES[k as (typeof EXPR_OPS)[number]]}`,
                        },
                    ));
                }
            }
        }
        if (["and", "or", "add", "mul", "concat", "arrayConcat",
            "min", "max"].includes(k) && !Array.isArray(v)) {
            diags.push(diagnostic("sdui.expr.arity", "schema", "error",
                `\`${k}\` exige array`, { nodeId }));
        }
    });
    if (count.n > EXPR_MAX_NODES) {
        diags.push(diagnostic("sdui.expr.size", "schema", "error",
            `AST de ${count.n} nodos excede ${EXPR_MAX_NODES}`,
            { nodeId }));
    }
    const depth = { max: 0 };
    const measure = (e: unknown, d: number): void => {
        if (e === null || typeof e !== "object" || Array.isArray(e)) return;
        const o = e as Record<string, unknown>;
        depth.max = Math.max(depth.max, d);
        if ("lit" in o) return;
        for (const v of Object.values(o)) {
            if (Array.isArray(v)) {
                for (const x of v) measure(x, d + 1);
            } else {
                measure(v, d + 1);
            }
        }
    };
    measure(e, 0);
    if (depth.max > EXPR_MAX_DEPTH) {
        diags.push(diagnostic("sdui.expr.depth", "schema", "error",
            `AST de profundidad ${depth.max} excede ${EXPR_MAX_DEPTH}`,
            { nodeId }));
    }
    return diags;
}
