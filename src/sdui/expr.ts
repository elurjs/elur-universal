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
    | { if: [Expr, Expr, Expr] }
    | { get: [Expr, string | number] }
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

function truthy(v: unknown): boolean {
    return v !== null && v !== undefined && v !== false && v !== 0 && v !== "";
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

export function evalExpr(e: Expr | unknown, read: ExprRead): unknown {
    try {
        return evalInner(e, read, 0);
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
    if ("if" in o) {
        const t = o["if"];
        if (!Array.isArray(t) || t.length !== 3) return null;
        return truthy(evalInner(t[0], read, d))
            ? evalInner(t[1], read, d)
            : evalInner(t[2], read, d);
    }
    if ("get" in o) {
        const t = o.get;
        if (!Array.isArray(t) || t.length !== 2) return null;
        const key = t[1];
        if (typeof key !== "string" && typeof key !== "number") return null;
        const obj = evalInner(t[0], read, d);
        if (obj === null || typeof obj !== "object") return null;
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
    for (const v of Object.values(o)) {
        if (Array.isArray(v)) {
            for (const x of v) walkExpr(x, depth + 1, count, visit);
        } else {
            walkExpr(v, depth + 1, count, visit);
        }
    }
}

const KNOWN_OPS = new Set([
    "lit", "ref", "not", "and", "or", "eq", "neq",
    "lt", "lte", "gt", "gte", "add", "sub", "mul", "div", "mod",
    "concat", "if", "get", "len",
    "min", "max", "abs", "clamp", "lerp", "interpolate",
]);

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
        if (["eq", "neq", "lt", "lte", "gt", "gte", "sub", "div", "mod", "get"]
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
        if (["and", "or", "add", "mul", "concat", "min", "max"].includes(k) &&
            !Array.isArray(v)) {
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
