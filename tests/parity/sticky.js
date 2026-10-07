// Parity: prop `sticky` (ADR-0150) — viaja intacta por update-props a
// través del reconciler y el aplicador SSR emite el equivalente CSS
// (position:sticky + top). Mismo contrato en QuickJS-ng y Hermes V1.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSsr.js tests/parity/sticky.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function propsOp(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-props") return ops[i];
    }
    return null;
}

// --- la prop atraviesa el reconciler sin transformación ---
var ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            type: "scroll-view",
            children: [{ type: "column", props: { sticky: 8 },
                children: [{ type: "text", props: {} }] }],
        },
    },
    signals: {},
    handlers: {},
    emit: function (op) { ops.push(op); },
});
var upd = propsOp(ops);
assert(upd !== null && upd.changedProps.sticky === 8,
    "sticky numérico viaja por update-props");

ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            type: "scroll-view",
            children: [{ type: "column", props: { sticky: true },
                children: [{ type: "text", props: {} }] }],
        },
    },
    signals: {},
    handlers: {},
    emit: function (op) { ops.push(op); },
});
upd = propsOp(ops);
assert(upd !== null && upd.changedProps.sticky === true,
    "sticky booleano viaja por update-props");

// --- SSR: serializa position:sticky + top ---
var app = createHtmlApplicator();
app.apply({ op: "create-node", id: 1, type: "scroll-view" });
app.apply({ op: "create-node", id: 2, type: "column" });
app.apply({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
app.apply({ op: "update-props", id: 2, changedProps: { sticky: 4 } });
var html = app.serialize(1);
assert(html.indexOf("position:sticky") !== -1,
    "SSR: position:sticky en el markup");
assert(html.indexOf("top:4px") !== -1, "SSR: top con el umbral en px");

// --- SSR: sticky=false restaura el default ---
var app2 = createHtmlApplicator();
app2.apply({ op: "create-node", id: 1, type: "scroll-view" });
app2.apply({ op: "create-node", id: 2, type: "column" });
app2.apply({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
app2.apply({ op: "update-props", id: 2, changedProps: { sticky: 8 } });
app2.apply({ op: "update-props", id: 2, changedProps: { sticky: false } });
var html2 = app2.serialize(1);
assert(html2.indexOf("position:sticky") === -1,
    "SSR: retirada deja position:relative (sin sticky)");
assert(html2.indexOf("position:relative") !== -1,
    "SSR: retirada restaura relative");
assert(html2.indexOf("top:") === -1, "SSR: retirada elimina top");

// --- SSR: sticky=true → umbral 0 ---
var app3 = createHtmlApplicator();
app3.apply({ op: "create-node", id: 1, type: "scroll-view" });
app3.apply({ op: "create-node", id: 2, type: "column" });
app3.apply({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
app3.apply({ op: "update-props", id: 2, changedProps: { sticky: true } });
assert(app3.serialize(1).indexOf("top:0px") !== -1,
    "SSR: true → top:0px");

console.log("sticky parity: " + passed + " passed, " + failed + " failed");
print("PARITY-END sticky passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("FAILED"); }
