// test-sdui-downlevel-quickjs.js
// QuickJS/Hermes parity: downlevelers de IR (ADR-0182 §P1) — el bake
// 10→9 de ADR-0127 (herencia tipográfica + shorthand flex) es exacto:
// el binding heredado se copia como valor propio y el descendiente se
// suscribe a la misma signal. DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// identidad: target = IR_VERSION
var doc0 = { irVersion: 10, root: { type: "text", text: "h" } };
var r0 = downlevelDocument(doc0, 10);
assert(r0.document === doc0, "identidad cuando target=vigente");
assert(r0.diagnostics.length === 0, "identidad sin diagnósticos");

// target futuro → error
var rF = downlevelDocument(doc0, 11);
assert(rF.document === null, "futuro → null");
assert(rF.diagnostics[0].rule === "sdui.downlevel.version",
    "error sdui.downlevel.version");

// target bajo el piso → version
var rM = downlevelDocument(doc0, 0);
assert(rM.document === null, "ir=0 bajo el piso → null");
assert(rM.diagnostics.some(function (d) {
    return d.rule === "sdui.downlevel.version";
}), "error sdui.downlevel.version (ir=0)");

// cadena completa: ir=1 alcanzable sin escalones ausentes
var rDeep = downlevelDocument(doc0, 1);
assert(rDeep.document !== null && rDeep.document.irVersion === 1,
    "cadena completa hasta ir=1");

// escalón 9→8: list.materialization se retira con warn (ADR-0056)
var docMat = {
    irVersion: 10, root: {
        type: "list",
        list: { renderItem: { type: "text", text: "i" }, materialization: "js" },
    }
};
var r8 = downlevelDocument(docMat, 8);
assert(r8.document.root.list.materialization === undefined,
    "materialization retirado en ir=8");
assert(r8.diagnostics.some(function (d) {
    return d.rule === "sdui.downlevel.materialization";
}), "warn sdui.downlevel.materialization");

// escalón 4→3: binding en style → error (ADR-0024)
var docBind = {
    irVersion: 10, root: {
        type: "text", text: "x",
        style: { color: { kind: "signal", signal: "a" } },
    }
};
var r3 = downlevelDocument(docBind, 3);
assert(r3.diagnostics.some(function (d) {
    return d.rule === "sdui.downlevel.styleBinding" && d.severity === "error";
}), "error sdui.downlevel.styleBinding en ir≤3");

// 10→9: herencia tipográfica horneada
var doc = {
    irVersion: 10,
    root: {
        type: "column",
        style: { color: "red", fontSize: 20 },
        children: [
            { type: "text", text: "a" },
            { type: "button", text: "b", style: { color: "blue" } },
            { type: "row", children: [{ type: "text", text: "c" }] },
        ],
    },
};
var r = downlevelDocument(doc, 9);
assert(r.document.irVersion === 9, "irVersion pasa a 9");
var kids = r.document.root.children;
assert(kids[0].style.color === "red" && kids[0].style.fontSize === 20,
    "text hereda color+fontSize");
assert(kids[1].style.color === "blue" && kids[1].style.fontSize === 20,
    "propio gana por clave, resto heredado");
assert(kids[2].style === undefined, "row no recibe herencia");
assert(kids[2].children[0].style.color === "red",
    "la herencia atraviesa el row");

// binding heredado → se copia como valor propio (suscripción directa)
var bound = { kind: "signal", signal: "accent" };
var docB = {
    irVersion: 10,
    root: {
        type: "column", style: { color: bound },
        children: [{ type: "text", text: "a" }],
    },
};
var rB = downlevelDocument(docB, 9);
assert(rB.document.root.children[0].style.color === bound,
    "binding heredado horneado en el hijo");

// shorthand flex → longhands
var docFlex = {
    irVersion: 10,
    root: {
        type: "column",
        children: [
            { type: "text", text: "a", style: { flex: 2 } },
            { type: "row", style: { flex: 0 } },
        ],
    },
};
var rFx = downlevelDocument(docFlex, 9);
var fk = rFx.document.root.children;
assert(fk[0].style.flexGrow === 2 && fk[0].style.flexShrink === 1 &&
    fk[0].style.flexBasis === 0, "flex:2 → longhands");
assert(fk[1].style.flexGrow === 0 && fk[1].style.flexShrink === 0,
    "flex:0 → grow/shrink 0");

// list.renderItem template hereda el contexto del nodo lista
var docL = {
    irVersion: 10,
    root: {
        type: "list", style: { color: "green" },
        list: { renderItem: { type: "text", text: "i" } },
    },
};
var rL = downlevelDocument(docL, 9);
assert(rL.document.root.list.renderItem.style.color === "green",
    "template hereda contexto de la lista");

// renderItem factory id → warn (closure runtime, no horneable)
var docFac = {
    irVersion: 10,
    root: { type: "list", list: { renderItem: "f7" } },
};
var rFac = downlevelDocument(docFac, 9);
assert(rFac.document !== null, "factory no bloquea el downlevel");
assert(rFac.diagnostics.some(function (d) {
    return d.rule === "sdui.downlevel.factory" && d.severity === "warn";
}), "warn sdui.downlevel.factory");

// serveEnvelope: sdui + ir viejo → static + bake completo
var env = {
    sdui: SDUI_VERSION,
    doc: {
        root: {
            type: "column", style: { color: "red" },
            children: [
                { when: { lit: true }, then: { type: "text", text: "x" } },
            ],
        },
    },
};
var rs = serveEnvelope(env, { platform: "web", ir: 9, sdui: SDUI_VERSION });
assert(rs.mode === "static", "sdui+ir viejo → static, no live");
assert(rs.document.irVersion === 9, "documento servido en ir=9");
assert(rs.document.root.children[0].type === "text" &&
    rs.document.root.children[0].style.color === "red",
    "when evaluado + herencia horneada");

// serveEnvelope: ir futuro → throw sdui.gateway.version
var threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "text" } } },
        { platform: "web", ir: 11 });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.gateway.version";
    });
}
assert(threw === true, "ir futuro → rechazo sdui.gateway.version");

console.log("PARITY-END sdui-downlevel passed=" + passed +
    " failed=" + failed);
