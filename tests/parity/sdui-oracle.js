// tests/parity/sdui-oracle.js — oráculo de layout SDUI (ADR-0182 P2).
// Las partes DOM-free del carril: irToOracleInput (IR → entrada del
// yoga_oracle host-side), parseOracleRects y las reglas layout/a11y.
// El binario Yoga lo invoca el CLI (sdui render/inspect); aquí se
// certifica la conversión y las reglas en los motores embebidos.

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; }
    else { failed++; console.log("FAIL: " + msg); }
}

var input = irToOracleInput({
    type: "column", id: "r",
    style: { gap: 8, padding: 16, width: 390 },
    children: [
        { type: "text", id: "t", text: "hola", style: { fontSize: 20 } },
        {
            type: "button", id: "b", style: { height: 30 },
            events: { tap: { handler: "go" } },
            children: [{ type: "text", text: "ok" }],
        },
    ],
}, {}, { w: 390, h: 844 });

assert(input.lines[0].indexOf("node r - ") === 0, "root line");
assert(input.lines[0].indexOf("gap=8") > 0, "prop gap=8 en línea");
assert(input.lines[1].indexOf("measure=") > 0, "text lleva measure estimada");
assert(input.lines[2].indexOf("node b r") === 0, "button nodo");
assert(input.nodes[1].est === true, "text marcado est");
assert(input.nodes[1].fontSize === 20, "fontSize efectivo registrado");
assert(input.nodes[2].interactive === true, "button con events → interactive");

// bindings resueltos al valor vigente
var b = irToOracleInput({
    type: "column",
    style: { width: { kind: "signal", signal: "w" } },
    children: [{
        type: "text",
        text: { binding: { kind: "signal", signal: "s" }, initial: "?" },
    }],
}, { w: { value: 120 }, s: { value: "din" } }, { w: 390, h: 844 });
assert(b.lines[0].indexOf("width=120") > 0, "binding style → valor");
assert(b.nodes[1].text === "din", "binding text → valor");

// binding a signal ausente → info
var miss = irToOracleInput({
    type: "column",
    style: { width: { kind: "signal", signal: "x" } },
}, {}, { w: 100, h: 100 });
assert(miss.diags.some(function (d) {
    return d.rule === "sdui.oracle.binding";
}), "binding ausente → sdui.oracle.binding");

// fontSize heredado (ADR-0127) en la estimación
var inh = irToOracleInput({
    type: "column", style: { fontSize: 24 },
    children: [{ type: "text", id: "t", text: "abc" }],
}, {}, { w: 390, h: 844 });
assert(inh.nodes[1].fontSize === 24, "fontSize hereda al estimar");

// parse de la salida del binario
var rects = parseOracleRects("r 0.00 0.00 390.00 844.00\nt 16.00 16.00 50.25 20.00\n");
assert(rects.t.w === 50.25 && rects.t.y === 16, "parseOracleRects");

// reglas de layout
var over = layoutRules(
    [{ id: "x", type: "column", parent: null, interactive: false, accessible: true }],
    { x: { x: 0, y: 0, w: 500, h: 20 } }, { w: 390, h: 844 });
assert(over.some(function (d) {
    return d.rule === "sdui.layout.overflow" && d.severity === "error";
}), "overflow → error");

var overlap = layoutRules(
    [
        { id: "p", type: "column", parent: null, interactive: false, accessible: true },
        { id: "a", type: "text", parent: "p", interactive: false, accessible: true },
        { id: "b", type: "text", parent: "p", interactive: false, accessible: true },
    ],
    {
        p: { x: 0, y: 0, w: 390, h: 844 },
        a: { x: 0, y: 0, w: 100, h: 20 },
        b: { x: 0, y: 0, w: 100, h: 20 },
    }, { w: 390, h: 844 });
assert(overlap.some(function (d) {
    return d.rule === "sdui.layout.overlap";
}), "hermanos solapados → warn");

// reglas a11y — texto descendiente da nombre accesible
var named = a11yRules(
    [
        { id: "b", type: "button", parent: "p", interactive: true, accessible: true },
        { id: "t", type: "text", parent: "b", interactive: false, accessible: true, text: "ok" },
    ],
    {
        b: { x: 0, y: 0, w: 100, h: 48 },
        t: { x: 0, y: 0, w: 20, h: 20 },
    });
assert(!named.some(function (d) { return d.rule === "sdui.a11y.label"; }),
    "texto descendiente → sin a11y.label");

var touch = a11yRules(
    [{ id: "b", type: "button", parent: "p", interactive: true, accessible: true, label: "x" }],
    { b: { x: 0, y: 0, w: 30, h: 30 } });
assert(touch.length === 1 && touch[0].rule === "sdui.a11y.touch-target",
    "30×30 → touch-target warn");

console.log("PARITY-END sdui-oracle passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error(failed + " asserts fallaron");
