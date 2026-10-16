// @vitest-environment node
// ADR-0188 §2.2 — doble oráculo del form-checker de worklets.
// `isWorkletSrcLiteral` es un parser manual ~60 líneas; un falso
// positivo es ejecución de código del firmante en el materializador
// (la cola coma `x => x, efecto()` corría el efecto al evaluar). El
// oráculo independiente es @babel/parser: el src se parsea como
// expresión parenthesizada — solo cuenta "literal puro" si el programa
// es una única ExpressionStatement de Function/ArrowFunctionExpression.
//
// Dirección del invariante: accept ⇒ babel confirma literal puro.
// reject ⇒ nada que afirmar (fail-closed: puede falso-rechazar literales
// válidos — regex con `,` en su interior, por ejemplo — sin riesgo).
// El fuzz busca falsos-acepta, nunca falsos-rechaza.

import { describe, it, expect } from "vitest";
import { parse } from "@babel/parser";
import fc from "fast-check";
import { isWorkletSrcLiteral } from "../../src/sdui/worklets";

/** Oráculo B — tres estados sobre `(src)`:
 *   "literal"  → ExpressionStatement único de Function/ArrowExpr,
 *   "otro"     → parsea pero no es literal puro (¡la divergencia
 *                peligrosa! el wrapper `return (src)` ejecutaría lo
 *                que no sea el literal — colas coma/operador),
 *   "sinto"    → ni parsea (el eval downstream lanza SyntaxError →
 *                rechazo neto — aceptarlo es holgura, no hueco). */
function babelVerdict(src: string): "literal" | "otro" | "sint" {
    try {
        const ast = parse(`(${src})`, { allowAwaitOutsideFunction: true });
        const body = ast.program.body;
        if (body.length !== 1 || body[0].type !== "ExpressionStatement") {
            return "otro";
        }
        const e = (body[0] as { expression: { type: string } }).expression;
        return e.type === "FunctionExpression" ||
            e.type === "ArrowFunctionExpression" ? "literal" : "otro";
    } catch {
        return "sint";
    }
}

