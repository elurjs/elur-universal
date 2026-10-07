// Parity: restore de scroll (ADR-0148) — tracker `__elur_sct` por
// scrolleable nombrado, restore vía prop `scrollTop` (update-props),
// y serialización SSR (la prop no genera markup). Mismo contrato en
// QuickJS-ng y Hermes V1.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSsr.js tests/parity/scroll-restore.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function scrollAttach(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "attach-event" && ops[i].event === "scroll") {
            return ops[i];
        }
    }
    return null;
}

function propsOp(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-props") return ops[i];
    }
    return null;
}

function mount(node, positions, handlers) {
    var ops = [];
    createReconciler({
        ir: { irVersion: 10, root: node },
        signals: {},
        handlers: handlers || {},
        scrollPositions: positions,
        emit: function (op) { ops.push(op); },
    });
    return ops;
}

// --- scroll-view nombrado: tracker + restore + consume de clave ---
var positions = { feed: 240 };
var ops = mount(
    { id: "feed", type: "scroll-view",
      children: [{ type: "text", props: {} }] },
    positions);
var at = scrollAttach(ops);
assert(at !== null && at.handler.indexOf("__elur_sct:") === 0,
    "scroll-view nombrado: attach __elur_sct");
assert(propsOp(ops).changedProps.scrollTop === 240,
    "restore: scrollTop emitido por update-props");
assert(positions.feed === undefined, "restore: clave consumida del mapa");

// --- el tracker persiste la posición viva y reenvía a la app ---
var appCalls = [];
positions = {};
var handlers = { appScroll: function (e) { appCalls.push(e); } };
ops = mount(
    { id: "feed", type: "scroll-view",
      events: { scroll: { handler: "appScroll" } },
      children: [{ type: "text", props: {} }] },
    positions, handlers);
var attachCount = 0;
for (var i = 0; i < ops.length; i++) {
    if (ops[i].op === "attach-event" && ops[i].event === "scroll") attachCount++;
}
assert(attachCount === 1, "un solo attach scroll — el tracker posee el slot");
handlers[scrollAttach(ops).handler]({ data: { y: 96, vh: 600 } });
assert(positions.feed === 96, "tracker: posición viva escrita en el entry");
assert(appCalls.length === 1 && appCalls[0].data.y === 96,
    "tracker: envelope reenviado al handler de la app");

// --- scroller anónimo: sin tracker ni restore ---
positions = {};
ops = mount(
    { type: "scroll-view", children: [{ type: "text", props: {} }] },
    positions);
assert(scrollAttach(ops) === null, "anónimo: sin attach scroll");

// --- sin sink: comportamiento previo intacto (attach de la app directo) ---
ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            id: "feed", type: "scroll-view",
            events: { scroll: { handler: "appScroll" } },
            children: [{ type: "text", props: {} }],
        },
    },
    signals: {},
    handlers: { appScroll: function () { } },
    emit: function (op) { ops.push(op); },
});
var at2 = scrollAttach(ops);
assert(at2 !== null && at2.handler === "appScroll",
    "sin scrollPositions: attach directo de la app (sin tracker)");

// --- SSR: scrollTop no se serializa como markup ---
var app = createHtmlApplicator();
app.apply({ op: "create-node", id: 1, type: "scroll-view" });
app.apply({ op: "update-props", id: 1, changedProps: { scrollTop: 128 } });
var html = app.serialize(1);
assert(html.indexOf("scrolltop") === -1 && html.indexOf("scrollTop") === -1,
    "SSR: scrollTop no emite atributo");

console.log("scroll-restore parity: " + passed + " passed, " + failed + " failed");
print("PARITY-END scroll-restore passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("FAILED"); }
