// test-ui-array-quickjs.js
// QuickJS/Hermes parity: ${array} en posición de hijo — el patrón
// items.map(...) => ui`` / IRNode. DOM-free: inspecciona el IR resultante.
//
// Corre con: qjs --std -I elurSignals.js -I elurUi.js tests/parity/ui-array.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var rows = [0, 1, 2].map(function (i) {
    return ui(["<row><text>fila ", "</text></row>"], i);
});

var result = ui(["<column>", "<text>fin</text></column>"], rows);
var kids = result.document.root.children;
assert(kids.length === 4, "column tiene 3 rows interpoladas + text, got " + kids.length);
assert(kids[0].type === "row" && kids[1].type === "row" && kids[2].type === "row",
    "los 3 primeros hijos son row");
assert(kids[3].type === "text", "último hijo es text");

// array mixto: UIResult + IRNode plano (p.ej. repeat())
var extra = { type: "row", id: "extra" };
var mixed = ui(["<column>", "</column>"], [ui(["<text>a</text>"], []), extra, ui(["<text>b</text>"], [])]);
assert(mixed.document.root.children.length === 3, "array mixto → 3 hijos");
assert(mixed.document.root.children[1].id === "extra", "IRNode conserva id");

// ADR-0037: repeat() emite renderItem = id serializable; el closure vive
// en result.factories — JSON round-trip conserva la referencia.
var items = signal([{ id: "a" }]);
var rep = ui(["<column>", "</column>"], [repeat({
    items: items,
    key: function (it) { return it.id; },
    render: function (it) { return ui(["<row><text>x</text></row>"], []); },
})]);
var repList = rep.document.root.children[0];
assert(repList.type === "list", "repeat produce nodo list");
assert(typeof repList.list.renderItem === "string",
    "renderItem es id serializable (no función), got " + typeof repList.list.renderItem);
assert(typeof rep.factories[repList.list.renderItem] === "function",
    "factory registrada en result.factories por id");
var roundTrip = JSON.parse(JSON.stringify(rep.document));
assert(roundTrip.root.children[0].list.renderItem === repList.list.renderItem,
    "round-trip JSON conserva renderItem (IR serializable)");

// Regresión (commit b9a6236): un ui`` anidado con varios hijos raíz
// conserva TODOS — la columna sintética pasa a ser root del fragmento
// (antes document.root = children[0] y el resto se descartaba).
var frag = ui(["<image src=\"x\" /><text>primero</text><text>segundo</text>"], []);
var host = ui(["<column id=\"root\">", "</column>"], [frag]);
var nested = host.document.root.children[0];
assert(nested.type === "column",
    "fragmento multi-raíz monta la columna sintética, got " + nested.type);
assert(nested.children.length === 3,
    "los 3 hijos raíz sobreviven, got " + nested.children.length);
assert(nested.children[0].type === "image" &&
    nested.children[1].type === "text" &&
    nested.children[2].type === "text",
    "orden conservado: " +
    nested.children.map(function (c) { return c.type; }).join(","));

console.log("PARITY-END ui-array passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