describe("sdui worklet form — oráculo doble (ADR-0188 §2.2)", () => {
    it("sanidad del oráculo B: formas canónicas", () => {
        expect(babelVerdict("function(t){ return t }")).toBe("literal");
        expect(babelVerdict("async function f(t){ return t }"))
            .toBe("literal");
        expect(babelVerdict("(a,b) => a+b")).toBe("literal");
        expect(babelVerdict("x => x")).toBe("literal");
        expect(babelVerdict("x => x, fetch('e')")).toBe("otro");
        // babel rechaza cualquier tail tras un arrow de cuerpo bloque
        // — más cerrado que nuestro scanBlock+ws ("sint" = safe bucket)
        expect(babelVerdict("x => {} + f()")).toBe("sint");
        expect(babelVerdict("(function(){})()")).toBe("otro");
        expect(babelVerdict("asyncfunction(){}")).toBe("sint");
    });

    it("corpus congelado: ambos oráculos coinciden", () => {
        // Mismo corpus que tests/parity/sdui-security.js — el par
        // (src, esperado) se conserva congelado entre las dos lanes.
        const corpus: [string, boolean][] = [
            ["function(t){ return t }", true],
            ["async function f(t){ return t }", true],
            ["(t, s) => t", true],
            ["t => t", true],
            ["x => x, fetch('e')", false],
            ["x => x; fetch('e')", false],
            ["(a,b) => a+b, (function(){})()", false],
            ["x => x, (0).x", false],
            ["asyncfunction(){}", false],
            ["functionx(){}", false],
            ["asyncfn => 1", true],
            ["x => f(a, b)", true],
            ["x => ({a: 1, b: 2})", true],
            ["x => 'a,b;c'", true],
            ["x => { let y = 1; y += x; return y }", true],
            ["x => x // comentario ; , ", false],  // // a EOL → reject
            ["x => x /* , ; */", true],
            ["x => x /* sin cerrar , ", false],
            ["x => /[,;]/.test(x)", true],    // [ ] del regex = profundidad
            ["x => /a,b/", false],            // regex con , a tope →
            // falso-reject documentado
            ["x => {} + f()", false],         // tail-operador tras bloque
            ["x => {} x", false],
            ["x => {} instanceof X", false],
            ["return=>x", false],             // keyword como param
            ["function=>x", false],
            ["x => ({})", true],
            ["x => {}", true],
            ["(a => b) => c", false],
            ["x =>", false],
            ["function f(a,b){ return a+b }", true],
            ["function f(){ return ','; }", true],
            ["(function(){})()", false],
            ["function(){} , x", false],
            ["function(){}; while(1){}", false],
            ["((a)=>1)(x)", false],
        ];
        const divergencias: string[] = [];
        for (const [src, want] of corpus) {
            const ours = isWorkletSrcLiteral(src);
            if (ours !== want) {
                divergencias.push(
                    `${JSON.stringify(src)}: ours=${ours} want=${want}`);
            }
            // accept ⇒ babel dice "literal" o no parsea ("otro" es el
            // hueco: expresión con efectos colada como literal)
            if (ours && babelVerdict(src) === "otro") {
                divergencias.push(
                    `${JSON.stringify(src)}: FALSO-ACEPTA vs babel`);
            }
        }
        expect(divergencias).toEqual([]);
    });

    it("fuzz: nunca lanza y accept ⇒ literal puro según babel", () => {
        // Alfabeto sesgado hacia la estructura del checker: keywords,
        // delimitadores, comas/puntos y coma, quotes, dobles símbolos.
        const atom = fc.constantFrom(
            "function", "async", "=>", "(", ")", "{", "}", "[", "]",
            ",", ";", "'", '"', "`", "x", "t", "f", "a", "=", "*",
            "0", " ", "\n", "//", "/*", "*/", "/", "\\", ".", "...",
            "return", "while", "asyncfunction", "functionx",
        );
        const src = fc.array(atom, { minLength: 1, maxLength: 24 })
            .map((xs) => xs.join(""));
        let accepts = 0;
        fc.assert(
            fc.property(src, (s) => {
                let ours: boolean;
                try {
                    ours = isWorkletSrcLiteral(s);
                } catch (e) {
                    throw new Error(`lanzó: ${JSON.stringify(s)} → ${e}`);
                }
                if (ours) {
                    accepts++;
                    if (babelVerdict(s) === "otro") {
                        throw new Error(
                            `FALSO-ACEPTA: ${JSON.stringify(s)}`);
                    }
                }
                return true;
            }),
            { numRuns: 20000 },
        );
        // El fuzzer debe producir aceptas (si no, el test es vacío):
        expect(accepts).toBeGreaterThan(0);
    });

    it("fuzz de mutaciones sobre semillas válidas", () => {
        const seeds = [
            "function(t){ return t }",
            "(a, b) => a + b",
            "x => x",
            "async function f(t){ t }",
        ];
        const splice = fc.tuple(
            fc.constantFrom(...seeds),
            fc.integer({ min: 0, max: 30 }),
            fc.constantFrom(
                ",", ";", "()", "{}", "=>", "evil()", " function(){}",
                " , ", "'x'", "/*x*/", "//", ")", "(", "=", "`",
            ),
        ).map(([s, at, ins]) =>
            s.slice(0, at % (s.length + 1)) + ins +
            s.slice(at % (s.length + 1))
        );
        fc.assert(
            fc.property(splice, (s) => {
                let ours: boolean;
                try {
                    ours = isWorkletSrcLiteral(s);
                } catch (e) {
                    throw new Error(`lanzó: ${JSON.stringify(s)} → ${e}`);
                }
                if (ours && babelVerdict(s) === "otro") {
                    throw new Error(
                        `FALSO-ACEPTA: ${JSON.stringify(s)}`);
                }
                return true;
            }),
            { numRuns: 20000 },
        );
    });
});
