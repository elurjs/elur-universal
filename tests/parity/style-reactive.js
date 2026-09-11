// test-style-reactive-quickjs.js
// QuickJS/Hermes parity: style con binding {kind:"signal"} por clave →
// update-style parcial reactivo (ADR-0024). DOM-free: collecta ops.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurUi.js tests/parity/style-reactive.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

var color = signal("#111");
var result = ui`<text style=${{ color: color, fontSize: 14 }}>hola</text>`;

var ops = [];
createReconciler({
    ir: result.document,
    signals: result.signals,
    emit: function (op) { ops.push(op); },
});

// Mount: update-style con fontSize estático + color resuelto del binding
var styleOps = ops.filter(function (o) { return o.op === "update-style"; });
assert(styleOps.length >= 1, "mount emite update-style");
var merged = {};
styleOps.forEach(function (o) { for (var k in o.style) merged[k] = o.style[k]; });
assert(merged.fontSize === 14, "fontSize estático emitido");
assert(merged.color === "#111", "color inicial resuelto del signal");

// Cambio del signal → update-style parcial {color:"#e34"}. El effect
// emite síncrono en set (sin batch) — before se captura antes.
var before = ops.length;
color.value = "#e34";
flush().then(function () {
    var after = ops.slice(before).filter(function (o) { return o.op === "update-style"; });
    assert(after.length === 1, "un update-style parcial por cambio");
    assert(after[0] && after[0].style.color === "#e34", "parcial lleva solo la clave cambiada");
    assert(after[0] && after[0].style.fontSize === undefined, "no re-emite claves estáticas");

    console.log("[parity] style-reactive: " + passed + " passed, " + failed + " failed");
    if (failed > 0) { throw new Error("parity failed"); }
});
