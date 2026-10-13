// test-strict-mode-quickjs.js
// QuickJS/Hermes parity: modo estricto extendido a props y eventos
// (R4.6, ADR-0086) — una prop/evento fuera de la matriz de capacidades
// o marcado `no` en algún backend se descarta con warn, sin emitir op.
// DOM-free: collecta ops y warns.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurUi.js tests/parity/strict-mode.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var warns = [];
var origWarn = console.warn;
console.warn = function (m) { warns.push(m); };

try {
    // --- strictProps ---
    var ops = [];
    createReconciler({
        strictProps: true,
        ir: {
            irVersion: 10,
            root: {
                id: "in", type: "text-input",
                props: { placeholder: "nombre", url: "https://x.test", inventada: 1 },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var propsOp = null;
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-props") propsOp = ops[i];
    }
    assert(propsOp !== null, "update-props emitido");
    assert(propsOp.changedProps.placeholder === "nombre", "prop portable pasa");
    assert(propsOp.changedProps.url === undefined, "url (web:no) eliminada");
    assert(propsOp.changedProps.inventada === undefined, "prop desconocida eliminada");
    var wUrl = warns.filter(function (w) { return w.indexOf("'url'") >= 0; });
    assert(wUrl.length === 1, "warn por url");

    // --- strictEvents ---
    ops = [];
    createReconciler({
        strictEvents: true,
        ir: {
            irVersion: 10,
            root: {
                id: "b", type: "button",
                events: {
                    press: { handler: "h1" },
                    pan: { handler: "h2" },
                    longPress: { handler: "h3" },
                    inventado: { handler: "h4" },
                },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var events = [];
    for (var j = 0; j < ops.length; j++) {
        if (ops[j].op === "attach-event") events.push(ops[j].event);
    }
    // ADR-0179: pan/longPress son portables — el no-portable es
    // "inventado" (fuera del vocabulario) y "action" (no en linux).
    assert(events.length === 3 && events[0] === "press" && events[1] === "pan" &&
        events[2] === "longPress", "los portables emiten attach-event");
    var wInv = warns.filter(function (w) { return w.indexOf("'inventado'") >= 0; });
    assert(wInv.length === 1, "warn por el evento fuera del vocabulario");

    // --- exención platform-view ---
    ops = [];
    createReconciler({
        strictProps: true,
        strictEvents: true,
        ir: {
            irVersion: 10,
            root: {
                id: "map", type: "platform-view",
                props: { module: "map", view: "view", zoom: 2 },
                events: { markerTap: { handler: "h" } },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var pvProps = null;
    var pvEv = null;
    for (var k = 0; k < ops.length; k++) {
        if (ops[k].op === "update-platform-view-props") pvProps = ops[k];
        if (ops[k].op === "attach-event") pvEv = ops[k];
    }
    assert(pvProps !== null && pvProps.changedProps.zoom === 2, "props de PV exentas");
    assert(pvEv !== null && pvEv.event === "markerTap", "eventos de PV exentos");

    // --- sin flags: best-effort ---
    ops = [];
    createReconciler({
        ir: {
            irVersion: 10,
            root: {
                id: "n", type: "text-input",
                props: { cualquierCosa: 1 },
                events: { eventoRaro: { handler: "h" } },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var loose = null;
    var looseEv = null;
    for (var m = 0; m < ops.length; m++) {
        if (ops[m].op === "update-props") loose = ops[m];
        if (ops[m].op === "attach-event") looseEv = ops[m];
    }
    assert(loose !== null && loose.changedProps.cualquierCosa === 1, "sin strict la prop pasa");
    assert(looseEv !== null && looseEv.event === "eventoRaro", "sin strict el evento emite");

    // --- ADR-0122: delegado de layout — `layout` StyleKey + `layoutParams` portable ---
    ops = [];
    createReconciler({
        strictStyles: true,
        strictProps: true,
        ir: {
            irVersion: 10,
            root: {
                id: "w", type: "column",
                style: { layout: "masonry" },
                props: { layoutParams: { columns: 2, gap: 8 } },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var wStyle = null;
    var wProps = null;
    for (var p = 0; p < ops.length; p++) {
        if (ops[p].op === "update-style") wStyle = ops[p];
        if (ops[p].op === "update-props") wProps = ops[p];
    }
    assert(wStyle !== null && wStyle.style.layout === "masonry", "layout pasa strictStyles");
    assert(wProps !== null && wProps.changedProps.layoutParams.columns === 2,
        "layoutParams pasa strictProps");
    var wLayout = warns.filter(function (w) { return w.indexOf("layout") >= 0; });
    assert(wLayout.length === 0, "sin warnings para el vocabulario ADR-0122");

    // --- ADR-0123: canvas renderPolicy — prop portable, web la ignora ---
    ops = [];
    createReconciler({
        strictProps: true,
        skia: true,
        ir: {
            irVersion: 10,
            root: {
                id: "cv", type: "canvas",
                renderPolicy: "custom",
                props: { draw: [], renderPolicy: "custom" },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
    var rpProp = null;
    var rpField = null;
    for (var q = 0; q < ops.length; q++) {
        if (ops[q].op === "update-props" && ops[q].changedProps.renderPolicy === "custom") {
            if (rpField === null) rpField = ops[q];
            else rpProp = ops[q];
        }
    }
    // ADR-0178: renderPolicy es approx (portable) pero `draw` es `no` en
    // linux → strictProps descarta draw con warn y renderPolicy emite
    // en su propio update-props (ya no viaja junto a draw).
    assert(rpProp !== null, "renderPolicy prop pasa strictProps");
    assert(rpField !== null, "renderPolicy IR-field emite update-props");
    var wRp = warns.filter(function (w) { return w.indexOf("'draw'") >= 0; });
    assert(wRp.length === 1, "warn por draw no portable");
} finally {
    console.warn = origWarn;
}

console.log("strict-mode parity: " + passed + " passed, " + failed + " failed");
print("PARITY-END strict-mode passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("FAILED"); }
