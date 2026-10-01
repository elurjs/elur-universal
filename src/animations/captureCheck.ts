// ADR-0025 §capturas — validación de capturas del worklet (B3).
// El contrato exige captura EXPLÍCITA: el src solo puede tocar las
// signals declaradas en `signals:{}` — nada de closure implícita
// (Reanimated la sufre como clase histórica de bugs: un worklet que
// lee una variable del scope que el contexto remoto no tiene).
//
// Validador DOM-free sin AST: el src serializable (fn.toString()) se
// escanea por identificadores `X.value` — la superficie real de las
// signals. Los identificadores declarados dentro del cuerpo (params,
// var/let/const, function) se excluyen: una var local con `.value`
// no es una captura.
//
// Se invoca en worklet() (momento de creación = "build" del objeto) y
// en toWorkletSpec() (último punto antes del wire) — el mismo scanner
// corre idéntico en V8/QuickJS/Hermes.
//
// Limitación de motor: Hermes no conserva la fuente de las funciones
// (fn.toString() → "{ [bytecode] }"), así que el diagnóstico queda
// inerte allí — no hay src que auditar. Es coherente con el contrato:
// el bridge Hermes no declara uiWorklet y el src nunca se serializa.
//
// La línea autoritativa es el linter de build (ADR-0090): análisis de
// scope real sobre el AST en gen-worklet-src.mjs — este scanner runtime
// queda como red secundaria para dev/tests/paths sin toolchain.

export type CaptureViolation = {
    /** Nombres usados como `X.value` en el src sin estar declarados. */
    missing: string[];
};

/** Diagnóstico por consola — `console.warn` no existe en el contexto
 *  embebido QuickJS (solo console.log): caería con TypeError y rompería
 *  la creación del worklet. DOM-free: ninguna de las dos es obligatoria. */
export function emitCaptureWarning(msg: string): void {
    const c = console as unknown as {
        warn?: (m: string) => void;
        log?: (m: string) => void;
    };
    if (typeof c.warn === "function") c.warn(msg);
    else if (typeof c.log === "function") c.log(msg);
}

const HEAD_RE = /^[^(]*\(([^)]*)\)/;
const DECL_RE = /\b(?:var|let|const|function)\s+([A-Za-z_$][\w$]*)/g;
const USE_RE = /\b([A-Za-z_$][\w$]*)\s*\.\s*value\b/g;

export function validateWorkletSrc(
    src: string,
    declared: string[],
): CaptureViolation {
    const locals = new Set<string>();
    const head = HEAD_RE.exec(src);
    if (head) {
        for (const p of head[1].split(",")) {
            const n = p.trim();
            if (n) locals.add(n);
        }
    }
    DECL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DECL_RE.exec(src))) locals.add(m[1]);
    const missing: string[] = [];
    USE_RE.lastIndex = 0;
    while ((m = USE_RE.exec(src))) {
        const name = m[1];
        // `x.name.value` — `name` es propiedad de un miembro, no un
        // identificador libre (típico de signals anidadas en items
        // ligados por un local: `it.likes.value`).
        if (m.index > 0 && src[m.index - 1] === ".") continue;
        if (!locals.has(name) && !declared.includes(name) && !missing.includes(name)) {
            missing.push(name);
        }
    }
    return { missing };
}
