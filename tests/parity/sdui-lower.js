// test-sdui-lower-quickjs.js
// QuickJS/Hermes parity: lowering SDUI → IRDocument (ADR-0182) — when
// baja a display ligado a computed derivado; mount por createReconciler;
// toggle de signal → update-style display. DOM-free: collecta ops.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-lower.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

function lastDisplays(ops) {
    var last = {};
    ops.forEach(function (o) {
        if (o.op === "update-style" && o.style && o.style.display !== undefined) {
            last[o.id] = o.style.display;
        }
    });
    var out = [];
    for (var k in last) out.push(last[k]);
    return out;
}

var env = {
    sdui: SDUI_VERSION,
    signals: { granted: false },
    doc: {
        root: {
            type: "column",
            children: [
                {
                    when: { not: { ref: "granted" } },
                    then: { type: "button", props: { label: "Ubicación" } },
                },
                {
                    when: { ref: "granted" },
                    then: { type: "text", text: { expr: { concat: ["ok:", { ref: "granted" }] } } },
                },
            ],
        },
    },
};

var v = validateEnvelope(env);
assert(v.ok === true, "envelope válido (diags=" + JSON.stringify(v.diagnostics) + ")");

var mounted = mountEnvelope(env, {});
assert(mounted.document.root.type === "column", "root column tras lower");
assert(mounted.document.root.children.length === 2, "dos ramas montadas");

var ops = [];
createReconciler({
    ir: mounted.document,
    signals: mounted.signals,
    emit: function (op) { ops.push(op); },
});

var d0 = lastDisplays(ops);
assert(d0.join(",") === "flex,none", "mount: granted=false → then visible, segunda oculta (tiene " + d0.join(",") + ")");

mounted.signals.granted.value = true;
flush().then(function () {
    var d1 = lastDisplays(ops);
    assert(d1.join(",") === "none,flex", "toggle granted → ramas invierten (tiene " + d1.join(",") + ")");
    var dels = ops.filter(function (o) { return o.op === "delete-node"; });
    assert(dels.length === 0, "ocultar no destruye nodos");

    // versión distinta → rechazo estricto
    var threw = false;
    try { mountEnvelope({ sdui: 999, doc: { root: { type: "text" } } }, {}); }
    catch (e) { threw = true; }
    assert(threw, "sdui mismatch → throw antes del reconciler");

    console.log("PARITY-END sdui-lower passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
});
