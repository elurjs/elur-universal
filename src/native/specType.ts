// Parser del DSL cerrado de tipos del def (spec §6.2, ADR-0081) — DOM-free.
//
// Las type-strings son la ÚNICA notación de tipos del def (`Record<string,
// string>` en input/output/props). Gramática:
//
//   type      := union suffix*
//   suffix    := "?" | "[]"                    — se pliega de fuera a dentro:
//                                              "number?[]" = array de number opcional,
//                                              "number[]?" = array opcional de number
//   union     := literal ("|" literal)*        → unión literal
//              | literal ("|" literal)* "|" "null" → unión literal nullable
//              | term ("|" "null")?            → término [nullable]
//   term      := primitive | literal | "null" | ident
//   primitive := "string" | "number" | "boolean" | "bytes"
//   literal   := "'" [^']* "'"
//   ident     := [A-Za-z_$][A-Za-z0-9_$]*
//
// Semántica:
// - `ident` es una referencia nombrada: si existe en `def.types` es un
//   struct declarado; si no, es una REFERENCIA OPACA — payload JSON que el
//   módulo trata como blob sin estructura proyectada (p.ej. "StateSnapshot"
//   en state.ts: el módulo de persistencia lo almacena/devuelve opaco).
//   El codegen proyecta struct → tipo nombrado, opaca → unknown/JSONObject.
// - `null` solo es legal como término de unión (T|null → nullable); un `?`
//   de sufijo marca OPCIONAL (campo ausente) — no son lo mismo y se
//   proyectan distinto (k?: T vs T | null).
// - `bytes` declara referencia a recurso (uri/handleId — D-K §4.1), nunca
//   base64 inline; el codegen la proyecta como { uri: string }.
// - "Uniones literales" es literal: mezclar un término no-literal con "|"
//   distinto de `null` es error de spec — fail-loud en defineNativeModule.

export type SpecPrimitive = "string" | "number" | "boolean" | "bytes";

/** AST del type-string. `optional`/`nullable` solo son significativos en el
 *  nodo externo; en `array.element` describen el elemento. */
export type SpecType =
    | { kind: "primitive"; name: SpecPrimitive; optional: boolean; nullable: boolean }
    | { kind: "literal"; values: string[]; optional: boolean; nullable: boolean }
    | { kind: "array"; element: SpecType; optional: boolean; nullable: boolean }
    | { kind: "ref"; name: string; optional: boolean; nullable: boolean };

const PRIMS: Record<string, boolean> = {
    string: true, number: true, boolean: true, bytes: true,
};
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function bad(src: string, why: string): Error {
    return new Error("[native] type-string '" + src + "': " + why);
}

/** Divide en términos por "|" respetando comillas simples (los literales
 *  pueden contener "|"). */
function splitUnion(s: string, src: string): string[] {
    const parts: string[] = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < s.length; i++) {
        const c = s.charAt(i);
        if (c === "'") inQ = !inQ;
        if (c === "|" && !inQ) {
            parts.push(cur);
            cur = "";
        } else {
            cur += c;
        }
    }
    if (inQ) throw bad(src, "literal sin cerrar");
    parts.push(cur);
    return parts;
}

function parseUnion(s: string, src: string): SpecType {
    const lits: string[] = [];
    let word: string | null = null;
    let words = 0;
    let nullable = false;
    const parts = splitUnion(s, src);
    for (const raw of parts) {
        const p = raw.trim();
        if (!p) throw bad(src, "término vacío en la unión");
        if (p === "null") { nullable = true; continue; }
        if (p.length > 1 && p.charAt(0) === "'" && p.charAt(p.length - 1) === "'") {
            const inner = p.slice(1, -1);
            if (inner.indexOf("'") >= 0) {
                throw bad(src, "literal con comilla interna sin escapar");
            }
            lits.push(inner);
            continue;
        }
        if (!IDENT_RE.test(p)) throw bad(src, "término inválido '" + p + "'");
        word = p;
        words++;
    }
    // El DSL es cerrado (§6.2): uniones solo de literales, o T|null.
    if (words > 0 && lits.length > 0) {
        throw bad(src, "unión mixta palabra|literal — solo uniones literales o T|null");
    }
    if (words > 1) {
        throw bad(src, "unión de no-literales — solo uniones literales o T|null");
    }
    if (lits.length > 0) {
        return { kind: "literal", values: lits, optional: false, nullable };
    }
    if (word === null) {
        throw bad(src, nullable
            ? "'null' solo es legal en unión T|null"
            : "unión vacía");
    }
    if (PRIMS[word]) {
        return {
            kind: "primitive",
            name: word as SpecPrimitive,
            optional: false,
            nullable,
        };
    }
    return { kind: "ref", name: word, optional: false, nullable };
}

/** Parsea una type-string del DSL cerrado. Fall-loud: lanza Error con el
 *  motivo. `optional`/`nullable` describen el nodo externo. */
export function parseSpecType(src: string): SpecType {
    if (typeof src !== "string") {
        throw new Error("[native] type-string no es string: " + typeof src);
    }
    const s = src.replace(/\s+$/, "");
    // Suffixes desde el final: cada "?" marca optional del nodo actual,
    // cada "[]" envuelve el resto en un array. "'x?'" nunca colisiona: una
    // string terminada en comilla no acaba en "?" ni "]".
    if (s.length > 1 && s.charAt(s.length - 1) === "?") {
        const inner = parseUnionOrPeel(s.slice(0, -1), src);
        inner.optional = true;
        return inner;
    }
    if (s.length > 2 && s.slice(-2) === "[]") {
        const el = parseUnionOrPeel(s.slice(0, -2), src);
        return { kind: "array", element: el, optional: false, nullable: false };
    }
    return parseUnion(s, src);
}

// Tras consumir un sufijo el resto puede llevar más sufijos ("number[]?[]").
function parseUnionOrPeel(s: string, src: string): SpecType {
    const t = s.replace(/\s+$/, "");
    if (!t) throw bad(src, "tipo base vacío antes del sufijo");
    return parseSpecType(t);
}

/** Forma canónica — round-trip estable para tests y mensajes de deriva. */
export function specTypeToString(t: SpecType): string {
    let base: string;
    switch (t.kind) {
        case "primitive": base = t.name; break;
        case "literal":
            base = t.values.map((v) => "'" + v + "'").join("|");
            break;
        case "ref": base = t.name; break;
        case "array":
            base = specTypeToString(t.element) + "[]";
            break;
    }
    if (t.kind !== "array" && t.nullable) base += "|null";
    return base + (t.optional ? "?" : "");
}
