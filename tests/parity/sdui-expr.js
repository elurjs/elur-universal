// test-sdui-expr-quickjs.js
// QuickJS/Hermes parity: expression-AST SDUI (ADR-0182) — evalExpr total
// y determinista (nunca lanza), validateExpr estático, collectRefs.
// DOM-free.
//
// Corre con: qjs --std -I elurSignals.js -I elurSdui.js tests/parity/sdui-expr.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var s = signal(7);
var read = function (n) { return n === "a" ? s.value : null; };

assert(evalExpr(42, read) === 42, "literal pasa");
assert(evalExpr({ ref: "a" }, read) === 7, "ref lee signal");
assert(evalExpr({ ref: "x" }, read) === null, "ref desconocida → null");
assert(evalExpr({ not: { ref: "a" } }, read) === false, "not");
assert(evalExpr({ and: [{ eq: [{ ref: "a" }, 7] }, { lit: true }] }, read) === true, "and");
assert(evalExpr({ or: [{ lit: false }, { ref: "a" }] }, read) === true, "or");
assert(evalExpr({ lt: [{ ref: "a" }, 10] }, read) === true, "lt");
assert(evalExpr({ add: [{ ref: "a" }, 1, 2] }, read) === 10, "add");
assert(evalExpr({ div: [{ ref: "a" }, 0] }, read) === null, "div/0 → null (total)");
assert(evalExpr({ concat: ["v=", { ref: "a" }] }, read) === "v=7", "concat");
assert(evalExpr({ if: [{ eq: [{ ref: "a" }, 7] }, "si", "no"] }, read) === "si", "if");
assert(evalExpr({ get: [{ lit: { x: 3 } }, "x"] }, read) === 3, "get");
assert(evalExpr({ get: [{ lit: ["a", "b", "c", "d", "e", "f", "g", "h"] }, { ref: "a" }] }, read) === "h", "get con índice dinámico Expr (ADR-0226)");
assert(evalExpr({ get: [{ lit: { k7: 99 } }, { concat: ["k", { ref: "a" }] }] }, read) === 99, "get con clave dinámica Expr (ADR-0226)");
assert(evalExpr({ get: [{ lit: {} }, "constructor"] }, read) === null, "get bloquea prototipo");
assert(evalExpr({ len: [1, 2, 3] }, read) === null, "len de literal array → null");
assert(evalExpr({ len: { lit: [1, 2, 3] } }, read) === 3, "len de lit array");
assert(evalExpr({ "nope": 1 }, read) === null, "op desconocida → null");

// profundidad: validateExpr reporta + evalExpr corta a null
var deep = { lit: 1 };
for (var i = 0; i < 30; i++) { deep = { not: deep }; }
var diags = validateExpr(deep);
var hasDepth = diags.some(function (d) { return d.rule === "sdui.expr.depth"; });
assert(hasDepth, "validateExpr reporta profundidad");
assert(evalExpr(deep, read) === null, "evalExpr corta a null (no true por not(null))");

var refs = collectRefs({ and: [{ ref: "a" }, { not: { ref: "b" } }, { lit: { ref: "x" } }] });
assert(refs.length === 2, "collectRefs ignora lit (esperadas a,b — tiene " + refs.join(",") + ")");

console.log("PARITY-END sdui-expr passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
